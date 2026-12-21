const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const {runInNewContext} = require("node:vm");

const source = ["Code.gs","Members.gs"].map(file=>readFileSync(join(__dirname,"../apps-script",file),"utf8")).join("\n");
const frontend = "https://justusvh.github.io/LeCoookBoook/";
const scriptURL = "https://script.google.com/macros/s/mock_id/exec";
const code = "c".repeat(43), token = "t".repeat(43), exportKey = "e".repeat(43), revision = "r".repeat(43);

function routes(t, role = "writer", exportOnly = false) {
  const user = {sub:"verified-subject",email:"cook@gmail.com",role};
  const identity = {sub:user.sub,email:user.email,authoritative:true};
  const drive = {
    list:t.mock.fn(()=>({recipes:[]})),
    create:t.mock.fn((_actor, recipe)=>recipe),
    update:t.mock.fn((_actor, _id, recipe)=>recipe),
    rate:t.mock.fn((_actor, id, rating)=>({id,rating})),
    remove:t.mock.fn((_actor, id)=>({publishedChanged:id === "published"})),
    getSettings:t.mock.fn(()=>({categories:["Soup"]})),
    settings:t.mock.fn((_actor, draft)=>draft),
    image:t.mock.fn(()=>({mimeType:"image/jpeg",base64:"bytes"})),
    background:t.mock.fn(()=>({mimeType:"image/jpeg",base64:"bytes"})),
    publish:t.mock.fn((_actor, id)=>({id})),
    exportCatalog:t.mock.fn(()=>({assets:[],recipes:[]})),
    exportPhoto:t.mock.fn(()=>({mimeType:"image/jpeg",base64:"bytes"}))
  };
  const publish = t.mock.fn(()=>true);
  const properties = {
    COOKBOOK_EXPORT_KEY:exportKey, COOKBOOK_DRIVE_FOLDER_ID:"public-folder",
    ...(!exportOnly && {
      COOKBOOK_FRONTEND_URL:frontend, COOKBOOK_SCRIPT_URL:scriptURL,
      COOKBOOK_GOOGLE_CLIENT_ID:"cookbook.apps.googleusercontent.com", COOKBOOK_GOOGLE_CLIENT_SECRET:"fake-secret-for-test",
      COOKBOOK_AUTH_KEY:"s".repeat(43), COOKBOOK_DRAFTS_FOLDER_ID:"private-drafts"
    })
  };
  const fake = {
    PropertiesService:{getScriptProperties:()=>({
      getProperty:name=>properties[name] ?? null,
      getProperties:()=>properties
    })},
    ContentService:{MimeType:{JSON:"json"},createTextOutput(text){ return {text,setMimeType(){return this;}}; }},
    HtmlService:{createHtmlOutput(html){ return {html,setTitle(){return this;},addMetaTag(){return this;}}; }},
    cookbookAuthOpaqueValue:/^[A-Za-z0-9_-]{43}$/,
    cookbookAuthError_:(status, reason, message)=>Object.assign(new Error(message), {status,reason}),
    cookbookAuthEqual_:(first, second)=>first === second,
    cookbookAuthStart_:t.mock.fn((challenge,config) => { assert.equal(config.redirectUri,scriptURL); return `https://accounts.google.com/test?challenge=${challenge}`; }),
    cookbookAuthCallback_:t.mock.fn(params => params.error ? {error:"denied"} : {code}),
    cookbookAuthExchange_:t.mock.fn((handoff,verifier,config) => {
      assert.equal(handoff,code);
      assert.equal(verifier,"verifier");
      assert.ok(config.authKey);
      return {actor:user,token,expiresAt:Date.now()+1000};
    }),
    cookbookAuthSessionIdentity_:t.mock.fn(value => {
      if (value !== token) throw Object.assign(new Error("Sign in again."),{status:401,reason:"sessionExpired"});
      return identity;
    }),
    cookbookAuthActor_:t.mock.fn(value => {
      assert.equal(value,identity);
      return user;
    }),
    cookbookAuthWithLock_:operation=>operation(),
    cookbookIsAdmin_:()=>role === "admin",
    cookbookAuthLogout_:t.mock.fn(),
    requestCookbookPublication_:publish,
    AppsScriptDrive:drive
  };
  const {doGet,doPost} = runInNewContext(`${source}\n({doGet,doPost})`, fake);
  return {fake,user,drive,publish,get:(parameter,parameters)=>doGet({parameter,parameters}).html,
    post:(request,type="text/plain;charset=UTF-8")=>JSON.parse(doPost({postData:{type,contents:JSON.stringify(request)}}).text),
    raw:(postData, parameter)=>JSON.parse(doPost({postData,parameter}).text)};
}

test("Apps Script uses the configured top-level return for Google callback", t => {
  const {get,post,fake} = routes(t);
  assert.deepEqual(post({action:"probe"}),{ok:true,data:{ready:true}});
  assert.deepEqual(post({action:"start",challenge:"browser"}),{ok:true,data:{url:"https://accounts.google.com/test?challenge=browser"}});
  const result = get({state:"google-state",code:"google-code",returnTo:"https://foreign.example"});
  assert.match(result,/target="_top"/);
  assert.ok(result.includes(`${frontend}#auth=${code}`));
  assert.doesNotMatch(result,/foreign\.example/);
  assert.ok(get({state:"s",error:"access_denied"}).includes(`${frontend}#auth_error=denied`));
  assert.ok(get({state:"s",code:"google-code"},{state:["one","two"]}).includes(`${frontend}#auth_error=invalid_state`));
  assert.equal(fake.cookbookAuthCallback_.mock.callCount(),2);
  assert.equal(post({action:"exchange",code,verifier:"verifier"}).data.token,token);
});

