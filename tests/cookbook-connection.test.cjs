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

function page({hash="#/recipe/a%20b", appsScriptUrl="", appsScriptCatalogMode="", sessionStorage=storage(), localStorage=storage(), fetchImpl=async()=>{throw new Error("Unexpected request");}}={}) {
  const navigations = [];
  const location = new URL(frontend+hash);
  location.assign = url => navigations.push(url);
  const window = {LECOOOKBOOOK_CONFIG:{googleAuthBackendUrl:backend,appsScriptUrl,appsScriptCatalogMode},isSecureContext:true};
  const body = ["inventory.js","cookbookSettings.js","cookbookConnection.js","recipeService.js"].map(source).join("\n");
  const context = runInNewContext(`${body}\n({connection:CookbookConnection,recipes:RecipeService})`,{
    window,location,history:{state:{},replaceState(_state,_title,fragment){ location.hash=fragment; }},
    crypto:webcrypto,btoa,atob,Blob,TextEncoder,URL,URLSearchParams,AbortController,AbortSignal,setTimeout,clearTimeout,sessionStorage,localStorage,fetch:fetchImpl
  });
  return {...context,location,navigations,sessionStorage,localStorage};
}

const appsScriptUrl = "https://script.google.com/macros/s/fixture-deployment/exec";

test("an invitation returns from Google to the original link and is accepted only with an authenticated request",async()=>{
  const secret="i".repeat(43);
  const hash=`#/invite/${secret}`;
  const expiresAt=Date.now()+60000;
  const reader={sub:"reader-account",email:"reader@example.org",role:"reader"};
  const calls=[];
  const setup={appsScriptUrl,fetchImpl:async(url,settings)=>{
    assert.equal(url,appsScriptUrl);
    const data=JSON.parse(settings.body);
    calls.push(data);
    let responseData;
    if(data.action==="start") responseData={url:`https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({redirect_uri:appsScriptUrl,scope:"openid email profile",response_type:"code"})}`};
    if(data.action==="exchange") responseData={token,expiresAt,actor:reader};
    if(data.action==="acceptInvite") responseData={actor:{...reader,role:"writer"}};
    return response({ok:true,data:responseData});
  }};
  const initial=page({...setup,hash});
  await initial.connection.start();
  assert.equal(new URL(initial.navigations[0]).href.includes(secret),false);
  const returned=page({...setup,hash:`#auth=${code}`,sessionStorage:initial.sessionStorage,localStorage:initial.localStorage});
  const session=await returned.connection.exchange(returned.connection.takeHandoff());
  assert.equal(returned.location.hash,hash);
  assert.equal(session.actor.role,"reader");
  assert.deepEqual(calls.map(call=>call.action),["start","exchange"]);
  const accepted=await returned.connection.contributorIdentity("acceptInvite",session,{invitation:secret});
  assert.equal(accepted.actor.role,"writer");
  assert.equal(accepted.expiresAt,expiresAt);
  assert.equal(returned.connection.load().actor.role,"writer");
  assert.deepEqual(calls.at(-1),{action:"acceptInvite",invitation:secret,token});
});

test("a remembered contributor role can be downgraded authoritatively without changing the saved expiry",async()=>{
  const localStorage=storage();
  const actor={sub:"same-account",email:"writer@example.org",role:"writer"};
  const session={token,origin:appsScriptUrl,expiresAt:Date.now()+60000,actor};
  localStorage.setItem("lecoookboook.apps-script-session.v1",JSON.stringify(session));
  const {connection}=page({appsScriptUrl,localStorage,fetchImpl:async(url,options)=>{
    assert.equal(url,appsScriptUrl);
    assert.deepEqual(JSON.parse(options.body),{action:"session",token});
    return response({ok:true,data:{actor:{...actor,role:"reader"}}});
  }});
  const verified=await connection.contributorIdentity("session",connection.load());
  assert.equal(verified.actor.role,"reader");
  assert.equal(verified.expiresAt,session.expiresAt);
  assert.equal(connection.load().actor.role,"reader");
});

test("read-only Pages mode loads the published catalog even with existing contributor credentials",async()=>{
  const localStorage=storage();
  const session={token,origin:appsScriptUrl,expiresAt:Date.now()+60000,actor:{email:"admin@example.com",role:"admin"}};
  localStorage.setItem("lecoookboook.apps-script-session.v1",JSON.stringify(session));
  const requests=[];
  const {connection,recipes,location}=page({appsScriptUrl,appsScriptCatalogMode:"read-only",hash:`#auth=${code}`,localStorage,
    fetchImpl:async(url,options)=>{
      requests.push({url,options});
      return response({recipes:[{id:"public",title:"Published recipe",canModify:true}],settings:{}});
    }
  });
  assert.equal(connection.load(),null);
  assert.equal(connection.takeHandoff(),null);
  assert.equal(location.hash,"#/");
  await assert.rejects(connection.start(),{status:403});
  await assert.rejects(connection.request("/api/recipes", {method:"POST",token,body:{title:"Test"}}),{status:403});
  const [recipe]=await recipes.initManaged(session);
  assert.equal(recipe.title,"Published recipe");
  assert.equal(recipes.canCreateRecipe(),false);
  assert.equal(recipes.canModifyRecipe(recipe),false);
  assert.equal(recipes.canRateRecipe(recipe),false);
  await assert.rejects(recipes.save(recipe),{status:403});
  assert.deepEqual(requests.map(call=>call.url),[`${frontend}public-cookbook/catalog.json`]);
  assert.equal(requests[0].options.credentials,"omit");
});

