const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const {runInNewContext} = require("node:vm");

const dependencies = ["inventory.js","cookbookSettings.js","recipeUnits.js","forms.js"]
  .map(file => readFileSync(join(__dirname,"..",file),"utf8")).join("\n");
const appSource = readFileSync(join(__dirname,"..","app.js"),"utf8");
const instrumented = appSource.replace("return {init,toast};",
  "return {renderDashboard,renderDetail,card,dietaryLabels,ingredientRows,detailSteps,advancePrepNotice,updateFilterSelection,getFilter:()=>filter,setRecipes:value=>{recipes=value;}};");
const plain = value => JSON.parse(JSON.stringify(value));

function recipe(id,fields = {}) {
  return {id,title:id,category:"Dinner",origin:"Italy",meat_type:"Vegetarian",cook_time:30,rating:4,pot_count:1,...fields};
}
function samples() {
  return [
    recipe("vegetarian-dinner"),
    recipe("vegan-sauce",{category:"Sauce",origin:"USA",meat_type:"Vegan",cook_time:15,rating:5,pot_count:0}),
    recipe("beef-dinner",{origin:"American",meat_type:"Beef",cook_time:45,rating:3,pot_count:2}),
    recipe("fish-starter",{category:"Starter",origin:"Japan",meat_type:"Fish",cook_time:60,rating:2,pot_count:3}),
    recipe("vegan-dinner",{origin:"France",meat_type:"Vegan"})
  ];
}
function dashboard(recipes = samples()) {
  const nodes = new Map(),storage = new Map();
  const node = () => {
    const listeners = new Map();
    return {
      innerHTML:"",dataset:{},addEventListener:(type,listener)=>listeners.set(type,listener),
      fire(type) { return listeners.get(type)?.({target:this}); },
      classList:{toggle(){}},
      setAttribute(){},focus(){},querySelector(){return null;},querySelectorAll(){return [];}
    };
  };
  const document = {
    getElementById(id) { if(!nodes.has(id)) nodes.set(id,node()); return nodes.get(id); },
    querySelectorAll:() => [],querySelector:selector => [".navbar",".detail-header"].includes(selector)?{offsetHeight:64}:null,activeElement:null
  };
  const api = runInNewContext(`${dependencies}\n${instrumented}\nApp;`,{
    document,window:{addEventListener(){}},location:{hash:"#/"},Intl,
    localStorage:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value)},
    RecipePhotos:{cover:()=>""},RecipeService:{canModifyRecipe:()=>true},ShoppingList:{hasRecipe:()=>false}
  });
  api.setRecipes(recipes);
  return {
    api,recipes,
    select(key,value,checked = true) { api.updateFilterSelection(key,String(value),checked); },
    click(id) { document.getElementById(id).fire("click"); },
    render() { api.renderDashboard(); return document.getElementById("app").innerHTML; },
    detail(id) { api.renderDetail(id); return document.getElementById("app").innerHTML; },
    ids() { return [...this.render().matchAll(/<article\b[^>]*\bdata-id="([^"]*)"/g)].map(match=>match[1]).sort(); },
    options(key) {
      const inputs=[...this.render().matchAll(new RegExp(`<input\\b[^>]*data-filter-option="${key}"[^>]*>`,"g"))];
      return inputs.map(([input])=>({
        value:input.match(/\bvalue="([^"]*)"/)[1],
        type:input.match(/\btype="([^"]*)"/)[1],
        checked:/\bchecked(?:\s|>)/.test(input)
      }));
    }
  };
}

test("recipe cards show one vegan label without rewriting their classification",() => {
  const original = recipe("buffalo-sauce",{category:"Sauce",meat_type:"Vegan"});
  const before = plain(original);
  const {api} = dashboard([original]);
  const html = api.card(original,"Italy",{Italy:"#009246"});
  const metadata = html.match(/<div class="card-meta">([\s\S]*)<\/div><\/div><\/article>/)[1];
  assert.equal((metadata.match(/Vegan/g)||[]).length,1);
  assert.doesNotMatch(metadata,/Vegetarian/);
  assert.deepEqual(original,before);
  assert.deepEqual(plain(api.dietaryLabels("Vegan")),["Vegan","Vegetarian"]);
});

