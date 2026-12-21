const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const {runInNewContext} = require("node:vm");

const source=readFileSync(join(__dirname,"..","cookMode.js"),"utf8");
const dependencies=["inventory.js","recipeUnits.js","forms.js"].map(file=>readFileSync(join(__dirname,"..",file),"utf8")).join("\n");

function cooking(durations=[5,2,0],options={}) {
  const elements=new Map(),rendered=new Set(),intervals=new Map();
  const storage=new Map([["lecoookboook.settings.v1",JSON.stringify(options.settings||{})]]);
  let intervalId=0,exits=0,markup="";
  function node(tagName="div",attributes={},text="") {
    const listeners=new Map(),classes=new Set();
    return {
      tagName:tagName.toUpperCase(),dataset:{},textContent:text,disabled:false,
      setAttribute:(name,value)=>{attributes[name]=String(value);},
      getAttribute:name=>attributes[name]??null,
      classList:{toggle(name,force){if(force) classes.add(name);else classes.delete(name);}},
      focus(){this.focused=true;},
      addEventListener(type,listener){
        if(!listeners.has(type)) listeners.set(type,[]);
        listeners.get(type).push(listener);
      },
      fire(type,event={}) {for(const listener of listeners.get(type)||[]) listener({target:this,...event});},
      click(){if(!this.disabled) this.fire("click");},
      remove(){for(const id of rendered) elements.delete(id);rendered.clear();}
    };
  }
  const app=node();
  app.insertAdjacentHTML=(position,html)=>{
    markup=html;
    for(const match of html.matchAll(/<([a-z][a-z0-9-]*)\b([^>]*\bid="([^"]+)"[^>]*)>/gi)) {
      const attributes=Object.fromEntries(Array.from(match[2].matchAll(/([\w-]+)="([^"]*)"/g),item=>[item[1],item[2]]));
      const text=html.slice(match.index+match[0].length).split("<")[0];
      elements.set(match[3],node(match[1],attributes,text));
      rendered.add(match[3]);
    }
  };
  elements.set("app",app);
  const document={
    documentElement:{},
    getElementById:id=>elements.get(id)??null,
    querySelector:selector=>selector===".prep-checklist"?elements.get("prep-checklist")??null:null
  };
  const {CookMode:api,Inventory}=runInNewContext(dependencies+"\n"+source+"\n({CookMode,Inventory});",{
    document,navigator:{userActivation:{isActive:false},...options.navigator},
    AudioContext:options.AudioContext,
    localStorage:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value)},
    setInterval(callback,delay){assert.equal(delay,1000);intervals.set(++intervalId,callback);return intervalId;},
    clearInterval:id=>intervals.delete(id)
  });
  const recipe={id:"pasta",ingredients:[],steps:durations.map(duration=>({stage:"cook",action:"Cook the pasta",duration})),...options.recipe};
  api.open(recipe,()=>{exits++;});
  function element(id){const value=elements.get(id);assert.ok(value,`Expected #${id} to be rendered`);return value;}
  return {
    api,recipe,intervals,element,
    get html(){return markup;},
    history:()=>Array.from(Inventory.getCookedHistory()),
    reopen:nextRecipe=>api.open(nextRecipe,()=>{exits++;}),
    click:id=>element(id).click(),
    text:()=>element("timer-text").textContent,
    tick(seconds=1){for(let second=0;second<seconds;second++) for(const callback of [...intervals.values()]) callback();},
    get exits(){return exits;}
  };
}

test("clicking the timer starts, pauses and resumes the same countdown",()=>{
  const session=cooking();
  session.click("cook-next");
  assert.equal(session.element("timer-toggle").tagName,"BUTTON");
  assert.equal(session.text(),"05:00");
  assert.equal(session.element("timer-toggle").getAttribute("aria-pressed"),"false");
  assert.equal(session.element("timer-toggle").getAttribute("aria-label"),"Start timer");
  session.click("timer-toggle");
  assert.equal(session.intervals.size,1);
  assert.equal(session.element("timer-toggle").getAttribute("aria-pressed"),"true");
  assert.equal(session.element("timer-toggle").getAttribute("aria-label"),"Pause timer");
  session.tick(3);
  assert.equal(session.text(),"04:57");
  session.click("timer-toggle");
  assert.equal(session.intervals.size,0);
  assert.equal(session.element("timer-toggle").getAttribute("aria-pressed"),"false");
  session.tick(10);
  assert.equal(session.text(),"04:57");
  session.click("timer-toggle");
  session.tick();
  assert.equal(session.text(),"04:56");
  assert.equal(session.intervals.size,1);
});

