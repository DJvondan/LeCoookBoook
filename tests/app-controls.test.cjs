const assert=require("node:assert/strict");
const {readFileSync}=require("node:fs");
const {join}=require("node:path");
const {test}=require("node:test");
const {runInNewContext}=require("node:vm");

const source=readFileSync(join(__dirname,"..","app.js"),"utf8");
const formsSource=readFileSync(join(__dirname,"..","forms.js"),"utf8");
const exposed=source.replace("return {init,toast};",`return {
  renderRecipeRating,bindRecipeRating,setRatingControls,bindDevRefresh,applyCookingTextColors,bindPermanentIngredients,bindGlobal,
  configure(options) {
    if(Object.hasOwn(options,"recipes")) recipes=options.recipes;
    if(Object.hasOwn(options,"connected")) driveConnected=options.connected;
    if(Object.hasOwn(options,"connecting")) connectingDrive=options.connecting;
    if(Object.hasOwn(options,"leavingForGoogle")) leavingForGoogle=options.leavingForGoogle;
    if(Object.hasOwn(options,"saving")) savingSettings=options.saving;
    if(Object.hasOwn(options,"refreshing")) refreshingApp=options.refreshing;
    if(Object.hasOwn(options,"pending")) { pendingRatings.clear(); options.pending.forEach(id=>pendingRatings.add(id)); }
  },
  records:()=>recipes,
  state:()=>({refreshing:refreshingApp,pending:[...pendingRatings]}),
  connecting:()=>connectingDrive
};`);
assert.notEqual(exposed,source);
const plain=value=>JSON.parse(JSON.stringify(value));
const recipe=(id="soup",rating=3)=>({id,rating,title:"Soup",author:"another-cook@example.com",ingredients:[],steps:[]});

function deferred() {
  let resolve,reject;
  const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
  return {promise,resolve,reject};
}
async function settle() {for(let turn=0;turn<8;turn++) await Promise.resolve();}

function controls(options={}) {
  const elements=new Map(),messages=[],writes=[],refreshes=[],navigations=[];
  const styles=new Map();
  const document={
    getElementById:id=>elements.get(id)??null,activeElement:null,
    addEventListener(){},
    documentElement:{style:{setProperty:(name,value)=>styles.set(name,value),removeProperty:name=>styles.delete(name)}}
  };
  function node(id="") {
    const listeners=new Map(),attributes=new Map();
    let disabled=false;
    const element={
      id,dataset:{},textContent:"",hidden:false,inert:false,isConnected:true,tabIndex:0,
      get disabled(){return disabled;},
      set disabled(value){disabled=Boolean(value);if(disabled&&document.activeElement===element) document.activeElement=document.body;},
      setAttribute:(name,value)=>attributes.set(name,String(value)),
      getAttribute:name=>attributes.get(name)??null,
      removeAttribute:name=>attributes.delete(name),
      addEventListener(type,listener){if(!listeners.has(type)) listeners.set(type,[]);listeners.get(type).push(listener);},
      async fire(type,details={}) {
        const event={target:element,currentTarget:element,defaultPrevented:false,preventDefault(){this.defaultPrevented=true;},...details};
        for(const listener of listeners.get(type)||[]) await listener(event);
        return event;
      },
      focus(){if(!disabled&&element.isConnected) document.activeElement=element;},
      remove(){element.isConnected=false;}
    };
    if(id) elements.set(id,element);
    return element;
  }
  document.body=node("body");
  document.activeElement=document.body;
  document.createElement=()=>node();
  const app=node("app"),toast=node("toast-region");
  toast.appendChild=element=>messages.push(element.textContent);
  const devButton=node("dev-refresh"),devStatus=node("dev-refresh-status");
  devButton.textContent="Dev: Refresh app";
  devStatus.hidden=true;
  const location={hash:options.hash??"#/recipe/soup",replace:url=>navigations.push(url)};
  const initial=options.recipes??[recipe()];
  const browserEvents=new Map();
  const api=runInNewContext(formsSource+"\n"+exposed+"\nApp;",{
    document,location,Error,setTimeout:()=>0,window:{addEventListener(name,listener){browserEvents.set(name,listener);}},
    RecipeService:{
      canModifyRecipe:()=>false,
      async rate(id,rating) {writes.push({id,rating});return options.rate?await options.rate(id,rating):{...initial.find(item=>item.id===id),rating};}
    },
    DevRefresh:{async refresh(settings){refreshes.push(settings);return options.refresh?await options.refresh(settings):"https://cook.example/?_dev_reload=new#/settings";}}
  });
  api.configure({recipes:initial,connected:options.connected??false});
  let group,buttons=[];
  function mountRating(record) {
    group?.remove();
    buttons.forEach(button=>button.remove());
    group=node("recipe-rating");
    group.dataset.recipeId=record.id;
    buttons=[1,2,3,4,5].map(rating=>{const button=node();button.dataset.rating=String(rating);return button;});
    group.querySelectorAll=()=>buttons;
    node("recipe-rating-status");
    node("edit-detail");
    api.setRatingControls(record,false);
    api.bindRecipeRating(record.id);
    return buttons;
  }
  mountRating(initial[0]);
  api.bindDevRefresh();
  return {
    api,document,location,messages,writes,refreshes,navigations,app,devButton,devStatus,mountRating,styles,node,browserEvents,
    get group(){return group;},get buttons(){return buttons;},
    element:id=>elements.get(id),
    filled:()=>buttons.filter(button=>button.dataset.filled==="true").length,
    checked:()=>buttons.filter(button=>button.getAttribute("aria-checked")==="true").map(button=>Number(button.dataset.rating))
  };
}