test("recipe cards and details show total time as hours and minutes",()=>{
  const cases=[[45,"45 min"],[60,"1 hr"],[61,"1 hr 1 min"],[120,"2 hr"],[150,"2 hr 30 min"],["180","3 hr"]];
  const recipes=cases.map(([cook_time],index)=>recipe(`timed-${index}`,{cook_time}));
  const before=plain(recipes);
  const page=dashboard(recipes);
  cases.forEach(([,label],index)=>{
    const item=recipes[index];
    assert.ok(page.api.card(item,"Italy",{}).includes(`<div class="card-meta"><span class="time-mention">${label}</span>`));
    assert.ok(page.detail(item.id).includes(`<span class="tag time-mention">${label}</span>`));
  });
  assert.deepEqual(recipes,before);
});

test("recipe cards display accessible emojis for explicitly marked recipes",()=>{
  const {api}=dashboard();
  const marked=api.card(recipe("marked",{spicy:true,human:true}),"Italy",{});
  assert.match(marked,/aria-label="Spicy"[^>]*>🌶️/);
  assert.match(marked,/aria-label="Human-written or tested"[^>]*>👤/);
  const older=api.card(recipe("older",{spicy:"true",human:false}),"Italy",{});
  assert.doesNotMatch(older,/recipe-card-markers|aria-label="(?:Spicy|Human-written or tested)"/);
});

test("advance-prep cards require an explicit toggle and escape their timing note",()=>{
  const {api}=dashboard();
  const marked=recipe("overnight",{advance_prep:true,advance_prep_note:'Marinate <overnight> "covered"'});
  const before=plain(marked);
  const html=api.card(marked,"Italy",{});
  assert.match(html,/class="advance-prep-badge"/);
  assert.match(html,/title="Marinate &lt;overnight&gt; &quot;covered&quot;"/);
  assert.match(api.advancePrepNotice(marked),/Advance prep required/);
  assert.match(api.advancePrepNotice(marked),/Marinate &lt;<span class="time-mention">overnight<\/span>&gt;/);
  for(const advance_prep of [undefined,false,"true",1]) {
    const unmarked={...marked,advance_prep,steps:[{section:"Day before"}]};
    assert.doesNotMatch(api.card(unmarked,"Italy",{}),/advance-prep-badge/);
    assert.equal(api.advancePrepNotice(unmarked),"");
  }
  assert.deepEqual(marked,before);
});

test("recipe details collect ingredients by section and preserve row quantities",()=>{
  const {api}=dashboard();
  const original=recipe("sections",{ingredients:[
    {name:"Rice",quantity:"100 g",section:"Sauce <hot>"},
    {name:"Onion",quantity:"1",section:"Rice"},
    {name:"Garlic",quantity:"2 cloves",section:"Sauce <hot>"},
    {name:"Salt",quantity:"to taste"}
  ]});
  const before=plain(original);
  const html=api.ingredientRows(original,"metric",2);
  assert.deepEqual([...html.matchAll(/<h3>(.*?)<\/h3>/g)].map(match=>match[1]),["Sauce &lt;hot&gt;","Rice","Other ingredients"]);
  assert.deepEqual([...html.matchAll(/data-ingredient-index="(\d+)"/g)].map(match=>Number(match[1])),[0,2,1,3]);
  assert.match(html,/200 g/);
  assert.match(html,/4 cloves/);
  assert.deepEqual(original,before);
  const legacy=api.ingredientRows({...original,ingredients:[{name:"Rice",quantity:"100 g"}]},"original",1);
  assert.doesNotMatch(legacy,/recipe-ingredient-section|<h3>/);
});