test("Back on the opening prep screen returns without marking the recipe as cooked",()=>{
  const session=cooking();
  assert.doesNotMatch(session.html,/id="cook-back"[^>]*disabled/);
  session.click("cook-back");
  assert.equal(session.exits,1);
  assert.deepEqual(session.history(),[]);
  assert.throws(()=>session.element("cooking-overlay"),/Expected #cooking-overlay/);
});

test("prep includes only nonempty prep notes and keeps original ingredient indices and checked items",()=>{
  const recipe={
    servings:2,
    ingredients:[
      {name:"Minced beef",quantity:"500 g"},
      {name:"Stock",quantity:"1 cup",prep:"  "},
      {name:"Onion",quantity:"1",prep:"  Chop finely.  "},
      {name:"Salt",quantity:"to taste",prep:null}
    ]
  };
  const before=JSON.stringify(recipe);
  const session=cooking([0],{recipe,settings:{defaultServings:4}});
  assert.match(session.html,/data-prep-item="2"/);
  assert.match(session.html,/Chop finely\./);
  assert.match(session.html,/class="prep-quantity">2<\/span>/);
  assert.doesNotMatch(session.html,/Minced beef|Stock|Salt|data-prep-item="[013]"/);
  session.element("prep-checklist").fire("change",{target:{dataset:{prepItem:"2"},checked:true}});
  session.click("cook-next");
  session.click("cook-back");
  assert.match(session.html,/data-prep-item="2" checked/);
  assert.equal(JSON.stringify(recipe),before);
});

test("recipes without prep notes have a clear empty state and still reach cooking steps",()=>{
  const session=cooking([0],{recipe:{ingredients:[{name:"Rice",quantity:"100 g"}]}});
  assert.match(session.html,/No ingredients need prep\. Continue to the cooking steps\./);
  assert.doesNotMatch(session.html,/class="prep-checklist"/);
  session.click("cook-next");
  assert.match(session.html,/Cook the pasta/);
  const noSteps=cooking([]);
  assert.match(noSteps.html,/No ingredient prep notes\./);
});

test("cooking prep retains section order and source indices while omitting groups without prep",()=>{
  const recipe={advance_prep:true,advance_prep_note:"Marinate <overnight> below 40°F.",ingredients:[
    {name:"Chicken",quantity:"500 g",section:"Marinade"},
    {name:"Onion",quantity:"1",prep:"Chop",section:"Sauce"},
    {name:"Rice",quantity:"200 g",prep:"Rinse",section:"Rice"},
    {name:"Garlic",quantity:"2 cloves",prep:"Mince",section:"Sauce"}
  ],steps:[
    {section:"Day <before>",stage:"prep",action:"Marinate",ingredient_ids:[],heat:"none",duration:0},
    {section:"Cook today",stage:"cook",action:"Sear",ingredient_ids:[],heat:"high",duration:5}
  ]};
  const before=JSON.stringify(recipe);
  const session=cooking([],{recipe});
  assert.deepEqual([...session.html.matchAll(/class="prep-section-heading"><h3>(.*?)<\/h3>/g)].map(match=>match[1]),["Sauce","Rice","Sauce"]);
  assert.deepEqual([...session.html.matchAll(/data-prep-item="(\d+)"/g)].map(match=>match[1]),["1","2","3"]);
  assert.match(session.html,/Advance prep required/);
  assert.match(session.html,/Marinate &lt;<span class="time-mention">overnight<\/span>&gt; below <span class="temperature-mention">4°C<\/span>/);
  assert.doesNotMatch(session.html,/Chicken|Marinade/);
  session.element("prep-checklist").fire("change",{target:{dataset:{prepItem:"3"},checked:true}});
  session.click("cook-next");
  assert.match(session.html,/class="cook-section-title">Day &lt;before&gt;/);
  assert.match(session.html,/<p class="eyebrow">Prep<\/p>/);
  assert.doesNotMatch(session.html,/No heat/);
  session.click("cook-next");
  assert.match(session.html,/class="cook-section-title">Cook today/);
  assert.match(session.html,/<p class="eyebrow">Cook<\/p>/);
  assert.doesNotMatch(session.html,/high heat/);
  session.click("cook-back");
  session.click("cook-back");
  assert.match(session.html,/data-prep-item="3" checked/);
  assert.equal(JSON.stringify(recipe),before);
  assert.doesNotMatch(cooking([0]).html,/advance-prep-notice|prep-section-heading/);
});

test("the step's ingredient panel resolves IDs and scales and converts recipe amounts without changing recipes",()=>{
  const recipe={
    servings:2,
    ingredients:[
      {id:"flour-custom",name:"Plain flour",quantity:"1 cup"},
      {name:"Chicken Stock",quantity:"1 cup"},
      {id:"salt",name:"Salt",quantity:"1 tsp"},
      {id:"sauce",name:"Sauce <hot>",quantity:"to taste"},
      {id:"unused",name:"Unused carrots",quantity:"3"}
    ],
    steps:[{stage:"cook",action:"Mix <carefully>",ingredient_ids:["flour-custom","chicken-stock","salt","sauce","butter","flour-custom"],heat:"none",duration:0}]
  };
  const before=JSON.stringify(recipe);
  const session=cooking([],{recipe,settings:{defaultServings:4,defaultUnitSystem:"metric"}});
  session.click("cook-next");
  assert.match(session.html,/class="cooking-body"/);
  assert.match(session.html,/class="step-ingredient-panel" aria-label="Ingredients for this step" tabindex="0">\s*<ul class="step-ingredient-list"/);
  assert.match(session.html,/Plain flour<\/span><strong class="step-ingredient-quantity">240 g/);
  assert.match(session.html,/Chicken Stock<\/span><strong class="step-ingredient-quantity">473 mL/);
  assert.match(session.html,/Salt<\/span><strong class="step-ingredient-quantity">2 tsp/);
  assert.match(session.html,/Sauce &lt;hot&gt;<\/span><strong class="step-ingredient-quantity">to taste/);
  assert.match(session.html,/<li><span>Butter<\/span><\/li>/);
  assert.match(session.html,/Mix &lt;carefully&gt;/);
  assert.equal((session.html.match(/Plain flour/g)||[]).length,1);
  assert.doesNotMatch(session.html,/Unused carrots|timer-toggle|class="step-ingredients"/);
  assert.equal(JSON.stringify(recipe),before);
});

test("the step ingredient rows show only the prep notes for their linked ingredients",()=>{
  const recipe={
    servings:2,
    ingredients:[
      {id:"oil-sauce",name:"Olive oil",quantity:"1 tbsp",section:"Sauce",prep:"Warm <covered> for 30 seconds."},
      {id:"oil-topping",name:"Olive oil",quantity:"2 tbsp",section:"Topping",prep:"Set aside for the topping."},
      {id:"oil-marinade",name:"Olive oil",quantity:"3 tbsp",section:"Marinade",prep:"Whisk into the marinade."},
      {id:"onion",name:"Onion",quantity:"1",prep:" \n "}
    ],
    steps:[{stage:"cook",action:"Combine the ingredients.",ingredient_ids:["oil-topping","oil-sauce","onion","butter"],duration_seconds:0}]
  };
  const before=JSON.stringify(recipe);
  const session=cooking([],{recipe,settings:{defaultServings:4,defaultUnitSystem:"metric"}});
  session.click("cook-next");
  const rows=[...session.html.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/g)].map(([,row])=>row);
  assert.equal(rows.length,4);
  assert.match(rows[0],/Olive oil<\/span><strong class="step-ingredient-quantity">4 tbsp<\/strong>\s*<small class="step-ingredient-prep">Set aside for the topping\.<\/small>/);
  assert.match(rows[1],/Olive oil<\/span><strong class="step-ingredient-quantity">2 tbsp<\/strong>\s*<small class="step-ingredient-prep">Warm &lt;covered&gt; for <span class="time-mention">30 seconds<\/span>\.<\/small>/);
  assert.doesNotMatch(rows[2]+rows[3],/step-ingredient-prep/);
  assert.doesNotMatch(session.html,/Whisk into the marinade/);
  assert.equal(JSON.stringify(recipe),before);
});

