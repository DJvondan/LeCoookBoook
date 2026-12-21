const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const {runInNewContext} = require("node:vm");

const source=["inventory.js","cookbookSettings.js","forms.js","recipeImport.js"].map(file=>readFileSync(join(__dirname,"..",file),"utf8")).join("\n");

function importer(settings={}) {
  const storage=new Map();
  const {RecipeImport,CookbookSettings}=runInNewContext(source+"\n({RecipeImport,CookbookSettings});",{
    localStorage:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value)},
    RecipePhotos:{render:()=>""}
  });
  CookbookSettings.set({...CookbookSettings.get(),...settings});
  return {api:RecipeImport,settings:CookbookSettings,parse:data=>RecipeImport.parse(JSON.stringify(data))};
}
function recipe(fields={}) {
  return {
    title:"Garlic mushrooms",origin:"France",cook_time:15,servings:2,rating:4,
    meat_type:"Vegan",pot_count:1,
    ingredients:[{id:"mushrooms",name:"Mushrooms",quantity:"200 g",prep:"Slice"}],
    steps:[{stage:"cook",action:"Fry the mushrooms",ingredient_ids:["mushrooms"],heat:"medium",duration:5}],
    ...fields
  };
}

function markdownClipboard(source, whitespace="&#x20;") {
  const lines=source.split("\n");
  return '"'+lines.map((line,index)=>
    (index ? "\\"+whitespace+line : line)+(index<lines.length-1 ? "\\".repeat(3) : "")
  ).join("\n")+'"';
}

test("plain and fenced recipe JSON still import unchanged",()=>{
  const {api}=importer();
  const plain=JSON.stringify(recipe(),null,2);
  const expected=JSON.stringify(api.parse(plain));
  for(const copied of [plain,"  "+plain+"\n",`\x60\x60\x60json\n${plain}\n\x60\x60\x60`,`\x60\x60\x60\r\n${plain}\r\n\x60\x60\x60`]) {
    assert.equal(JSON.stringify(api.parse(copied)),expected);
  }
});

test("recipe JSON copied as a JSON string or with extra outer quotes is unwrapped",()=>{
  const {api}=importer();
  const plain=JSON.stringify(recipe(),null,2);
  const expected=JSON.stringify(api.parse(plain));
  for(const copied of [JSON.stringify(plain),JSON.stringify(JSON.stringify(plain)),'"'+plain+'"']) {
    assert.equal(JSON.stringify(api.parse(copied)),expected);
  }
});

test("Markdown clipboard line breaks and escaped whitespace import a complete recipe",()=>{
  const {api}=importer();
  const plain=JSON.stringify(recipe({schema_version:2,title:"Creamed Spinach",category:"Dinner",origin:"Unspecified",cook_time:25,servings:8}),null,2);
  const expected=JSON.stringify(api.parse(plain));
  for(const whitespace of ["&#x20;","&#32;"," "]) {
    assert.equal(JSON.stringify(api.parse(markdownClipboard(plain,whitespace))),expected);
  }
  for(const suffix of ["\\","\\\\","\\\\\\"]) {
    assert.equal(JSON.stringify(api.parse(plain.replace(/\n/g,suffix+"\n"))),expected);
  }
});

test("Markdown escapes around JSON punctuation are cleaned",()=>{
  const {api}=importer();
  const plain=JSON.stringify(recipe(),null,2);
  const expected=JSON.stringify(api.parse(plain));
  assert.equal(JSON.stringify(api.parse(plain.replace(/[{}\[\],:]/g,"\\$&"))),expected);
});