test("returning from Google through the browser back-forward cache re-enables sign-in",()=>{
  const {api,node,browserEvents}=controls();
  const button=node("drive-auth");
  button.disabled=true;
  api.configure({connecting:true,leavingForGoogle:true});
  api.bindGlobal();
  browserEvents.get("pageshow")({persisted:true});
  assert.equal(api.connecting(),false);
  assert.equal(button.disabled,false);
});

test("cooking color settings apply separate overrides and reset to theme defaults",()=>{
  const {api,styles}=controls();
  api.applyCookingTextColors({instructions:"#181818",ingredients:"#227766",temperature:"#C23911",time:"#1840AC"});
  assert.deepEqual(Object.fromEntries(styles),{
    "--cook-instruction-color":"#181818","--cook-ingredient-color":"#227766",
    "--temperature-color":"#C23911","--time-color":"#1840AC"
  });
  api.applyCookingTextColors({temperature:"#B34D17",time:"not a color"});
  assert.deepEqual(Object.fromEntries(styles),{"--temperature-color":"#B34D17"});
  api.applyCookingTextColors();
  assert.equal(styles.size,0);
});

test("removing a permanent ingredient clears matching pending input while keeping other names",async()=>{
  const {api,node}=controls();
  const list=node("permanent-ingredients"),empty=node("permanent-ingredients-empty");
  const form=node("permanent-ingredient-form"),input=node("permanent-ingredient-name");
  list.children=[];
  input.value="sALt";
  input.setCustomValidity=message=>{input.validationMessage=message;};
  input.reportValidity=()=>!input.validationMessage;
  const read=api.bindPermanentIngredients(["Salt","Pepper"],()=>{});
  await form.fire("submit");
  assert.match(input.validationMessage,/already on the list/);

  const firstRemove={dataset:{removePermanentIngredient:"0"}};
  const clickRemove=()=>list.fire("click",{target:{closest:()=>firstRemove}});
  await clickRemove();
  assert.equal(input.value,"");
  const snapshot=read();
  assert.deepEqual(plain(snapshot),["Pepper"]);

  input.value="Za'atar";
  await clickRemove();
  assert.equal(empty.hidden,false);
  assert.equal(input.value,"Za'atar");
  assert.deepEqual(plain(read()),["Za'atar"]);
  assert.deepEqual(plain(snapshot),["Pepper"]);
});

test("recipe rating renders five accessible stars filled from the left and permits a viewer's rating",async()=>{
  const ui=controls();
  const html=ui.api.renderRecipeRating(recipe("soup",4));
  assert.match(html,/role="radiogroup" aria-label="Recipe rating"/);
  assert.equal((html.match(/role="radio"/g)||[]).length,5);
  assert.equal((html.match(/data-filled="true"/g)||[]).length,4);
  assert.equal((html.match(/aria-checked="true"/g)||[]).length,1);
  assert.match(html,/data-rating="4"[^>]*aria-checked="true"[^>]*tabindex="0"/);
  assert.doesNotMatch(html,/disabled|<select/);
  const unrated=ui.api.renderRecipeRating(recipe("unrated",0));
  assert.match(unrated,/Not rated/);
  assert.match(unrated,/data-rating="1"[^>]*tabindex="0"/);
  await ui.buttons[4].fire("click");
  assert.deepEqual(ui.writes,[{id:"soup",rating:5}]);
  assert.equal(ui.filled(),5);
  assert.deepEqual(ui.checked(),[5]);
  assert.equal(ui.api.records()[0].author,"another-cook@example.com");
});