test("a prepared component replaces its raw inputs in a later cooking step",()=>{
  const recipe={
    ingredients:[
      {id:"lemon",name:"Lemon juice",quantity:"2 tbsp",prep:"Juice the lemon."},
      {id:"soy",name:"Soy sauce",quantity:"1 tbsp"},
      {id:"rice",name:"Rice",quantity:"200 g"}
    ],
    steps:[
      {
        action:"Whisk the lemon juice and soy sauce to make Lemon & Soy Dressing. Set aside a bowl for the crispy topping.",
        ingredient_ids:["lemon","soy"],
        produces:{id:"dressing",name:"Lemon & Soy Dressing"},
        prepared_ids:["topping"]
      },
      {action:"Pour the Lemon & Soy Dressing over the rice.",ingredient_ids:["rice"],prepared_ids:["dressing"]},
      {action:"Make the crispy topping.",produces:{id:"topping",name:"Crispy topping"}}
    ]
  };
  const session=cooking([],{recipe});
  assert.match(session.html,/Juice the lemon\./);
  assert.doesNotMatch(session.html,/Lemon &amp; Soy Dressing/);

  session.click("cook-next");
  assert.match(session.html,/<span class="cook-ingredient-mention">Lemon &amp; Soy Dressing<\/span>/);
  assert.match(session.html.replace(/<[^>]*>/g,""),/Makes\s+Lemon &amp; Soy Dressing/);
  assert.match(session.html,/Lemon juice<\/span><strong class="step-ingredient-quantity">2 tbsp/);
  assert.match(session.html,/Soy sauce<\/span><strong class="step-ingredient-quantity">1 tbsp/);
  assert.doesNotMatch(session.html,/Crispy topping|class="cook-ingredient-mention">crispy topping/);

  session.click("cook-next");
  assert.match(session.html,/<span class="cook-ingredient-mention">Lemon &amp; Soy Dressing<\/span>/);
  const panel=session.html.match(/<section class="step-ingredient-panel"[^>]*>([\s\S]*?)<\/section>/)[1];
  assert.match(panel,/Lemon &amp; Soy Dressing/);
  assert.match(panel.replace(/<[^>]*>/g,""),/Prepared in\s+step 1/);
  assert.match(panel,/Rice<\/span><strong class="step-ingredient-quantity">200 g/);
  assert.doesNotMatch(panel,/Lemon juice|Soy sauce|2 tbsp|1 tbsp/);
});