test("cleanup preserves literal recipe text, entities and legitimate JSON escapes",()=>{
  const {api}=importer();
  const plain=JSON.stringify(recipe({
    title:'Chef "Ada" &amp; mushrooms',
    ingredients:[{id:"mushrooms",name:"Mushrooms",quantity:"200 g",prep:'Keep &#x20;, &#32;, &quot;, *bold* and \\_ as written.'}],
    steps:[{stage:"cook",action:'Read C:\\Recipes\\spinach.txt; say "done".\nUse the marked \\n line.',ingredient_ids:["mushrooms"],heat:"medium",duration:5}]
  }),null,2);
  const expected=JSON.stringify(api.parse(plain));
  for(const copied of [plain,JSON.stringify(plain),markdownClipboard(plain)]) {
    assert.equal(JSON.stringify(api.parse(copied)),expected);
  }
});

test("cleanup rejects incomplete, malformed or ambiguous recipe JSON",()=>{
  const {api}=importer();
  const plain=JSON.stringify(recipe(),null,2);
  for(const copied of [
    plain.slice(0,-1),
    markdownClipboard(plain.slice(0,-1)),
    plain.replace(/\n}$/,",\n}"),
    plain+"\n"+plain,
    `\x60\x60\x60json\n${plain}\n\x60\x60\x60\n\x60\x60\x60json\n${plain}\n\x60\x60\x60`
  ]) {
    assert.throws(()=>api.parse(copied),/JSON/i);
  }
  for(const copied of ["[]",JSON.stringify("[]"),"null","42",JSON.stringify("just a sentence")]) {
    assert.throws(()=>api.parse(copied),/JSON object|recipe JSON/i);
  }
});

test("cleaned clipboard output still receives recipe schema validation",()=>{
  const {api}=importer();
  const invalid=JSON.stringify(recipe({steps:[{action:"Cook",ingredient_ids:["missing"],heat:"low",duration:1}]}),null,2);
  assert.throws(()=>api.parse(markdownClipboard(invalid)),/ingredient_ids must be an array of IDs from ingredients/);
});

test("legacy imports gain schema version 3 and a category without trusting supplied identities",()=>{
  const {parse}=importer();
  const result=parse(recipe({id:"another-recipe",author:"other@example.com",image_paths:["remote.webp"]}));
  assert.equal(result.schema_version,3);
  assert.equal(result.category,"Uncategorized");
  assert.equal(result.id,"garlic-mushrooms");
  assert.equal(Object.hasOwn(result,"author"),false);
  assert.deepEqual(Array.from(result.image_paths),[]);
  assert.equal(result.ingredients[0].prep,"Slice");
  assert.equal(result.steps[0].stage,"cook");
});

test("import accepts explicit Spicy booleans and leaves Human marks to the owner",()=>{
  const {api,parse}=importer();
  for(const spicy of [true,false,undefined]) {
    const result=parse(recipe({spicy,human:true}));
    assert.equal(result.spicy,spicy);
    assert.equal(Object.hasOwn(result,"spicy"),spicy!==undefined);
    assert.equal(Object.hasOwn(result,"human"),false);
  }
  for(const spicy of ["true",1,null,{}]) {
    assert.throws(()=>parse(recipe({spicy})),/spicy must be a boolean when provided/);
  }
  assert.match(api.getPrompt(),/spicy: optional boolean\. Set true if the source describes the dish as spicy/);
});

test("the prompt uses cuisine and imports accept both cuisine and the legacy origin key",()=>{
  const {api,parse}=importer();
  const prompt=api.getPrompt();
  assert.match(prompt,/- cuisine: the full English name/);
  const example=JSON.parse(/Example:\s*\n\x60{3}json\n([\s\S]*?)\n\x60{3}/.exec(prompt)[1]);
  assert.equal(example.cuisine,"Mediterranean");
  assert.equal(parse(example).origin,"Mediterranean");
  assert.equal(parse(recipe()).origin,"France");
  assert.equal(parse(recipe({cuisine:"US"})).origin,"United States");
  for(const cuisine of [null,7," "]) {
    assert.throws(()=>parse(recipe({cuisine})),/cuisine must be a nonempty string/);
  }
});

