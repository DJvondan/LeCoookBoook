const assert = require("node:assert/strict");
const {createHash, webcrypto} = require("node:crypto");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const {runInNewContext} = require("node:vm");

const source = name => readFileSync(join(__dirname,"..",name),"utf8");
const code = "c".repeat(43), token = "t".repeat(43);
const frontend = "https://justusvh.github.io/LeCoookBoook/";
const backend = "https://cookbook-api.example.com";
const response = data => new Response(JSON.stringify(data),{headers:{"Content-Type":"application/json"}});
const plain = value => JSON.parse(JSON.stringify(value));

function storage() {
  const entries = new Map();
  return {getItem:key=>entries.get(key)??null,setItem:(key,value)=>entries.set(key,String(value)),removeItem:key=>entries.delete(key)};
}

function page({hash="#/recipe/a%20b", sessionStorage=storage(), localStorage=storage(), fetchImpl=async()=>{throw new Error("Unexpected request");}}={}) {
  const navigations = [];
  const location = new URL(frontend+hash);
  location.assign = url => navigations.push(url);
  const window = {LECOOOKBOOOK_CONFIG:{googleAuthBackendUrl:backend},isSecureContext:true};
  const body = ["inventory.js","cookbookSettings.js","cookbookConnection.js","recipeService.js"].map(source).join("\n");
  const context = runInNewContext(`${body}\n({connection:CookbookConnection,recipes:RecipeService})`,{
    window,location,history:{state:{},replaceState(_state,_title,fragment){ location.hash=fragment; }},
    crypto:webcrypto,btoa,TextEncoder,URL,URLSearchParams,AbortController,setTimeout,clearTimeout,sessionStorage,localStorage,fetch:fetchImpl
  });
  return {...context,location,navigations,sessionStorage,localStorage};
}

test("redirect-only sign-in survives a Safari-style top-level return to a deep link with browser cookies disabled",async()=>{
  const startup = page();
  await startup.connection.start();
  const [navigation] = startup.navigations;
  const target = new URL(navigation);
  assert.equal(target.origin,backend);
  assert.equal(target.pathname,"/auth/start");
  const calls = [];
  const returning = page({hash:`#auth=${code}`,sessionStorage:startup.sessionStorage,fetchImpl:async(url,settings)=>{
    calls.push({url,settings});
    return response({token,expiresAt:Date.now()+60000,actor:{email:"ordinary@gmail.com",role:"reader"}});
  }});
  const handoff = returning.connection.takeHandoff();
  assert.equal(handoff.code,code);
  assert.equal(target.searchParams.get("challenge"),createHash("sha256").update(handoff.verifier).digest("base64url"));
  assert.equal(returning.location.hash,"#/recipe/a%20b");
  assert.equal(returning.connection.takeHandoff(),null);
  await returning.connection.exchange(handoff);
  assert.equal(calls[0].url,`${backend}/auth/exchange`);
  assert.equal(calls[0].settings.credentials,"omit");
  assert.equal(calls[0].settings.redirect,"error");
  assert.deepEqual(JSON.parse(calls[0].settings.body),plain(handoff));
  assert.equal(page({sessionStorage:startup.sessionStorage}).connection.load().token,token);
});

test("denied consent and lost original tab remove the handoff fragment without sending a request",async()=>{
  const startup = page();
  await startup.connection.start();
  const denied = page({hash:"#auth_error=denied",sessionStorage:startup.sessionStorage});
  assert.match(denied.connection.takeHandoff().error,/declined|cancelled/i);
  assert.equal(denied.location.hash,"#/recipe/a%20b");
  const otherTab = page({hash:`#auth=${code}`});
  assert.match(otherTab.connection.takeHandoff().error,/expired/i);
  assert.equal(otherTab.location.hash,"#/");
});

test("managed reader loads and forgets shared recipes, while device-only recipes remain editable",async()=>{
  const localStorage = storage();
  localStorage.setItem("lecoookboook.recipes.v1",JSON.stringify([{id:"local",title:"Local"},{id:"old-shared",title:"Legacy cache"}]));
  localStorage.setItem("lecoookboook.local-recipes.v1",JSON.stringify({ids:["local"],reconciled:true}));
  const requests = [];
  const {recipes} = page({localStorage,fetchImpl:async(url,options)=>{
    requests.push({url,options});
    return response({recipes:[{id:"shared",title:"Shared",canModify:false}],settings:{}});
  }});
  assert.equal(recipes.getCache().some(recipe=>recipe.id==="old-shared"),false);
  const shared = await recipes.initManaged({token,actor:{role:"reader"}});
  assert.equal(recipes.canCreateRecipe(),false);
  assert.equal(recipes.canModifyRecipe(shared.find(recipe=>recipe.id==="shared")),false);
  assert.equal(recipes.canRateRecipe(shared.find(recipe=>recipe.id==="shared")),false);
  assert.equal(requests[0].options.headers.Authorization,`Bearer ${token}`);
  recipes.disconnectDrive();
  assert.equal(recipes.getCache().some(recipe=>recipe.id==="shared"),false);
  assert.equal(recipes.canModifyRecipe(recipes.getCache().find(recipe=>recipe.id==="local")),true);
  await recipes.save({id:"local",title:"Edited locally"});
  assert.equal(recipes.getCache().find(recipe=>recipe.id==="local").title,"Edited locally");
  assert.equal(requests.length,1);
});

test("managed save uses explicit create and update routes and preserves backend authorization errors",async()=>{
  const requests = [];
  const {recipes} = page({fetchImpl:async(url,options)=>{
    requests.push([new URL(url).pathname,options.method]);
    if(options.method==="GET") return response({recipes:[],settings:{}});
    if(options.method==="POST") return response({...JSON.parse(options.body),canModify:true});
    return new Response(JSON.stringify({reason:"recipeOwnedByAnotherAuthor",message:"Only the creator can change this recipe."}),{status:403});
  }});
  await recipes.initManaged({token,actor:{role:"writer"}});
  const created = await recipes.save({id:"new recipe",title:"New recipe"});
  assert.equal(recipes.canModifyRecipe(created),true);
  await assert.rejects(recipes.save({...created,title:"Edited"}),{status:403,reason:"recipeOwnedByAnotherAuthor"});
  assert.deepEqual(requests,[["/api/cookbook","GET"],["/api/recipes","POST"],["/api/recipes/new%20recipe","PUT"]]);
});