test("recipe ingredient mentions highlight whole names while preserving instruction text",()=>{
  const action="Fold the RED ONIONS into the tomato and crème fraîche.\nAdd sauce (hot) & mild <gently> with salt. Keep the salted Olive Oil separate; the red onion stays raw.";
  const ingredients=[
    {id:"red-onion",name:"Red Onion"},{id:"onion",name:"Onion"},
    {id:"tomatoes",name:"Tomatoes"},{id:"creme",name:"Crème Fraîche"},
    {id:"sauce",name:"Sauce (hot) & mild"},{id:"salt",name:"Salt"},
    {id:"oil",name:"Olive Oil"}
  ];
  const steps=[{stage:"cook",action,ingredient_ids:["red-onion","onion","tomatoes","creme","sauce","salt","salt"]}];
  const session=cooking([],{recipe:{ingredients,steps}});
  session.click("cook-next");
  const heading=session.html.match(/<h2 class="cook-step-instruction"[^>]*>([\s\S]*?)<\/h2>/)[1];
  assert.deepEqual([...heading.matchAll(/class="cook-ingredient-mention">([^<]+)<\/span>/g)].map(match=>match[1]),[
    "RED ONIONS","tomato","crème fraîche","sauce (hot) &amp; mild","salt","Olive Oil","red onion"
  ]);
  assert.equal(heading.replace(/<\/?span[^>]*>/g,""),action.replace("&","&amp;").replace("<gently>","&lt;gently&gt;"));
});

test("recipe text highlights whole temperature and time phrases while leaving quantities plain",()=>{
  const highlight=runInNewContext(dependencies+"\nForms.highlightRecipeText;");
  const temperatures=["180°C","90℃","180 C","180 degrees Celsius","180–200°C","−18.5°C","-4 C","+37,5°C","180 to 200 °C","60°"];
  const durations=["30 seconds","1 hour 30 minutes","5–7 min","5 min–7 min","1 1/2 hours","½ hr","overnight","30-second","15-minute","3h","30s","1h30s"];
  const quantities="Use 350 g, 5 mL, 10 m of string, 12 C water, 1 C milk, and 1/2 C stock. Skip X180°C, 90°CelsiusExtra and 180CF.";
  const text=`Set <oven> to ${temperatures.join(", ")}.\n${durations.join(" then ")}. ${quantities}`;
  const html=highlight(text);
  assert.deepEqual([...html.matchAll(/class="temperature-mention">([^<]+)<\/span>/g)].map(match=>match[1]),temperatures);
  assert.deepEqual([...html.matchAll(/class="time-mention">([^<]+)<\/span>/g)].map(match=>match[1]),durations);
  assert.equal(html.replace(/<\/?span[^>]*>/g,""),text.replace("<oven>","&lt;oven&gt;"));
});