test("step section runs keep global numbering and repeat titles without moving steps",()=>{
  const {api}=dashboard();
  const original=recipe("steps",{ingredients:[],steps:[
    {section:"Day before",action:"Marinate",ingredient_ids:[]},
    {section:"Cook today",action:"Sear",ingredient_ids:[]},
    {section:"Cook today",action:"Rest",ingredient_ids:[]},
    {section:"Day before",action:"Written order <retained>",ingredient_ids:[]}
  ]});
  const before=plain(original);
  const {html}=api.detailSteps(original);
  assert.deepEqual([...html.matchAll(/<h3>(.*?)<\/h3>/g)].map(match=>match[1]),["Day before","Cook today","Day before"]);
  assert.deepEqual([...html.matchAll(/class="step-number">(\d+)/g)].map(match=>match[1]),["1","2","3","4"]);
  assert.ok(html.indexOf("Marinate")<html.indexOf("Sear"));
  assert.ok(html.indexOf("Rest")<html.indexOf("Written order &lt;retained&gt;"));
  assert.deepEqual(original,before);
});

test("recipe instructions highlight ingredient names and keep legacy step instructions readable",()=>{
  const {api}=dashboard();
  const original=recipe("mentions",{ingredients:[
    {id:"garlic-sauce",name:"Garlic",section:"Sauce"},
    {id:"garlic-topping",name:"Garlic",section:"Topping"},
    {id:"garlic-powder",name:"Garlic powder",section:"Sauce"},
    {name:"Salt"}
  ],steps:[
    {stage:"cook",action:"Stir in the garlic.\n<Keep stirring> and add salt.",ingredient_ids:["garlic-topping"],heat:"high",duration:2},
    {action:"Add garlic powder and salt.",ingredient_ids:[]},
    {action:"Simmer",ingredient_ids:["garlic-sauce"],heat:"low"},
    {stage:"cook",action:"Fry",ingredient_ids:["garlic-powder"]}
  ]});
  const {html,ingredientSteps}=api.detailSteps(original);
  assert.match(html,/Stir in the <span class="cook-ingredient-mention">garlic<\/span>\.\n&lt;Keep stirring&gt;/);
  assert.match(html,/recipe-step-duration">2 min/);
  assert.match(html,/Simmer <span class="cook-ingredient-mention">Garlic<\/span>/);
  assert.match(html,/Fry <span class="cook-ingredient-mention">Garlic powder<\/span>/);
  assert.doesNotMatch(html,/step-meta|high|low|>Cook</);
  assert.deepEqual(original.ingredients.map(item=>plain(ingredientSteps.get(item))),[[3],[1],[2,4],[1,2]]);
  const rows=api.ingredientRows(original,"original",1,ingredientSteps);
  assert.deepEqual([...rows.matchAll(/aria-controls="([^"]+)"/g)].map(match=>match[1]),
    ["recipe-step-3","recipe-step-2 recipe-step-4","recipe-step-1","recipe-step-1 recipe-step-2"]);
});

test("recipe details show timer minutes and seconds alongside step instructions",()=>{
  const {api}=dashboard();
  const original=recipe("timer-steps",{ingredients:[],steps:[
    {action:"Whisk",duration_seconds:30},
    {action:"Warm",duration_seconds:90},
    {action:"Let it rest",duration:2},
    {action:"Serve",duration_seconds:0,duration:5}
  ]});
  const {html}=api.detailSteps(original);
  assert.deepEqual([...html.matchAll(/class="recipe-step-duration">([^<]+)/g)].map(match=>match[1]),
    ["30 sec","1 min 30 sec","2 min"]);
});

test("recipe instructions highlight ingredient tags and permanent names but link only recipe ingredients",()=>{
  const {api}=dashboard();
  const steak={id:"sirloin",name:"Sirloin steak",tags:["Beef","steak"]};
  const chillies={id:"red-chilli",name:"Red chilli",tags:["Chilli"]};
  const original=recipe("seasoned-steak",{ingredients:[steak,chillies],steps:[
    {action:"Season the steaks with salt and pepper. Add chilli flakes to the pan.",ingredient_ids:["sirloin"]},
    {action:"Sear the beef. Add a pinch of saltiness-adjusting seasoning.",ingredient_ids:[]}
  ]});
  const {html,ingredientSteps}=api.detailSteps(original);
  assert.deepEqual([...html.matchAll(/class="cook-ingredient-mention">([^<]+)/g)].map(match=>match[1]),
    ["steaks","salt","pepper","chilli","beef"]);
  assert.deepEqual([...ingredientSteps.keys()],[steak,chillies]);
  assert.deepEqual(plain(ingredientSteps.get(steak)),[1,2]);
  assert.deepEqual(plain(ingredientSteps.get(chillies)),[1]);
});

test("recipe details show where a component is made and used without linking its raw inputs to the later step",()=>{
  const lemon={id:"lemon",name:"Lemon juice",quantity:"2 tbsp",tags:["lemon"]};
  const soy={id:"soy",name:"Soy sauce",quantity:"1 tbsp"};
  const rice={id:"rice",name:"Rice",quantity:"200 g"};
  const original=recipe("dressed-rice",{ingredients:[lemon,soy,rice],steps:[
    {
      section:"Prep",
      action:"Whisk the lemon juice and soy sauce to make Lemon & Soy Dressing. Set aside a bowl for the crispy topping.",
      ingredient_ids:["lemon","soy"],
      produces:{id:"dressing",name:"Lemon & Soy Dressing"},
      prepared_ids:["topping"]
    },
    {
      section:"Assembly",
      action:"Pour the Lemon & Soy Dressing over the rice.",
      ingredient_ids:["rice"],
      prepared_ids:["dressing"]
    },
    {section:"Assembly",action:"Make the crispy topping.",produces:{id:"topping",name:"Crispy topping"}}
  ]});
  const page=dashboard([original]);
  const html=page.detail(original.id);
  const visibleText=html.replace(/<[^>]*>/g,"").replace(/\s+/g," ");
  assert.match(visibleText,/Makes Lemon &amp; Soy Dressing/);
  assert.match(visibleText,/Uses Lemon &amp; Soy Dressing from step 1/);
  assert.doesNotMatch(visibleText,/Uses Crispy topping/);
  assert.equal([...html.matchAll(/class="cook-ingredient-mention">Lemon &amp; Soy Dressing<\/span>/g)].length,2);
  assert.match(html,/Set aside a bowl for the crispy topping\./);

  const {ingredientSteps}=page.api.detailSteps(original);
  assert.deepEqual([...ingredientSteps.keys()],[lemon,soy,rice]);
  assert.deepEqual(plain(ingredientSteps.get(lemon)),[1]);
  assert.deepEqual(plain(ingredientSteps.get(soy)),[1]);
  assert.deepEqual(plain(ingredientSteps.get(rice)),[2]);
  const rows=page.api.ingredientRows(original,"original",1,ingredientSteps);
  assert.doesNotMatch(rows,/Lemon &amp; Soy Dressing|Crispy topping/);
});

test("recipe details highlight Celsius temperatures and times throughout instructions and prep notes",()=>{
  const {api}=dashboard();
  const original=recipe("oven",{advance_prep:true,advance_prep_note:"Chill for 2 hours below 4°C.",
    ingredients:[{name:"Butter",quantity:"100 g",prep:"Soften for 15 minutes at 20°C or <22°C."}],
    steps:[{action:"Bake the butter pastry at 350°F for 1 hour 30 minutes. Cool it to 20–22°C.",ingredient_ids:["butter"]}]
  });
  const {html}=api.detailSteps(original);
  assert.match(html,/class="cook-ingredient-mention">butter<\/span>/);
  assert.match(html,/class="temperature-mention">177°C<\/span> for <span class="time-mention">1 hour 30 minutes<\/span>/);
  assert.match(html,/class="temperature-mention">20–22°C<\/span>/);
  const ingredients=api.ingredientRows(original,"original",1);
  assert.match(ingredients,/class="time-mention">15 minutes<\/span>/);
  assert.match(ingredients,/class="temperature-mention">20°C<\/span> or &lt;<span class="temperature-mention">22°C<\/span>/);
  const notice=api.advancePrepNotice(original);
  assert.match(notice,/class="time-mention">2 hours<\/span>/);
  assert.match(notice,/class="temperature-mention">4°C<\/span>/);
});

test("multiple categories form a union and dietary selections intersect that union",() => {
  const page = dashboard();
  page.select("category","dinner");
  page.select("category","Sauce");
  assert.deepEqual(page.ids(),["beef-dinner","vegan-dinner","vegan-sauce","vegetarian-dinner"]);
  page.select("meat","Vegetarian");
  assert.deepEqual(page.ids(),["vegan-dinner","vegan-sauce","vegetarian-dinner"]);
  page.select("category","Sauce",false);
  assert.deepEqual(page.ids(),["vegan-dinner","vegetarian-dinner"]);
});

test("vegetarian defaults to vegan too and each checkbox can then be removed independently",() => {
  const page = dashboard();
  page.select("meat","Vegetarian");
  assert.deepEqual(plain(page.api.getFilter().meat).sort(),["Vegan","Vegetarian"]);
  page.select("meat","Vegan",false);
  assert.deepEqual(page.ids(),["vegetarian-dinner"]);
  page.select("meat","Vegan");
  page.select("meat","Vegetarian",false);
  assert.deepEqual(plain(page.api.getFilter().meat),["Vegan"]);
  assert.deepEqual(page.ids(),["vegan-dinner","vegan-sauce"]);
  page.select("meat","Vegan",false);
  assert.equal(page.ids().length,samples().length);
});

test("vegan-only selections stay specific while vegetarian search finds both classifications",() => {
  const page = dashboard();
  page.select("meat","Vegan");
  assert.deepEqual(page.ids(),["vegan-dinner","vegan-sauce"]);
  page.select("meat","Vegan",false);
  page.api.getFilter().search = "vegetarian";
  assert.deepEqual(page.ids(),["vegan-dinner","vegan-sauce","vegetarian-dinner"]);
  page.api.getFilter().search = "vegan";
  assert.deepEqual(page.ids(),["vegan-dinner","vegan-sauce"]);
});

test("multiple cuisines match normalized aliases and combine with other groups",() => {
  const page = dashboard();
  page.select("cuisine","United States");
  page.select("cuisine","Italy");
  assert.deepEqual(page.ids(),["beef-dinner","vegan-sauce","vegetarian-dinner"]);
  page.select("category","Dinner");
  assert.deepEqual(page.ids(),["beef-dinner","vegetarian-dinner"]);
  page.select("cuisine","United States",false);
  assert.deepEqual(page.ids(),["vegetarian-dinner"]);
});

test("new numeric selections replace earlier inclusive maximum and minimum thresholds",() => {
  const page = dashboard();
  page.select("time",30);
  assert.deepEqual(page.ids(),["vegan-dinner","vegan-sauce","vegetarian-dinner"]);
  page.select("time",15);
  assert.deepEqual(page.ids(),["vegan-sauce"]);
  page.select("time",30);
  page.select("rating",4);
  page.select("rating",5);
  assert.deepEqual(page.ids(),["vegan-sauce"]);
  page.select("rating",4);
  page.select("pots",1);
  assert.deepEqual(page.ids(),["vegan-dinner","vegan-sauce","vegetarian-dinner"]);
  page.select("pots",0);
  assert.deepEqual(page.ids(),["vegan-sauce"]);
  for(const [key,value] of [["time","30"],["rating","4"],["pots","0"]]) {
    assert.deepEqual(plain(page.api.getFilter()[key]),[value]);
    const options=page.options(key);
    assert.ok(options.every(option=>option.type==="radio"));
    assert.deepEqual(options.filter(option=>option.checked).map(option=>option.value),[value]);
  }
});

test("dropdown summaries name inactive filters and describe selected thresholds",() => {
  const page = dashboard();
  const summaries=()=>[...page.render().matchAll(/class="filter-summary-text">([^<]*)</g)].map(match=>match[1]);
  assert.deepEqual(summaries(),["Category (any)","Time (any)","Rating (any)","Cuisine (any)","Meat (any)","Pot count (any)"]);
  page.select("time",30);
  page.select("rating",4);
  page.select("pots",1);
  assert.deepEqual(summaries(),["Category (any)","Time (Up to 30 minutes)","Rating (At or above 4 stars)","Cuisine (any)","Meat (any)","Pot count (Up to 1 pot)"]);
});

test("the one-hour filter label keeps the inclusive 60-minute threshold",()=>{
  const page=dashboard([59,60,61].map(cook_time=>recipe(`timed-${cook_time}`,{cook_time})));
  const menu=page.render().match(/data-filter="time">([\s\S]*?)<\/details>/)[1];
  assert.match(menu,/value="60"[^>]*>\s*<span>Up to 1 hour<\/span>/);
  page.select("time",60);
  assert.match(page.render(),/class="filter-summary-text">Time \(Up to 1 hour\)<\/span>/);
  assert.deepEqual(page.options("time").filter(option=>option.checked),[{value:"60",type:"radio",checked:true}]);
  assert.deepEqual(page.ids(),["timed-59","timed-60"]);
});

test("pot filters use recorded counts and skip unknown values",() => {
  const page=dashboard([
    recipe("cold soup",{pot_count:0}),recipe("stew",{pot_count:"4"}),
    recipe("big batch",{pot_count:125}),recipe("legacy recipe",{pot_count:null})
  ]);
  assert.deepEqual(page.options("pots").map(option=>option.value),["0","4","125"]);
  page.select("pots",4);
  assert.deepEqual(page.ids(),["cold soup","stew"]);
  page.select("pots",125);
  assert.deepEqual(page.ids(),["big batch","cold soup","stew"]);
});

test("available options follow both the search and the other active filter groups",() => {
  const page = dashboard();
  const values=key=>page.options(key).map(option=>option.value);
  assert.deepEqual(values("category"),["Dinner","Starter","Sauce"]);
  page.select("category","Dinner");
  page.api.getFilter().search="vegetarian";
  assert.deepEqual(page.ids(),["vegan-dinner","vegetarian-dinner"]);
  assert.deepEqual(values("cuisine"),["France","Italy"]);
  assert.deepEqual(values("category"),["Dinner","Sauce"]);
  assert.deepEqual(values("time"),["30","45","60"]);
  assert.deepEqual(values("rating"),["3","4"]);
  assert.deepEqual(values("pots"),["1","2","3"]);
  assert.deepEqual(values("meat"),["Vegetarian","Vegan"]);
  assert.ok(page.options("category").every(option=>option.type==="checkbox"));
});

test("a search that excludes a selected option keeps it available to clear",() => {
  const page = dashboard();
  page.select("cuisine","Italy");
  page.api.getFilter().search="vegan-sauce";
  assert.deepEqual(page.ids(),[]);
  assert.deepEqual(page.options("cuisine"),[
    {value:"Italy",type:"checkbox",checked:true},
    {value:"United States",type:"checkbox",checked:false}
  ]);
  assert.deepEqual(page.options("category"),[]);
  assert.match(page.render(),/No recipes match your search and filters/);
  page.select("cuisine","Italy",false);
  assert.deepEqual(page.ids(),["vegan-sauce"]);
  assert.deepEqual(page.options("cuisine").map(option=>option.value),["United States"]);
});

test("the clear filters control resets all selections while retaining the search",() => {
  const page = dashboard();
  page.select("category","Sauce");
  page.select("meat","Vegetarian");
  page.select("cuisine","United States");
  page.select("time",15);
  page.select("rating",5);
  page.select("pots",0);
  page.api.getFilter().search = "vegetarian";
  assert.deepEqual(page.ids(),["vegan-sauce"]);
  page.click("clear-filters");
  assert.equal(page.api.getFilter().search,"vegetarian");
  for(const key of ["category","meat","cuisine","time","rating","pots"]) {
    assert.deepEqual(plain(page.api.getFilter()[key]),[]);
  }
  assert.deepEqual(page.ids(),["vegan-dinner","vegan-sauce","vegetarian-dinner"]);
});

test("custom categories are escaped and uncategorized recipes remain selectable",() => {
  const category = 'Family & "friends" <favourites>';
  const page = dashboard([recipe("custom",{category}),recipe("legacy",{category:undefined})]);
  const html = page.render();
  assert.ok(html.includes("Family &amp; &quot;friends&quot; &lt;favourites&gt;"));
  assert.ok(!html.includes(category));
  page.select("category",category);
  assert.deepEqual(page.ids(),["custom"]);
  page.select("category",category,false);
  page.select("category","Uncategorized");
  assert.deepEqual(page.ids(),["legacy"]);
});