test("rating saves optimistically, blocks repeated clicks and restores controls and focus after success",async()=>{
  const operation=deferred(),original=recipe();
  const ui=controls({recipes:[original],rate:()=>operation.promise});
  const button=ui.buttons[4];
  button.focus();
  const saving=button.fire("click");
  assert.equal(ui.filled(),5);
  assert.equal(ui.api.records()[0].rating,3);
  assert.equal(ui.group.getAttribute("aria-busy"),"true");
  assert.ok(ui.buttons.every(star=>star.disabled));
  assert.equal(ui.element("edit-detail").disabled,true);
  assert.equal(ui.element("recipe-rating-status").textContent,"Saving rating…");
  await ui.buttons[0].fire("click");
  assert.equal(ui.writes.length,1);
  operation.resolve({...original,rating:5,title:"Latest shared title"});
  await saving;
  assert.equal(ui.api.records()[0].title,"Latest shared title");
  assert.equal(original.rating,3);
  assert.equal(ui.group.getAttribute("aria-busy"),"false");
  assert.ok(ui.buttons.every(star=>!star.disabled));
  assert.equal(ui.element("edit-detail").disabled,false);
  assert.equal(ui.document.activeElement,button);
  assert.deepEqual(ui.messages,["Rating saved."]);
  await button.fire("click");
  assert.equal(ui.writes.length,1,"Selecting the saved rating needs no additional write");
});

test("failed ratings restore the previous stars and can be retried",async()=>{
  let attempts=0;
  const ui=controls({rate:async(id,rating)=>{if(++attempts===1) throw new Error("Offline");return recipe(id,rating);}});
  await ui.buttons[4].fire("click");
  assert.equal(ui.filled(),3);
  assert.deepEqual(ui.checked(),[3]);
  assert.equal(ui.api.records()[0].rating,3);
  assert.ok(ui.buttons.every(star=>!star.disabled));
  assert.match(ui.messages.at(-1),/Could not save your rating.*Try again/);
  await ui.buttons[4].fire("click");
  assert.equal(ui.filled(),5);
  assert.equal(ui.api.records()[0].rating,5);
});

test("a pending rating cannot overwrite a different recipe's visible stars",async()=>{
  const operation=deferred(),first=recipe(),other=recipe("salad",2);
  const ui=controls({recipes:[first,other],rate:()=>operation.promise});
  const saving=ui.buttons[4].fire("click");
  ui.location.hash="#/recipe/salad";
  ui.mountRating(other);
  operation.resolve({...first,rating:5});
  await saving;
  assert.equal(ui.api.records()[0].rating,5);
  assert.equal(ui.filled(),2);
  assert.deepEqual(ui.checked(),[2]);
  assert.equal(ui.group.dataset.recipeId,"salad");
});

test("a partial Drive cache failure retains the shared rating and explains the browser-copy problem",async()=>{
  const saved=recipe("soup",5);
  const error=Object.assign(new Error("Cache full"),{recipeSaved:true,savedRecipe:saved,reason:"recipeCacheWriteFailed"});
  const ui=controls({connected:true,rate:async()=>{throw error;}});
  await ui.buttons[4].fire("click");
  assert.equal(ui.api.records()[0].rating,5);
  assert.equal(ui.filled(),5);
  assert.match(ui.messages.at(-1),/Rating saved to Google Drive.*browser copy.*Reload/);
});

test("a changed Drive session keeps the reconnected collection and same-ID star display intact",async()=>{
  const operation=deferred(),first=recipe(),replacement={...recipe("soup",1),title:"Soup from another collection"};
  const ui=controls({connected:true,rate:()=>operation.promise});
  const saving=ui.buttons[4].fire("click");
  ui.api.configure({recipes:[replacement]});
  ui.mountRating(replacement);
  operation.reject(Object.assign(new Error("The Drive connection changed. Try again."),{
    recipeSaved:true,savedRecipe:{...first,rating:5},reason:"driveSessionChanged"
  }));
  await saving;
  assert.deepEqual(plain(ui.api.records()),[replacement]);
  assert.equal(ui.filled(),1);
  assert.deepEqual(ui.checked(),[1]);
  assert.match(ui.messages.at(-1),/Drive connection changed/);
});

test("rating waits for a Drive connection and does not start during an app refresh",async()=>{
  const ui=controls();
  ui.api.configure({connecting:true});
  await ui.buttons[4].fire("click");
  assert.deepEqual(ui.writes,[]);
  assert.match(ui.messages.at(-1),/finish connecting/);
  ui.api.configure({connecting:false,refreshing:true});
  await ui.buttons[4].fire("click");
  assert.deepEqual(ui.writes,[]);
  assert.equal(ui.filled(),3);
});