test("Fahrenheit conversion retains source Celsius equivalents and distinct oven settings",()=>{
  const normalize=runInNewContext(dependencies+"\nForms.normalizeTemperatures;");
  for(const [text,expected] of [
    ["350°F","177°C"],["-4°F","-20°C"],["101.3 °F","39°C"],["32.9F","1°C"],
    ["350–400 °F","177–204°C"],["325°F -350°F","163°C -177°C"],["-4 to 14 °F","-20 to -10°C"],
    ["350°F (180°C)","180°C"],["180 °C / 350°F","180 °C"],["350°F/180°C","180°C"],
    ["350 degrees Fahrenheit (180 degrees Celsius)","180 degrees Celsius"],
    ["350℉","177°C"],["50 ° F","10°C"],["180–200°C / 350–400°F","180–200°C"],
    ["180°C fan / 350°F conventional","180°C fan / 177°C conventional"],
    ["350°F or 180°C fan","177°C or 180°C fan"],
    ["350°F (170°C)","177°C (170°C)"],
    ["Rotate 90° and set the oven to 180 C.","Rotate 90° and set the oven to 180 C."]
  ]) {
    assert.equal(normalize(text),expected,text);
    assert.equal(normalize(expected),expected,expected);
  }
});

test("degree temperatures are highlighted while explicit rotation angles stay plain",()=>{
  const highlight=runInNewContext(dependencies+"\nForms.highlightRecipeText;");
  const text="Tilt the pan at a 45° angle. Turn the tray 180 degrees. Turn the oven up to 180 degrees. Rotate the lid when the pan reaches 90°C.";
  const html=highlight(text);
  assert.deepEqual([...html.matchAll(/class="temperature-mention">([^<]+)<\/span>/g)].map(match=>match[1]),["180 degrees","90°C"]);
  assert.equal(html.replace(/<\/?span[^>]*>/g,""),text);
});

test("cooking instructions highlight temperatures and times alongside ingredient tags",()=>{
  const recipe={
    ingredients:[{id:"sirloin",name:"Sirloin steak",tags:["steak","C"]}],
    steps:[{stage:"cook",action:"Cook the steak at 350°F for 30 seconds.",ingredient_ids:["sirloin"]}]
  };
  const session=cooking([],{recipe});
  session.click("cook-next");
  assert.match(session.html,/Cook the <span class="cook-ingredient-mention">steak<\/span> at <span class="temperature-mention">177°C<\/span> for <span class="time-mention">30 seconds<\/span>\.<\/h2>/);
});

test("steps without links use recipe ingredients and legacy actions still include linked names",()=>{
  const ingredients=[{id:"flour",name:"Plain flour"},{id:"onion",name:"Onion"}];
  const steps=[
    {stage:"cook",action:"Dust with flour."},
    {action:"Add",ingredient_ids:["onion"]},
    {action:"Add the onion.\nCook until soft.",ingredient_ids:["onion"]}
  ];
  const session=cooking([],{recipe:{ingredients,steps}});
  session.click("cook-next");
  assert.match(session.html,/Dust with <span class="cook-ingredient-mention">flour<\/span>\.<\/h2>/);
  session.click("cook-next");
  assert.match(session.html,/Add <span class="cook-ingredient-mention">Onion<\/span><\/h2>/);
  session.click("cook-next");
  assert.doesNotMatch(session.html,/<p class="eyebrow">/);
  assert.match(session.html,/Add the <span class="cook-ingredient-mention">onion<\/span>\.\nCook until soft\.<\/h2>/);
});

test("ingredient tags and permanent names highlight alongside linked ingredients",()=>{
  const recipe={
    ingredients:[
      {id:"onion",name:"Onion",quantity:"1"},
      {id:"sirloin",name:"Sirloin steak",quantity:"500 g",tags:["beef","steak"]}
    ],
    steps:[{
      action:"Fry the onion with beef, steak, salt, and pepper. Keep salted peppercorns and beefstock separate. Finish with butter.",
      ingredient_ids:["onion","butter"]
    }]
  };
  const session=cooking([],{recipe});
  session.click("cook-next");
  const matches=[...session.html.matchAll(/class="cook-ingredient-mention">([^<]+)<\/span>/g)].map(match=>match[1]);
  assert.deepEqual(matches,["onion","beef","steak","salt","pepper","butter"]);
  assert.match(session.html,/Onion<\/span><strong class="step-ingredient-quantity">1<\/strong>/);
  assert.match(session.html,/<li><span>Butter<\/span><\/li>/);
  assert.doesNotMatch(session.html,/Sirloin steak|500 g/);

  const cleared=cooking([],{recipe,settings:{permanentIngredients:[]}});
  cleared.click("cook-next");
  const clearedMatches=[...cleared.html.matchAll(/class="cook-ingredient-mention">([^<]+)<\/span>/g)].map(match=>match[1]);
  assert.deepEqual(clearedMatches,["onion","beef","steak","butter"]);
});