test("legacy imports retain minute timers and heat with their canonical category labels",()=>{
  const {parse}=importer({categories:["Dinner","Picnic"]});
  for(const schema_version of [undefined,1,2,3]) {
    const result=parse(recipe({schema_version,category:"  picnic  "}));
    assert.equal(result.category,"Picnic");
    assert.equal(result.schema_version,3);
    assert.equal(result.steps[0].duration,5);
    assert.equal(result.steps[0].heat,"medium");
    assert.equal(Object.hasOwn(result.steps[0],"duration_seconds"),false);
  }
  const step=recipe().steps[0];
  assert.throws(()=>parse(recipe({steps:[{...step,duration:1.5}]})),/Step 1 duration must be a whole number/);
  assert.throws(()=>parse(recipe({steps:[{...step,heat:undefined}]})),/Step 1 heat must be none, low, medium, or high/);
});

test("schema version 4 uses whole seconds and keeps heat guidance in the action",()=>{
  const {parse}=importer({categories:["Dinner","Picnic"]});
  const action="Fry the mushrooms over medium heat for 30 seconds.";
  const step={stage:"cook",action,ingredient_ids:["mushrooms"],section:"Cooking"};
  const fromVersion4=fields=>parse(recipe({schema_version:4,category:"picnic",steps:[{...step,...fields}]}));
  for(const duration_seconds of [0,30,95,Number.MAX_SAFE_INTEGER]) {
    const result=fromVersion4({duration_seconds,duration:5,heat:"high"});
    assert.equal(result.schema_version,4);
    assert.equal(result.category,"Picnic");
    assert.deepEqual(JSON.parse(JSON.stringify(result.steps[0])),{...step,duration_seconds});
  }
  assert.equal(fromVersion4({duration_seconds:30}).steps[0].duration_seconds,30);
  for(const duration_seconds of [undefined,null,-1,1.5,"30",Number.MAX_SAFE_INTEGER+1]) {
    assert.throws(()=>fromVersion4({duration_seconds,duration:5}),/Step 1 duration_seconds must be a whole number 0 or greater/);
  }
});

test("imports use Celsius in notes and instructions without changing elapsed time or countdowns",()=>{
  const {parse}=importer();
  const action="Bake at 350°F (180°C) for 15–18 minutes.\nUse the 350–400 °F setting for the next batch.";
  for(const schema_version of [undefined,1,2,3,4]) {
    const timing=schema_version===4?{duration_seconds:0}:{heat:"medium",duration:0};
    const step={stage:"cook",action,ingredient_ids:["mushrooms"],...timing};
    const result=parse(recipe({
      schema_version,cook_time:95,advance_prep:true,advance_prep_note:"Chill at 39°F for at least 4 hours.",
      ingredients:[{...recipe().ingredients[0],prep:"Bring to 68 °F for 20 minutes."}],steps:[step]
    }));
    assert.equal(result.cook_time,95);
    assert.equal(result.advance_prep_note,"Chill at 4°C for at least 4 hours.");
    assert.equal(result.ingredients[0].prep,"Bring to 20°C for 20 minutes.");
    assert.deepEqual(JSON.parse(JSON.stringify(result.steps[0])),{
      ...step,action:"Bake at 180°C for 15–18 minutes.\nUse the 177–204°C setting for the next batch."
    });
  }
});

test("unsupported categories and schema versions fail with actionable errors",()=>{
  const {parse}=importer();
  assert.throws(()=>parse(recipe({category:"Brunch"})),/category must be one of.*Ask the cookbook owner to add a new category in Settings/);
  for(const schema_version of [0,5,"3","4",null]) {
    assert.throws(()=>parse(recipe({schema_version,category:"Dinner"})),/Unsupported schema_version/);
  }
  assert.throws(()=>parse(recipe({category:7})),/category must be a nonempty string/);
});