test("Apps Script guests read the same-site static catalog and resolve only listed photo assets",async()=>{
  const requests=[];
  const photo=`photos/v1-${"p".repeat(43)}.webp`;
  const pathTraversal=`photos/../${"p".repeat(43)}.webp`;
  const {recipes}=page({appsScriptUrl,fetchImpl:async(url,options)=>{
    requests.push({url,options});
    return response({recipes:[{id:"public",title:"Public recipe",image_paths:[photo,pathTraversal],canModify:false}],settings:{categories:["Soup"]}});
  }});
  const [recipe]=await recipes.initManaged();
  assert.equal(recipe.title,"Public recipe");
  assert.equal(recipes.imageSource(recipe.id,photo),`${frontend}public-cookbook/${photo}`);
  assert.equal(recipes.imageSource(recipe.id,pathTraversal),"");
  assert.equal(recipes.imageSource(recipe.id,`photos/${"a".repeat(43)}.webp`),"");
  assert.equal(recipes.canCreateRecipe(),false);
  await assert.rejects(recipes.save({id:"new",title:"New recipe"}),{status:403});
  assert.deepEqual(requests.map(call=>call.url),[`${frontend}public-cookbook/catalog.json`]);
  assert.equal(requests[0].options.credentials,"omit");
});

test("Apps Script sign-in returns to the contributor route and remembers an expiring session across tabs",async()=>{
  const calls=[];
  const expiresAt=Date.now()+60000;
  const setup={appsScriptUrl,fetchImpl:async(url,options)=>{
    assert.equal(url,appsScriptUrl);
    assert.equal(options.method,"POST");
    assert.equal(options.headers["Content-Type"],"text/plain;charset=UTF-8");
    assert.equal(options.redirect,"follow");
    assert.equal(options.credentials,"omit");
    const data=JSON.parse(options.body);
    calls.push(data);
    if(data.action==="start") return response({ok:true,data:{url:`https://accounts.google.com/o/oauth2/v2/auth?${new URLSearchParams({redirect_uri:appsScriptUrl,scope:"openid email profile",response_type:"code"})}`}});
    if(data.action==="exchange") return response({ok:true,data:{token,expiresAt,actor:{email:"contributor@example.com",role:"writer"}}});
    return response({ok:true});
  }};
  const initial=page({...setup,hash:"#/add/import"});
  await initial.connection.start();
  assert.equal(new URL(initial.navigations[0]).origin,"https://accounts.google.com");
  const callback=page({...setup,hash:`#auth=${code}`,sessionStorage:initial.sessionStorage,localStorage:initial.localStorage});
  const handoff=callback.connection.takeHandoff();
  assert.equal(callback.location.hash,"#/add/import");
  assert.equal(calls[0].challenge,createHash("sha256").update(handoff.verifier).digest("base64url"));
  await callback.connection.exchange(handoff);
  const newTab=page({...setup,localStorage:initial.localStorage});
  assert.equal(newTab.connection.load().token,token);
  assert.equal(newTab.connection.load().expiresAt,expiresAt);
  assert.equal(page({sessionStorage:initial.sessionStorage,localStorage:initial.localStorage}).connection.load(),null);
  await newTab.connection.logout(token);
  assert.equal(callback.connection.load(),null);
  assert.deepEqual(calls.map(call=>call.action),["start","exchange","logout"]);
});

test("Apps Script writers submit drafts and admins send the reviewed revision when publishing",async()=>{
  const calls=[];
  const draft={id:"stew",title:"Stew",pending:true,pendingRevision:"reviewed-revision",canModify:true};
  const {recipes}=page({appsScriptUrl,fetchImpl:async(url,options)=>{
    assert.equal(url,appsScriptUrl);
    const data=JSON.parse(options.body);
    assert.equal(data.token,token);
    calls.push(data);
    if(data.action==="list") return response({ok:true,data:{recipes:[draft],settings:{}}});
    if(data.action==="update") return response({ok:true,data:{...draft,title:data.recipe.title}});
    if(data.action==="publish") return response({ok:true,data:{id:draft.id,title:draft.title,canModify:true,publicationQueued:true}});
    if(data.action==="remove") return response({ok:true,data:{publishedChanged:false,recipe:{id:draft.id,title:"Published stew",canModify:true}}});
    assert.fail(`Unexpected operation ${data.action}`);
  }});
  const [loaded]=await recipes.initManaged({token,actor:{role:"writer"}});
  await assert.rejects(recipes.publishRecipe(loaded),{status:403});
  const updated=await recipes.save({...loaded,title:"My latest stew"});
  assert.equal(updated.pending,true);
  const restored=await recipes.remove(loaded.id);
  assert.equal(restored.title,"Published stew");
  assert.equal(recipes.getCache().find(recipe=>recipe.id===loaded.id).pending,undefined);
  const [reviewed]=await recipes.initManaged({token,actor:{role:"admin"}});
  assert.equal((await recipes.publishRecipe(reviewed)).publicationQueued,true);
  assert.equal(calls.at(-1).revision,reviewed.pendingRevision);
  assert.equal(recipes.getCache().find(recipe=>recipe.id===reviewed.id).pending,undefined);
});