function deferred() {
  let resolve,reject;
  const promise=new Promise((yes,no)=>{resolve=yes;reject=no;});
  return {promise,resolve,reject};
}
function wakeLock() {
  let onRelease=()=>{};
  return {
    released:false,releases:0,
    addEventListener(type,listener) {assert.equal(type,"release");onRelease=listener;},
    async release() {this.releases++;this.released=true;onRelease();},
    externalRelease() {this.released=true;onRelease();}
  };
}
async function settle() {for(let turn=0;turn<5;turn++) await Promise.resolve();}

test("screen-awake control explains unsupported browsers and stays off",()=>{
  const session=cooking();
  const button=session.element("screen-toggle");
  assert.equal(button.dataset.state,"unavailable");
  assert.equal(button.disabled,true);
  assert.equal(button.getAttribute("aria-pressed"),"false");
  assert.match(button.getAttribute("title"),/browser cannot keep the screen awake/);
  assert.equal(session.element("screen-status").textContent,"Screen awake: Unavailable");
});

test("screen-awake status follows granted locks, manual toggles, step changes and external releases",async()=>{
  const request=deferred(),first=wakeLock(),second=wakeLock();
  let requests=0;
  const session=cooking([0],{navigator:{wakeLock:{request(type){assert.equal(type,"screen");return ++requests===1?request.promise:Promise.resolve(second);}}}});
  assert.equal(session.element("screen-toggle").dataset.state,"pending");
  assert.equal(session.element("screen-toggle").getAttribute("aria-pressed"),"false");
  request.resolve(first);
  await settle();
  assert.equal(session.element("screen-toggle").dataset.state,"on");
  assert.equal(session.element("screen-toggle").getAttribute("aria-pressed"),"true");
  assert.equal(session.element("screen-status").textContent,"Screen awake: On");
  assert.match(session.element("screen-toggle").getAttribute("title"),/Click to turn off/);
  session.click("cook-next");
  assert.equal(session.element("screen-toggle").dataset.state,"on");
  first.externalRelease();
  assert.equal(session.element("screen-toggle").dataset.state,"off");
  assert.equal(session.element("screen-toggle").getAttribute("aria-pressed"),"false");
  session.click("screen-toggle");
  await settle();
  assert.equal(session.element("screen-toggle").dataset.state,"on");
  session.click("screen-toggle");
  await settle();
  assert.equal(session.element("screen-toggle").dataset.state,"off");
  assert.equal(second.releases,1);
});

test("screen-awake request failures remain off and allow retry, including synchronous API errors",async()=>{
  const lock=wakeLock();
  let requests=0;
  const session=cooking([0],{navigator:{wakeLock:{request(){
    if(++requests===1) throw new Error("Unavailable now");
    if(requests===2) return Promise.reject(new Error("Denied"));
    return Promise.resolve(lock);
  }}}});
  assert.equal(session.element("screen-toggle").dataset.state,"error");
  session.click("screen-toggle");
  await settle();
  assert.equal(session.element("screen-toggle").dataset.state,"error");
  assert.equal(session.element("screen-toggle").getAttribute("aria-pressed"),"false");
  assert.match(session.element("screen-toggle").getAttribute("title"),/Click to try again/);
  session.click("screen-toggle");
  await settle();
  assert.equal(session.element("screen-toggle").dataset.state,"on");
  session.click("cook-back");
  await settle();
  assert.equal(lock.releases,1);
});

test("cancelling a pending wake lock releases a late grant without changing a newer lock",async()=>{
  const pending=deferred(),oldLock=wakeLock(),newLock=wakeLock();
  let requests=0;
  const session=cooking([0],{navigator:{wakeLock:{request:()=>++requests===1?pending.promise:Promise.resolve(newLock)}}});
  session.click("screen-toggle");
  assert.equal(session.element("screen-toggle").dataset.state,"off");
  session.click("screen-toggle");
  await settle();
  assert.equal(session.element("screen-toggle").dataset.state,"on");
  pending.resolve(oldLock);
  await settle();
  assert.equal(oldLock.releases,1);
  assert.equal(newLock.releases,0);
  assert.equal(session.element("screen-toggle").dataset.state,"on");
});

test("a failed wake-lock release keeps its actual On state and allows another attempt",async()=>{
  const pending=deferred(),lock=wakeLock();
  const release=lock.release.bind(lock);
  let attempts=0;
  lock.release=()=>++attempts===1?pending.promise:release();
  const session=cooking([0],{navigator:{wakeLock:{request:()=>Promise.resolve(lock)}}});
  await settle();
  session.click("screen-toggle");
  assert.equal(session.element("screen-toggle").dataset.state,"stopping");
  assert.equal(session.element("screen-toggle").getAttribute("aria-pressed"),"true");
  assert.equal(session.element("screen-toggle").disabled,true);
  pending.reject(new Error("Could not release"));
  await settle();
  assert.equal(session.element("screen-toggle").dataset.state,"on");
  assert.equal(session.element("screen-toggle").getAttribute("aria-pressed"),"true");
  assert.equal(session.element("screen-toggle").disabled,false);
  assert.match(session.element("screen-toggle").getAttribute("title"),/still on.*Click to try again/);
  session.click("screen-toggle");
  await settle();
  assert.equal(session.element("screen-toggle").dataset.state,"off");
  assert.equal(session.element("screen-toggle").getAttribute("aria-pressed"),"false");
});