test("import accepts whole pot counts without a cookbook limit",()=>{
  const {parse}=importer({maxPotCount:2});
  for(const pot_count of [0,5,105,Number.MAX_SAFE_INTEGER]) {
    assert.equal(parse(recipe({pot_count})).pot_count,pot_count);
  }
  for(const pot_count of [-1,1.5,"3",Number.MAX_SAFE_INTEGER+1]) {
    assert.throws(()=>parse(recipe({pot_count})),/pot_count must be a whole number 0 or greater/);
  }
});

test("the copied prompt and its valid example reflect changed cookbook settings",()=>{
  const {api,settings,parse}=importer();
  settings.set({...settings.get(),categories:["Picnic"],maxPotCount:1});
  const prompt=api.getPrompt();
  assert.match(prompt,/- schema_version: 4\./);
  assert.match(prompt,/- category: exactly one of "Picnic", "Uncategorized"/);
  assert.match(prompt,/- pot_count: a nonnegative whole number/);
  assert.doesNotMatch(prompt,/maximum pot count/);
  const example=JSON.parse(/Example:\s*\n\x60{3}json\n([\s\S]*?)\n\x60{3}/.exec(prompt)[1]);
  assert.equal(example.category,"Picnic");
  assert.equal(example.pot_count,2);
  assert.equal(parse(example).title,"Lemon Chickpeas with Rice");
  assert.equal(example.ingredients.find(ingredient=>ingredient.name==="Olive oil").quantity,"1 tbsp");
});