test("Apps Script contributors reuse published photo assets and request private draft photos from the script",async()=>{
  const actions=[];
  const path=`photos/v1-${"p".repeat(43)}.webp`;
  const name="recipe.png";
  const {recipes}=page({appsScriptUrl,fetchImpl:async(url,options)=>{
    if(url===`${frontend}public-cookbook/catalog.json`) {
      return response({recipes:[],settings:{},photos:[{recipeId:"published",name,path},{recipeId:"draft",name,path}]});
    }
    assert.equal(url,appsScriptUrl);
    const data=JSON.parse(options.body);
    actions.push(data);
    if(data.action==="list") return response({ok:true,data:{recipes:[
      {id:"published",title:"Stew",image_paths:[name]},
      {id:"draft",title:"Salad",pending:true,image_paths:[name]}
    ],settings:{}}});
    assert.equal(data.action,"image");
    return response({ok:true,data:{mimeType:"image/png",base64:"AQID"}});
  }});
  await recipes.initManaged({token,actor:{role:"writer"}});
  assert.equal(recipes.imageSource("published",name),`${frontend}public-cookbook/${path}`);
  assert.match(recipes.imageSource("draft",name),/^blob:/);
  assert.deepEqual(actions.map(action=>[action.action,action.id]),[["list",undefined],["image","draft"]]);
  recipes.disconnectDrive();
});

test("redirect-only sign-in returns to recipe import with browser cookies disabled",async()=>{
  const startup = page({hash:"#/add/import"});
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
  assert.equal(returning.location.hash,"#/add/import");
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

test("managed guests load recipes and photos without authorization and cannot change shared recipes",async()=>{
  const requests = [];
  const localStorage = storage();
  localStorage.setItem = () => { throw new Error("Local storage writes are blocked"); };
  const {recipes} = page({localStorage,fetchImpl:async(url,options)=>{
    requests.push({url,options});
    return response({
      recipes:[{id:"soup lunch",title:"Soup",image_paths:["lunch photo.jpg"],canModify:true}],
      settings:{categories:["Lunch"]}
    });
  }});
  assert.deepEqual(plain(recipes.getCache()),[]);
  const [shared] = await recipes.initManaged();
  assert.equal(shared.title,"Soup");
  assert.equal(recipes.getCookbookSettings().categories.includes("Lunch"),true);
  assert.equal(recipes.imageSource(shared.id,"lunch photo.jpg"),`${backend}/api/recipes/soup%20lunch/image?name=lunch+photo.jpg`);
  assert.equal(recipes.imageSource(shared.id,"another.jpg"),"");
  assert.equal(recipes.canCreateRecipe(),false);
  assert.equal(recipes.canModifyRecipe(shared),false);
  assert.equal(recipes.canRateRecipe(shared),false);
  assert.equal(recipes.canManageCookbook(),false);
  await assert.rejects(recipes.save({id:"new",title:"New recipe"}),{status:403});
  await assert.rejects(recipes.save({...shared,title:"Changed"}),{status:403});
  await assert.rejects(recipes.rate(shared.id,5),{status:403});
  await assert.rejects(recipes.remove(shared.id),{status:403});
  await assert.rejects(recipes.saveCookbookSettings({}));
  assert.equal(requests.length,1);
  assert.equal(requests[0].url,`${backend}/api/cookbook`);
  assert.equal(requests[0].options.credentials,"omit");
  assert.equal(Object.hasOwn(requests[0].options.headers,"Authorization"),false);
});

test("starting a guest catalog clears signed-in recipes and permissions before loading the public copy",async()=>{
  const {recipes} = page({fetchImpl:async(_url,{headers})=>response({
    recipes:headers.Authorization
      ? [{id:"shared",title:"Shared",author:"writer@example.com",canModify:true}]
      : [{id:"shared",title:"Shared",canModify:false}],
    settings:{}
  })});
  const [sessionRecipe] = await recipes.initManaged({token,actor:{role:"writer"}});
  assert.equal(recipes.canModifyRecipe(sessionRecipe),true);
  const guest = recipes.initManaged();
  assert.deepEqual(plain(recipes.getCache()),[]);
  assert.equal(recipes.canCreateRecipe(),false);
  const [publicRecipe] = await guest;
  assert.equal(publicRecipe.author,undefined);
  assert.equal(recipes.canModifyRecipe(publicRecipe),false);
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