test("exiting or replacing a session releases late grants without changing the new session",async()=>{
  const pending=deferred(),oldLock=wakeLock(),newLock=wakeLock();
  let requests=0;
  const session=cooking([0],{navigator:{wakeLock:{request:()=>++requests===1?pending.promise:Promise.resolve(newLock)}}});
  session.click("cook-back");
  session.reopen(session.recipe);
  await settle();
  assert.equal(session.element("screen-toggle").dataset.state,"on");
  pending.resolve(oldLock);
  await settle();
  assert.equal(oldLock.releases,1);
  assert.equal(session.element("screen-toggle").dataset.state,"on");
  session.api.close();
  await settle();
  assert.equal(newLock.releases,1);
});

test("minute adjustments preserve seconds and the running or paused state",()=>{
  const session=cooking();
  session.click("cook-next");
  session.click("timer-minus");
  assert.equal(session.text(),"04:00");
  assert.equal(session.intervals.size,0);
  session.click("timer-plus");
  assert.equal(session.text(),"05:00");
  assert.equal(session.intervals.size,0);
  session.click("timer-toggle");
  session.tick(7);
  session.click("timer-plus");
  assert.equal(session.text(),"05:53");
  assert.equal(session.intervals.size,1);
  session.click("timer-minus");
  assert.equal(session.text(),"04:53");
  session.tick();
  assert.equal(session.text(),"04:52");
  session.click("timer-toggle");
  session.click("timer-plus");
  session.tick(3);
  assert.equal(session.text(),"05:52");
  assert.equal(session.intervals.size,0);
  assert.equal(session.recipe.steps[0].duration,5);
});

test("subtracting to zero stops the timer and adding time keeps it paused",()=>{
  const session=cooking([1]);
  session.click("cook-next");
  session.click("timer-toggle");
  session.tick(3);
  session.click("timer-minus");
  assert.equal(session.text(),"00:00");
  assert.equal(session.intervals.size,0);
  assert.equal(session.element("timer-toggle").getAttribute("aria-pressed"),"false");
  session.click("timer-minus");
  assert.equal(session.text(),"00:00");
  session.click("timer-plus");
  assert.equal(session.text(),"01:00");
  assert.equal(session.intervals.size,0);
  session.click("timer-toggle");
  session.tick();
  assert.equal(session.text(),"00:59");
});

test("a completed countdown stops and clicking restarts with the recipe duration immediately",()=>{
  const session=cooking([1/60]);
  session.click("cook-next");
  assert.equal(session.text(),"00:01");
  session.click("timer-toggle");
  session.tick();
  assert.equal(session.text(),"00:00");
  assert.equal(session.intervals.size,0);
  assert.equal(session.element("timer-toggle").getAttribute("aria-label"),"Timer finished. Restart timer");
  assert.equal(session.element("timer-toggle").getAttribute("aria-pressed"),"false");
  session.click("timer-toggle");
  assert.equal(session.text(),"00:01");
  assert.equal(session.intervals.size,1);
});

function timerAudio() {
  const calls=[];
  class AudioContext {
    sampleRate=8000;
    state="suspended";
    destination={};
    constructor() { calls.push("open"); }
    async resume() { calls.push("resume");this.state="running"; }
    async close() { calls.push("close");this.state="closed"; }
    createBuffer(channels,length,sampleRate) {
      assert.equal(channels,1);
      assert.equal(sampleRate,this.sampleRate);
      const samples=new Float32Array(length);
      return {getChannelData:()=>samples};
    }
    createBufferSource() {
      const destination=this.destination;
      return {
        connect(node){assert.equal(node,destination);},
        start(){
          assert.equal(this.loop,true);
          assert.ok(this.buffer.getChannelData(0).some(sample=>sample!==0));
          calls.push("play");
        },
        stop(){calls.push("stop");},
        disconnect(){calls.push("disconnect");}
      };
    }
  }
  return {AudioContext,calls};
}