test("arrow keys, Home and End move focus and save the selected star, including wrapping",async()=>{
  for(const [from,key,expected] of [[3,"ArrowRight",4],[3,"ArrowUp",4],[3,"ArrowLeft",2],[3,"ArrowDown",2],[3,"Home",1],[3,"End",5],[1,"ArrowLeft",5],[5,"ArrowRight",1]]) {
    const ui=controls();
    ui.buttons[from-1].focus();
    const event=await ui.buttons[from-1].fire("keydown",{key});
    await settle();
    assert.equal(event.defaultPrevented,true);
    assert.equal(ui.document.activeElement,ui.buttons[expected-1]);
    assert.deepEqual(ui.writes,[{id:"soup",rating:expected}]);
    assert.deepEqual(ui.checked(),[expected]);
  }
});

test("Enter and Space keep native button activation without a duplicate keyboard save",async()=>{
  for(const key of ["Enter"," "]) {
    const ui=controls();
    const event=await ui.buttons[3].fire("keydown",{key});
    assert.equal(event.defaultPrevented,false);
    assert.deepEqual(ui.writes,[]);
    await ui.buttons[3].fire("click");
    assert.deepEqual(ui.writes,[{id:"soup",rating:4}]);
  }
});

test("Dev refresh shows progress, makes the app inert and prevents duplicate refreshes",async()=>{
  const operation=deferred(),ui=controls({hash:"#/settings",refresh:()=>operation.promise});
  const refreshing=ui.devButton.fire("click");
  assert.equal(ui.refreshes.length,1);
  assert.equal(ui.devButton.disabled,true);
  assert.equal(ui.devButton.getAttribute("aria-busy"),"true");
  assert.equal(ui.devButton.textContent,"Refreshing app…");
  assert.equal(ui.devStatus.hidden,false);
  assert.equal(ui.devStatus.getAttribute("role"),"status");
  assert.match(ui.devStatus.textContent,/Loading the latest app files/);
  assert.equal(ui.app.inert,true);
  assert.equal(ui.api.state().refreshing,true);
  await ui.devButton.fire("click");
  assert.equal(ui.refreshes.length,1);
  const target="https://cook.example/?_dev_reload=new#/settings";
  ui.refreshes[0].navigate(target);
  operation.resolve(target);
  await refreshing;
  assert.deepEqual(ui.navigations,[target]);
  assert.equal(ui.app.inert,false);
  assert.equal(ui.api.state().refreshing,false);
  assert.equal(ui.devButton.disabled,false);
  assert.equal(ui.devButton.getAttribute("aria-busy"),null);
});

test("Dev refresh errors remain visible, restore controls and allow retry",async()=>{
  let attempts=0;
  const ui=controls({hash:"#/settings",refresh:async()=>{if(++attempts===1) throw new Error("Check your connection and try again.");}});
  await ui.devButton.fire("click");
  assert.equal(ui.devStatus.getAttribute("role"),"alert");
  assert.equal(ui.devStatus.hidden,false);
  assert.match(ui.devStatus.textContent,/Could not refresh the app.*Check your connection and try again/);
  assert.equal(ui.app.inert,false);
  assert.equal(ui.devButton.disabled,false);
  assert.equal(ui.devButton.textContent,"Dev: Refresh app");
  assert.deepEqual(ui.navigations,[]);
  await ui.devButton.fire("click");
  assert.equal(ui.refreshes.length,2);
  assert.equal(ui.devStatus.getAttribute("role"),"status");
});

test("a Dev refresh does not navigate away after the route or originating page changes",async()=>{
  for(const change of ["route","page"]) {
    const operation=deferred(),ui=controls({hash:"#/settings",refresh:()=>operation.promise});
    const refreshing=ui.devButton.fire("click");
    if(change==="route") ui.location.hash="#/recipe/soup";
    else ui.devButton.isConnected=false;
    ui.refreshes[0].navigate("https://cook.example/?_dev_reload=new#/settings");
    operation.resolve();
    await refreshing;
    assert.deepEqual(ui.navigations,[]);
    assert.equal(ui.app.inert,false);
  }
});

test("Dev refresh waits for settings saves, rating writes and Drive connections",async()=>{
  for(const flags of [{saving:true},{pending:["soup"]},{connecting:true}]) {
    const ui=controls({hash:"#/settings"});
    ui.api.configure(flags);
    await ui.devButton.fire("click");
    assert.deepEqual(ui.refreshes,[]);
    assert.equal(ui.app.inert,false);
    assert.equal(ui.devButton.disabled,false);
    assert.match(ui.messages.at(-1),/current save or Drive connection to finish/);
  }
});