test("the prompt requests an easily copied JSON code block without encoded wrapping",()=>{
  const {api}=importer();
  const prompt=api.getPrompt();
  assert.match(prompt,/exactly one fenced code block labeled json/);
  assert.match(prompt,/code block[’']s Copy button/);
  assert.match(prompt,/Do not wrap the object in quotation marks, serialize it as a JSON string, or add Markdown escaping or HTML entities/);
  assert.doesNotMatch(prompt,/no Markdown fences/);
  const example=/Example:\s*\n(\x60{3}json\n[\s\S]*?\n\x60{3})/.exec(prompt)[1];
  assert.doesNotThrow(()=>api.parse(example));
});

test("the prompt limits ingredients and instructions to the supplied recipe",()=>{
  const prompt=importer().api.getPrompt();
  assert.match(prompt,/every ingredient explicitly named in the recipe's ingredient list or method/);
  assert.match(prompt,/Never add, infer, substitute, or replace ingredients on your own/);
  assert.match(prompt,/Salt, pepper, oil, water, garnishes, and sides are included only when the recipe explicitly calls for them as ingredients/);
  assert.match(prompt,/Ignore suggested substitutions, variations, serving suggestions/);
  assert.match(prompt,/Never copy example ingredients, amounts, or instructions/);
  assert.match(prompt,/Keep the recipe's ingredients and instructions in their source order/);
  assert.match(prompt,/Omit a stage label if it would require changing the source order/);
  assert.match(prompt,/check every ingredient row, prep note, and step against the source/);
});

test("the prompt distinguishes solid mass from liquid volume and prioritizes source metric amounts",()=>{
  const prompt=importer().api.getPrompt();
  assert.match(prompt,/measured solids in g or kg.*liquids in mL or L/);
  assert.match(prompt,/Prefer metric weights or volumes supplied by the source recipe for larger measurements/);
  assert.match(prompt,/ingredient-specific weight equivalent or density/);
  assert.match(prompt,/1 cup of plain\/all-purpose flour is approximately 120 g/);
  assert.match(prompt,/1 cup of stock is approximately 237 mL/);
  assert.match(prompt,/Never convert 1 cup of flour to 237 g or 237 mL/);
  assert.match(prompt,/do not assume every cup is 250 mL/);
  assert.match(prompt,/retain its original cup or spoon measurement instead of inventing a conversion or expressing a dry ingredient as mL/);
  assert.match(prompt,/A missing conversion alone does not require clarification/);
  assert.match(prompt,/same quantities in prep notes and step instructions.*including preserved tsp and tbsp/);
});

test("the prompt preserves practical spoon measures for solids and liquids",()=>{
  const prompt=importer().api.getPrompt();
  assert.match(prompt,/Preserve source teaspoon and tablespoon amounts as tsp and tbsp for both solids and liquids/);
  assert.match(prompt,/keep "1\/2 tsp black pepper" and "1 tbsp olive oil" rather than replacing them with grams or mL/);
  assert.match(prompt,/Do not invent spoon equivalents when the source supplies only a weight or metric volume/);
});

test("the prompt example keeps counts, metric package sizes and practical spoon measures",()=>{
  const {api,parse}=importer();
  const prompt=api.getPrompt();
  assert.match(prompt,/Preserve useful counts such as eggs, onions, cloves, cans, and pinches/);
  assert.match(prompt,/keep "to taste"/);
  assert.match(prompt,/"1 can \(400 g\)" or "1 bottle \(500 mL\)"/);
  const example=JSON.parse(/Example:\s*\n\x60{3}json\n([\s\S]*?)\n\x60{3}/.exec(prompt)[1]);
  assert.doesNotThrow(()=>parse(example));
  assert.equal(example.ingredients.find(ingredient=>ingredient.name==="Chickpeas").quantity,"1 can (400 g)");
  assert.equal(example.ingredients.find(ingredient=>ingredient.name==="Olive oil").quantity,"1 tbsp");
  for(const ingredient of example.ingredients) assert.doesNotMatch(ingredient.quantity,/\b(?:cups?|oz|lb)\b/i);
});

test("the prompt models reusable components without adding them to the ingredient list",()=>{
  const {api,parse}=importer();
  const prompt=api.getPrompt();
  assert.match(prompt,/add its ID to prepared_ids/);
  assert.match(prompt,/Do not repeat the component's ingredients unless the step adds more of them separately/);
  const example=JSON.parse(/Example:\s*\n\x60{3}json\n([\s\S]*?)\n\x60{3}/.exec(prompt)[1]);
  const result=parse(example);
  const maker=result.steps.find(step=>step.produces);
  assert.deepEqual(Array.from(maker.ingredient_ids),["olive-oil","onion","chickpeas"]);
  assert.equal(result.ingredients.some(ingredient=>ingredient.id===maker.produces.id),false);
  const consumers=result.steps.filter(step=>step.prepared_ids?.includes(maker.produces.id));
  assert.equal(consumers.length,2);
  assert.ok(consumers.every(step=>step.ingredient_ids.every(id=>!maker.ingredient_ids.includes(id))));
});

test("source cup, spoon and weight quantities remain importable without invented conversions",()=>{
  const {parse}=importer();
  const result=parse(recipe({ingredients:[
    {name:"Flour",quantity:"1 cup"},{name:"Stock",quantity:"1 cup"},
    {name:"Black pepper",quantity:"1/2 tsp"},{name:"Olive oil",quantity:"1 tbsp"},
    {name:"Baking powder",quantity:"4 g"}
  ],steps:[]}));
  assert.equal(result.ingredients[0].quantity,"1 cup");
  assert.equal(result.ingredients[1].quantity,"1 cup");
  assert.equal(result.ingredients[2].quantity,"1/2 tsp");
  assert.equal(result.ingredients[3].quantity,"1 tbsp");
  assert.equal(result.ingredients[4].quantity,"4 g");
});

test("category support retains ingredient-reference and stage-order validation",()=>{
  const {parse}=importer();
  assert.throws(()=>parse(recipe({category:"Dinner",steps:[{action:"Cook",ingredient_ids:["missing"],heat:"low",duration:1}]})),/ingredient_ids must be an array of IDs from ingredients/);
  assert.throws(()=>parse(recipe({category:"Dinner",steps:[
    {stage:"finish",action:"Serve",ingredient_ids:[],heat:"none",duration:0},
    {stage:"cook",action:"Cook",ingredient_ids:[],heat:"low",duration:1}
  ]})),/out of order/);
});

test("sectioned imports retain source order, component amounts and explicit ingredient references",()=>{
  const {parse}=importer();
  const original=recipe({schema_version:3,advance_prep:true,advance_prep_note:"  Marinate overnight.  ",
    ingredients:[
      {id:"oil-marinade",name:"Olive oil",quantity:"2 tbsp",section:"  Marinade \n ingredients  "},
      {id:"oil-topping",name:"Olive oil",quantity:"1 tsp",section:"Topping"}
    ],
    steps:[
      {section:" Day   before ",stage:"prep",action:"Mix the marinade and leave overnight.",ingredient_ids:["oil-marinade"],heat:"none",duration:0},
      {section:"Day before",stage:"finish",action:"Cover the marinade.",ingredient_ids:[],heat:"none",duration:0},
      {section:"Cooking",stage:"prep",action:"Warm the pan.",ingredient_ids:[],heat:"low",duration:0},
      {section:"Cooking",stage:"finish",action:"Add the topping.",ingredient_ids:["oil-topping"],heat:"none",duration:0}
    ]
  });
  const before=JSON.stringify(original);
  const result=parse(original);
  assert.equal(result.advance_prep,true);
  assert.equal(result.advance_prep_note,"Marinate overnight.");
  assert.deepEqual(Array.from(result.ingredients,item=>[item.id,item.section,item.quantity]),[
    ["oil-marinade","Marinade ingredients","2 tbsp"],["oil-topping","Topping","1 tsp"]
  ]);
  assert.deepEqual(Array.from(result.steps,item=>item.section),["Day before","Day before","Cooking","Cooking"]);
  assert.deepEqual(Array.from(result.steps.at(-1).ingredient_ids),["oil-topping"]);
  assert.equal(JSON.stringify(original),before);
});

test("prepared component links survive legacy and current imports across sections",()=>{
  const {parse}=importer();
  for(const schema_version of [3,4]) {
    const timing=schema_version===4?{duration_seconds:0}:{heat:"none",duration:0};
    const result=parse(recipe({schema_version,steps:[
      {section:"Sauce",action:"Make the mushroom sauce.",ingredient_ids:["mushrooms"],produces:{id:"mushroom-sauce",name:"  Mushroom   sauce  "},prepared_ids:[],...timing},
      {section:"Assembly",action:"Add the mushroom sauce.",ingredient_ids:[],prepared_ids:["mushroom-sauce","mushroom-sauce"],...timing}
    ]}));
    assert.equal(result.schema_version,schema_version);
    assert.equal(result.ingredients.length,1);
    assert.deepEqual({...result.steps[0].produces},{id:"mushroom-sauce",name:"Mushroom sauce"});
    assert.equal(Object.hasOwn(result.steps[0],"prepared_ids"),false);
    assert.deepEqual(Array.from(result.steps[1].ingredient_ids),[]);
    assert.deepEqual(Array.from(result.steps[1].prepared_ids),["mushroom-sauce"]);
  }
});

test("prepared component links require the right namespace and an earlier unique producer",()=>{
  const {parse}=importer();
  const make={action:"Make the mushroom sauce.",ingredient_ids:["mushrooms"],produces:{id:"sauce",name:"Mushroom sauce"},duration_seconds:0};
  const use={action:"Add the mushroom sauce.",ingredient_ids:[],prepared_ids:["sauce"],duration_seconds:0};
  const parseSteps=(...steps)=>parse(recipe({schema_version:4,steps}));
  assert.throws(()=>parseSteps(use,make),/Step 1 prepared_ids.*earlier steps/);
  assert.throws(()=>parseSteps({...make,prepared_ids:["sauce"]}),/Step 1 prepared_ids.*earlier steps/);
  assert.throws(()=>parseSteps(make,{...use,prepared_ids:["mushrooms"]}),/Step 2 prepared_ids.*earlier steps/);
  assert.throws(()=>parseSteps(make,{...use,ingredient_ids:["sauce"]}),/Step 2 ingredient_ids.*IDs from ingredients/);
  assert.throws(()=>parseSteps(make,make),/Step 2 produces needs a unique id/);
  assert.throws(()=>parseSteps({...make,produces:{...make.produces,name:"  "}}),/Step 1 produces name must be a nonempty string/);
  assert.throws(()=>parseSteps(make,{...use,prepared_ids:"sauce"}),/Step 2 prepared_ids must be an array/);
});

test("stage order restarts only for a different normalized contiguous section and never reorders steps",()=>{
  const {parse}=importer();
  const step=(section,stage,action)=>({section,stage,action,ingredient_ids:[],heat:"none",duration:0});
  const result=parse(recipe({schema_version:3,steps:[
    step("Day before","finish","Put aside."),step("Cooking","prep","Prepare the pan."),step("Day before","cook","Finish reheating.")
  ]}));
  assert.deepEqual(Array.from(result.steps,value=>value.action),["Put aside.","Prepare the pan.","Finish reheating."]);
  assert.throws(()=>parse(recipe({steps:[step(" Day   before ","finish","Put aside."),step("Day before","prep","Chop.")]})),/out of order.*within each section/);
  assert.throws(()=>parse(recipe({steps:[step("  ","finish","Serve."),step("","cook","Cook.")]})),/out of order/);
});

test("optional section titles validate types and omit blank values",()=>{
  const {parse}=importer();
  const original=recipe();
  for(const section of [null,7,true,{},[]]) {
    assert.throws(()=>parse(recipe({ingredients:[{...original.ingredients[0],section}]})),/Ingredient 1 section must be a string/);
    assert.throws(()=>parse(recipe({steps:[{...original.steps[0],section}]})),/Step 1 section must be a string/);
  }
  const result=parse(recipe({ingredients:[{...original.ingredients[0],section:"  \n "}],steps:[{...original.steps[0],section:" "}]}));
  assert.equal(Object.hasOwn(result.ingredients[0],"section"),false);
  assert.equal(Object.hasOwn(result.steps[0],"section"),false);
});

test("ingredient tags are normalized for every supported import version and preserve step IDs",()=>{
  const {parse}=importer();
  const ingredient={name:"Sirloin steak",quantity:"250 g",tags:[" Steak ","steak","  Beef   steak  ","beef steak"," ","beef"]};
  for(const schema_version of [undefined,1,2,3,4]) {
    const timing=schema_version===4?{duration_seconds:30}:{heat:"high",duration:1};
    const step={action:"Sear the steak",ingredient_ids:["sirloin-steak"],...timing};
    const data=recipe({schema_version,meat_type:"Beef",ingredients:[ingredient],steps:[step]});
    const result=parse(data);
    assert.deepEqual(Array.from(result.ingredients[0].tags),["Steak","Beef steak","beef"]);
    assert.equal(result.ingredients[0].id,"sirloin-steak");
    assert.deepEqual(Array.from(result.steps[0].ingredient_ids),["sirloin-steak"]);
  }
  const data=recipe({ingredients:[ingredient],steps:[{action:"Sear the steak",ingredient_ids:["steak"],heat:"high",duration:1}]});
  assert.throws(()=>parse(data),/ingredient_ids must be an array of IDs from ingredients/);
});

test("optional ingredient tags validate their array shape and omit empty lists",()=>{
  const {parse}=importer();
  const data=tags=>recipe({ingredients:[{...recipe().ingredients[0],tags}]});
  for(const tags of [null,"steak",{},true,[null],["steak",7],[["steak"]]]) {
    assert.throws(()=>parse(data(tags)),/Ingredient 1 tags must be an array of strings/);
  }
  for(const tags of [undefined,[],[" ","\t\n"]]) {
    assert.equal(Object.hasOwn(parse(data(tags)).ingredients[0],"tags"),false);
  }
});

test("advance-prep imports use strict booleans and do not silently discard timing notes",()=>{
  const {parse}=importer();
  assert.equal(parse(recipe()).advance_prep,false);
  assert.equal(parse(recipe({advance_prep:true})).advance_prep,true);
  assert.equal(Object.hasOwn(parse(recipe({advance_prep:false,advance_prep_note:"  "})),"advance_prep_note"),false);
  for(const advance_prep of ["true",1,null,{}]) {
    assert.throws(()=>parse(recipe({advance_prep})),/advance_prep must be a boolean/);
  }
  for(const advance_prep_note of [null,7,{},[]]) {
    assert.throws(()=>parse(recipe({advance_prep:true,advance_prep_note})),/advance_prep_note must be a string/);
  }
  for(const advance_prep of [false,undefined]) {
    assert.throws(()=>parse(recipe({advance_prep,advance_prep_note:"Chill 4 hours."})),/Set advance_prep to true/);
  }
  assert.equal(parse(recipe({steps:[{...recipe().steps[0],section:"Day before"}]})).advance_prep,false);
});

test("the schema 4 prompt describes sections, ingredient tags, Celsius and natural timing",()=>{
  const {api,parse}=importer();
  const prompt=api.getPrompt();
  assert.match(prompt,/- advance_prep: a boolean/);
  assert.match(prompt,/- advance_prep_note: optional string/);
  assert.match(prompt,/A section title alone does not imply advance prep/);
  assert.match(prompt,/separate amounts in different sections, retain those rows with unique explicit IDs/);
  assert.match(prompt,/optional tags as an array of alternate names/);
  assert.match(prompt,/wording from the source or a common alias.*\["steak", "beef"\].*"Sirloin steak"/);
  assert.match(prompt,/stages may restart when the section changes/i);
  assert.match(prompt,/checklist of only ingredients with nonblank prep notes/);
  assert.match(prompt,/Do not invent a waiting time/);
  assert.match(prompt,/Use 30 for a 30-second whisk and 300 for a 5-minute simmer/);
  assert.match(prompt,/Include any heat level, oven temperature, or appliance power from the recipe in action/);
  assert.match(prompt,/total elapsed minutes as a positive integer.*Use 90 for 1 hour 30 minutes/);
  assert.match(prompt,/Write all temperatures in °C in step instructions, ingredient prep and advance prep notes/);
  assert.match(prompt,/Use source Celsius values when supplied.*200°C conventional or 180°C fan.*350°F becomes 177°C/);
  assert.match(prompt,/Keep concrete times and ranges in natural text even when the step has a timer/);
  const sample=JSON.parse(/Example:\s*\n\x60{3}json\n([\s\S]*?)\n\x60{3}/.exec(prompt)[1]);
  assert.equal(sample.schema_version,4);
  assert.equal(sample.advance_prep,false);
  assert.ok(sample.ingredients.every(item=>item.section));
  assert.deepEqual(sample.ingredients.find(item=>item.name==="Chickpeas").tags,["garbanzo beans"]);
  assert.ok(sample.steps.some(step=>step.action.includes("garbanzo beans")&&step.ingredient_ids.includes("chickpeas")));
  assert.ok(sample.steps.every(item=>item.section));
  assert.ok(sample.steps.every(item=>!Object.hasOwn(item,"duration")&&!Object.hasOwn(item,"heat")));
  assert.match(sample.steps.find(item=>item.duration_seconds===30).action,/medium heat for 30 seconds/);
  assert.ok(sample.steps.some(step=>step.action.includes("200°C conventional or 180°C fan")));
  assert.ok(sample.steps.some(step=>step.action.includes("15–18 minutes")&&step.duration_seconds===0));
  assert.doesNotThrow(()=>parse(sample));
});