test("second-based steps support precise adjustments, alarms and restart",()=>{
  const audio=timerAudio();
  const step={action:"Whisk for 30 seconds",duration_seconds:30};
  const session=cooking([],{...audio,recipe:{steps:[step]}});
  session.click("cook-next");
  assert.equal(session.text(),"00:30");
  session.click("timer-minus-seconds");
  assert.equal(session.text(),"00:20");
  session.click("timer-plus-seconds");
  assert.equal(session.text(),"00:30");
  assert.equal(session.intervals.size,0);
  session.click("timer-toggle");
  session.tick(3);
  session.click("timer-minus-seconds");
  assert.equal(session.text(),"00:17");
  assert.equal(session.intervals.size,1);
  session.tick(16);
  assert.equal(session.text(),"00:01");
  assert.deepEqual(audio.calls,["open","resume"]);
  session.tick();
  assert.equal(session.text(),"00:00");
  assert.equal(session.intervals.size,0);
  assert.deepEqual(audio.calls,["open","resume","play"]);
  session.click("timer-toggle");
  assert.equal(session.text(),"00:30");
  assert.equal(session.intervals.size,1);
  assert.deepEqual(audio.calls,["open","resume","play","stop","disconnect"]);
  assert.equal(step.duration_seconds,30);
});

test("the countdown starts a repeated audible alarm only on expiry and lets the user silence it",()=>{
  const audio=timerAudio();
  const session=cooking([2/60],audio);
  session.click("cook-next");
  assert.match(session.html,/id="timer-alarm-stop" hidden/);
  assert.deepEqual(audio.calls,[]);
  session.click("timer-toggle");
  assert.deepEqual(audio.calls,["open","resume"]);
  session.tick();
  assert.deepEqual(audio.calls,["open","resume"]);
  session.tick();
  assert.deepEqual(audio.calls,["open","resume","play"]);
  assert.equal(session.element("timer-status").textContent,"Timer finished.");
  assert.equal(session.element("timer-action").textContent,"Finished");
  assert.equal(session.element("timer-alarm-stop").hidden,false);
  session.click("timer-alarm-stop");
  assert.deepEqual(audio.calls,["open","resume","play","stop","disconnect"]);
  assert.equal(session.element("timer-status").textContent,"");
  assert.equal(session.element("timer-alarm-stop").hidden,true);
  assert.equal(session.element("timer-toggle").focused,true);
  assert.equal(session.text(),"00:00");
  assert.equal(session.intervals.size,0);
});

test("advancing a step or exiting silences an active alarm and exiting releases its audio context",()=>{
  const audio=timerAudio();
  const session=cooking([1/60,1/60],audio);
  session.click("cook-next");
  session.click("timer-toggle");
  session.tick();
  session.click("cook-next");
  assert.deepEqual(audio.calls,["open","resume","play","stop","disconnect"]);
  assert.match(session.html,/id="timer-alarm-stop" hidden/);
  session.click("timer-toggle");
  session.tick();
  session.click("cook-close");
  assert.deepEqual(audio.calls,["open","resume","play","stop","disconnect","play","stop","disconnect","close"]);
  assert.equal(session.intervals.size,0);
});

test("timer completion can be acknowledged even without browser audio",()=>{
  const session=cooking([1/60]);
  session.click("cook-next");
  session.click("timer-toggle");
  session.tick();
  assert.equal(session.element("timer-status").textContent,"Timer finished.");
  assert.equal(session.element("timer-alarm-stop").hidden,false);
  session.click("timer-alarm-stop");
  assert.equal(session.element("timer-alarm-stop").hidden,true);
  assert.equal(session.text(),"00:00");
});

test("changing steps clears the timer and restores each step's recipe duration",()=>{
  const session=cooking();
  assert.equal(session.element("cook-step-heading").focused,true);
  session.click("cook-next");
  session.click("timer-plus");
  session.click("timer-toggle");
  session.tick();
  session.click("cook-next");
  assert.equal(session.intervals.size,0);
  assert.equal(session.text(),"02:00");
  session.click("cook-back");
  assert.equal(session.text(),"05:00");
  assert.equal(session.element("timer-toggle").getAttribute("aria-pressed"),"false");
  session.click("cook-next");
  session.click("timer-toggle");
  session.click("cook-next");
  assert.equal(session.intervals.size,0);
  assert.throws(()=>session.element("timer-toggle"),/Expected #timer-toggle/);
  session.tick(10);
});

test("exiting cooking clears the active countdown",()=>{
  const session=cooking();
  session.click("cook-next");
  session.click("timer-toggle");
  session.click("cook-close");
  assert.equal(session.intervals.size,0);
  assert.equal(session.exits,1);
  assert.throws(()=>session.element("cooking-overlay"),/Expected #cooking-overlay/);
  session.tick(10);
});