test("contributor routes authenticate before Drive, ignore supplied identity and require admins to publish", t => {
  const {post,raw,fake,drive,user,publish} = routes(t);
  assert.equal(post({action:"list"}).status,401);
  assert.equal(drive.list.mock.callCount(),0);
  assert.equal(post({action:"probe"},"application/json").status,400);
  assert.equal(raw({type:"text/plain",contents:'{"action":"probe"}',length:24*1024*1024+1}).status,413);
  const recipe = {id:"recipe",title:"Test",pending:true};
  assert.deepEqual(post({action:"create",token,recipe,role:"admin",sub:"forged"}).data,recipe);
  assert.equal(drive.create.mock.calls[0].arguments[0],user);
  assert.equal(post({action:"publish",token,id:"recipe",revision,role:"admin"}).status,403);
  assert.equal(drive.publish.mock.callCount(),0);
  assert.equal(publish.mock.callCount(),0);
  assert.deepEqual(post({action:"list",token}),{ok:true,data:{recipes:[]}});
  assert.deepEqual(post({action:"logout",token}),{ok:true});
  assert.equal(fake.cookbookAuthLogout_.mock.calls[0].arguments[0],token);
});

test("export keys come from POST bodies and work independently of contributor sign-in", t => {
  const {post,raw,fake,drive} = routes(t,"writer",true);
  assert.equal(post({action:"start",challenge:"browser"}).reason,"setupRequired");
  assert.equal(post({action:"list",exportKey}).reason,"setupRequired");
  assert.equal(post({action:"create",exportKey,recipe:{title:"Test"}}).reason,"setupRequired");
  assert.equal(drive.create.mock.callCount(),0);
  assert.equal(post({action:"exportCatalog",token}).status,401);
  assert.equal(post({action:"exportCatalog",exportKey:"wrong"}).status,401);
  assert.equal(raw({type:"text/plain",contents:'{"action":"exportCatalog"}'},{exportKey}).status,401);
  assert.equal(drive.exportCatalog.mock.callCount(),0);
  assert.deepEqual(post({action:"exportCatalog",exportKey}),{ok:true,data:{assets:[],recipes:[]}});
  assert.deepEqual(post({action:"exportPhoto",exportKey,recipeId:"recipe",name:"photo.jpg",key:revision}).data,
    {mimeType:"image/jpeg",base64:"bytes"});
  const [config, ...args] = drive.exportPhoto.mock.calls[0].arguments;
  assert.equal(config.driveFolderId,"public-folder");
  assert.deepEqual(args,["recipe","photo.jpg",revision]);
  assert.equal(fake.cookbookAuthSessionIdentity_.mock.callCount(),0);
});

test("a signed-in reader can check their role but cannot access private Drive or the contributor list", t => {
  const {post,drive,user} = routes(t,"reader");
  assert.equal(post({action:"session"}).status,401);
  assert.deepEqual(post({action:"session",token}).data,{actor:user});
  for (const action of ["list","create","update","rate","remove","image","background","getSettings","settings","publish","contributors"]) {
    const result = post({action,token,role:"admin",sub:"forged"});
    assert.equal(result.reason,"contributorRequired",action);
  }
  assert.equal(post({action:"inviteContributor",token,email:"friend@gmail.com",role:"admin"}).reason,"contributorRequired");
  assert.equal(post({action:"removeContributor",token,id:revision}).reason,"cookbookAdminRequired");
  assert.equal(post({action:"acceptInvite",invitation:revision}).status,401);
  assert.equal(post({action:"acceptInvite",token,invitation:"missing"}).reason,"inviteUnavailable");
  assert.ok(Object.values(drive).every(method=>method.mock.callCount()===0));
});

test("publication runs after successful public writes only and a dispatch failure leaves the save successful", t => {
  const {post,drive,publish} = routes(t,"admin");
  assert.equal(post({action:"publish",token,id:"recipe"}).status,409);
  assert.equal(drive.publish.mock.callCount(),0);
  assert.deepEqual(post({action:"publish",token,id:"recipe",revision}).data,{id:"recipe",publicationQueued:true});
  assert.equal(drive.publish.mock.calls[0].arguments[3],revision);
  post({action:"update",token,id:"recipe",recipe:{id:"recipe",pending:true}});
  post({action:"remove",token,id:"draft"});
  assert.equal(publish.mock.callCount(),1);
  post({action:"remove",token,id:"published"});
  assert.equal(publish.mock.callCount(),2);
  publish.mock.mockImplementation(()=>{ throw new Error("Dispatch unavailable"); });
  assert.deepEqual(post({action:"create",token,recipe:{id:"new"}}),{ok:true,data:{id:"new",publicationQueued:false}});
});
