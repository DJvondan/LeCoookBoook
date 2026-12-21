const assert = require("node:assert/strict");
const {readFileSync} = require("node:fs");
const {join} = require("node:path");
const {test} = require("node:test");
const {runInNewContext} = require("node:vm");

const source=["inventory.js","cookbookSettings.js","forms.js"].map(file=>readFileSync(join(__dirname,"..",file),"utf8")).join("\n");
const plain=value=>JSON.parse(JSON.stringify(value));

function node(value="",selectors={}) {
  const listeners=new Map();
  const attributes=new Map();
  return {
    value:String(value??""),dataset:{},isConnected:true,disabled:false,checked:false,validationMessage:"",innerHTML:"",textContent:"",hidden:false,inert:false,
    querySelector:selector=>selectors[selector],
    setAttribute(name,value) { attributes.set(name,String(value)); },
    getAttribute:name=>attributes.get(name)??null,
    removeAttribute(name) { attributes.delete(name); },
    focus() { this.focused=true; },
    scrollIntoView() { this.scrolledIntoView=true; },
    addEventListener(type,listener) {
      if(!listeners.has(type)) listeners.set(type,[]);
      listeners.get(type).push(listener);
    },
    async fire(type,event={}) {
      for(const listener of listeners.get(type)||[]) await listener({target:this,preventDefault(){},...event});
    },
    setCustomValidity(message) { this.validationMessage=message; },
    matches:()=>false
  };
}
function rowControl(row,selector,rowSelector) {
  const control=node();
  control.closest=query=>query===selector?control:query.split(",").includes(rowSelector)?row:null;
  return control;
}
function ingredientRow(ingredient) {
  const disclosure=node();
  disclosure.open=false;
  const fields={
    ".ingredient-name":node(ingredient.name),".ingredient-quantity":node(ingredient.quantity),
    ".ingredient-prep":node(ingredient.prep),
    ".ingredient-tags":node(ingredient.tags?.join(", ")),
    ".ingredient-section":node(typeof ingredient.section==="string"?ingredient.section.trim().replace(/\s+/g," "):""),
    ".ingredient-disclosure":disclosure,
    ".ingredient-disclosure-summary":node(),
    ".ingredient-summary-name":node(),
    ".ingredient-summary-meta":node()
  };
  fields[".ingredient-summary-name"].textContent=ingredient.name||"New ingredient";
  const row=node("",fields);
  row.dataset.id=ingredient.id||"";
  row.matches=selector=>selector===".ingredient-manager";
  row.closest=selector=>row.matches(selector)?row:null;
  row.getBoundingClientRect=()=>({top:0,height:100});
  const classes=new Set();
  row.classList={
    add:(...names)=>names.forEach(name=>classes.add(name)),
    remove:(...names)=>names.forEach(name=>classes.delete(name)),
    contains:name=>classes.has(name)
  };
  fields["[data-ingredient-drag]"]=rowControl(row,"[data-ingredient-drag]",".ingredient-manager");
  fields["[data-remove-row]"]=rowControl(row,"[data-remove-row]",".ingredient-manager");
  for(const field of [".ingredient-name",".ingredient-quantity",".ingredient-section"]) {
    fields[field].matches=selector=>selector.split(",").includes(field);
    fields[field].closest=selector=>selector===".ingredient-disclosure"?disclosure:row.closest(selector);
  }
  return {row,fields};
}
function stepRow(step) {
  const inferredSeconds=Math.round(Number(step.duration||0)*60);
  const duration=step.duration_seconds??inferredSeconds;
  const fields={
    ".step-action":node(step.action),
    ".step-duration-minutes":node(Math.floor(duration/60)),
    ".step-duration-seconds":node(duration%60),
    ".step-ingredients":node(),
    ".step-prepares":node(step.produces?.name),
    ".step-disclosure-summary":node(),
    ".step-summary-action":node(),
    ".step-section":node(typeof step.section==="string"?step.section.trim().replace(/\s+/g," "):"")
  };
  fields[".step-ingredients"].dataset.ids=(step.ingredient_ids||[]).join(",");
  fields[".step-ingredients"].dataset.preparedIds=JSON.stringify(step.prepared_ids||[]);
  const row=node("",fields);
  row.open=false;
  row.dataset.stage=step.stage||"";
  row.matches=selector=>selector===".step-row";
  for(const field of [".step-action",".step-section",".step-prepares"]) {
    fields[field].matches=selector=>selector.split(",").includes(field);
    fields[field].closest=selector=>row.matches(selector)?row:null;
  }
  fields["[data-remove-row]"]=rowControl(row,"[data-remove-row]",".step-row");
  return {row,fields};
}
function rowList(entries) {
  const manager=node();
  const rowIndex=row=>entries.findIndex(item=>item.row===row);
  manager.insertBefore=(row,reference)=>{
    if(row===reference) return;
    const [entry]=entries.splice(rowIndex(row),1);
    entries.splice(reference?rowIndex(reference):entries.length,0,entry);
  };
  manager.querySelectorAll=()=>entries.map(({row})=>row);
  for(const {row} of entries) {
    Object.defineProperties(row,{
      previousElementSibling:{get:()=>entries[rowIndex(row)-1]?.row??null},
      nextElementSibling:{get:()=>entries[rowIndex(row)+1]?.row??null}
    });
    row.before=other=>manager.insertBefore(other,row);
    row.after=other=>manager.insertBefore(other,row.nextElementSibling);
    row.remove=()=>{entries.splice(rowIndex(row),1);};
  }
  return manager;
}
function recipe(fields={}) {
  return {
    id:"curry",title:"Curry",origin:"India",category:"Dinner",cook_time:30,servings:4,
    rating:3,meat_type:"Vegan",pot_count:1,imageEmoji:"",image_paths:["cover.webp"],
    ingredients:[{id:"rice",name:"Rice",quantity:"150 g",prep:"Rinse"}],
    steps:[{stage:"cook",action:"Simmer",ingredient_ids:["rice"],heat:"low",duration:15}],
    ...fields
  };
}
function editor(recipe,config={},options={}) {
  const storage=new Map();
  const fields=Object.fromEntries([
    ["title",recipe.title],["category",recipe.category||"Uncategorized"],["origin",recipe.origin],
    ["cook-time",recipe.cook_time],["servings",recipe.servings],
    ["meat-type",recipe.meat_type],["pot-count",recipe.pot_count],["emoji",recipe.imageEmoji],
    ["advance-prep",""],["advance-prep-note",recipe.advance_prep_note],["recipe-section-titles",""],
    ["spicy",""],["human",""]
  ].map(([key,value])=>[key,node(value)]));
  fields["advance-prep"].checked=recipe.advance_prep===true;
  fields["advance-prep-note"].disabled=!fields["advance-prep"].checked;
  fields.spicy.checked=recipe.spicy===true;
  fields.human.checked=recipe.human===true;
  const ingredients=recipe.ingredients.map(ingredientRow);
  const steps=recipe.steps.map(stepRow);
  const ingredientManager=rowList(ingredients),stepBuilder=rowList(steps);
  const ingredientEditor=node(),stepsEditor=node(),reorderStatus=node();
  ingredientEditor.open=true;
  stepsEditor.open=true;
  const saveButton=node();
  const emojiPreview=node();
  emojiPreview.textContent=recipe.imageEmoji||"🍽️";
  const emojiTrigger=node("",{"[data-emoji-preview]":emojiPreview});
  saveButton.innerHTML="Save Recipe";
  const cancelButton=node(),status=node();
  status.hidden=true;
  const page=node("",{"[data-save-recipe]":saveButton,"[data-back]":cancelButton,"#recipe-save-status":status});
  const selectors=Object.fromEntries(Object.entries(fields).map(([key,value])=>[`#${key}`,value]));
  Object.assign(selectors,{
    "#ingredient-editor":ingredientEditor,"#ingredient-manager":ingredientManager,"#step-builder":stepBuilder,
    "#steps-editor":stepsEditor,"#ingredient-reorder-status":reorderStatus,
    "#choose-emoji":emojiTrigger,
    "[data-add-ingredient]":node(),"[data-add-step]":node()
  });
  const form=node("",selectors);
  form.closest=()=>page;
  form.reportValidity=()=>!fields["pot-count"].validationMessage&&!steps.some(({fields})=>
    fields[".step-duration-seconds"].validationMessage||fields[".step-action"].validationMessage
  );
  const modalRoot=node();
  let modal,modalOptions,modalMarkup="";
  Object.defineProperty(modalRoot,"innerHTML",{
    get:()=>modalMarkup,
    set(html) {
      modalMarkup=html;
      modalOptions=node();
      modal=node("",{".ingredient-options":modalOptions,"[data-close-selector]":node()});
      modal.querySelectorAll=()=>[];
      modal.remove=()=>{modal.isConnected=false;};
    }
  });
  const emojiEvents=[],pickerCalls=[],draftChanges=[];
  fields.emoji.dispatchEvent=event=>{
    emojiEvents.push({type:event.type,bubbles:event.bubbles});
    if(event.bubbles) form.fire(event.type,{target:fields.emoji});
    return true;
  };
  const photos={
    snapshot:()=>[...recipe.image_paths],isBusy:()=>false,hasPendingURL:()=>false,
    ...options.photos
  };
  const confirmationMessages=[];
  function confirm(message) {
    confirmationMessages.push(message);
    return options.confirm?.(message)??true;
  }
  const {Forms,CookbookSettings}=runInNewContext(source+"\n({Forms,CookbookSettings});",{
    localStorage:{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,value)},
    document:{getElementById:id=>id==="modal-root"?modalRoot:id==="ingredient-modal"?modal:form},
    Event,confirm,EmojiPicker:{open:options=>pickerCalls.push(options)},
    RecipePhotos:{render:()=>"",bind:()=>photos}
  });
  CookbookSettings.set({...CookbookSettings.get(),...config});
  const saved=[];
  const isDirty=Forms.bindEditor(options.creating?null:recipe,{
    canMarkHuman:options.canMarkHuman,
    savedRecipe:options.savedRecipe,
    onCancel:options.onCancel,
    onDraftStateChange:dirty=>draftChanges.push(dirty),
    onSave:async (result,isCurrent,editingId)=>{saved.push(plain(result));return options.onSave ? options.onSave(result,isCurrent,editingId) : true;}
  });
  return {
    api:Forms,settings:CookbookSettings,fields,ingredients,steps,form,saved,isDirty,saveButton,cancelButton,status,emojiTrigger,emojiPreview,emojiEvents,pickerCalls,draftChanges,confirmationMessages,ingredientEditor,ingredientManager,stepsEditor,stepBuilder,reorderStatus,
    get modalMarkup(){return modalMarkup;},
    get modalOptionsMarkup(){return modalOptions.innerHTML;},
    moveIngredient:(index,key)=>ingredientManager.fire("keydown",{target:ingredients[index].fields["[data-ingredient-drag]"],key}),
    removeRow:(item)=>form.fire("click",{target:item.fields["[data-remove-row]"]}),
    openStepPicker:index=>stepBuilder.fire("click",{target:{closest:()=>steps[index].fields[".step-ingredients"]}}),
    async chooseIngredient(id,{prepared=false}={}) {
      const option=node();
      option.dataset.id=id;
      if(prepared) option.dataset.prepared="";
      option.closest=selector=>selector===".ingredient-option"?option:null;
      option.classList={toggle(){}};
      await modalOptions.fire("click",{target:option});
      return option;
    }
  };
}

test("editing a category retains unknown recipe and row metadata after deletions",async()=>{
  const original=recipe({
    schema_version:5,author:"cook@example.com",source_url:"https://example.com/curry",
    sections:[{id:"sauce",title:"Sauce"}],future_metadata:{revision:7},
    ingredients:[
      {id:"rice",name:"Rice",quantity:"150 g",prep:"Rinse",section:"side",future:{kind:"first"}},
      {id:"lentils",name:"Lentils",quantity:"200 g",prep:"Rinse",section:"sauce",future:{kind:"second"}}
    ],
    steps:[
      {stage:"prep",action:"Rinse",ingredient_ids:["rice"],heat:"none",duration:0,section:"side"},
      {stage:"cook",action:"Simmer lentils",ingredient_ids:["lentils"],heat:"low",duration:20,section:"sauce",uses:{lentils:"200 g"}}
    ]
  });
  const before=plain(original);
  const {fields,ingredients,steps,form,saved,isDirty}=editor(original);
  fields.category.value="Starter";
  ingredients.shift();
  steps.shift();
  ingredients[0].fields[".ingredient-quantity"].value="250 g";
  ingredients[0].fields[".ingredient-prep"].value="";
  assert.equal(isDirty(),true);
  await form.fire("submit");
  assert.equal(saved.length,1);
  const result=saved[0];
  assert.equal(result.category,"Starter");
  assert.equal(result.schema_version,5);
  assert.equal(result.author,original.author);
  assert.equal(result.source_url,original.source_url);
  assert.deepEqual(result.sections,original.sections);
  assert.deepEqual(result.future_metadata,original.future_metadata);
  assert.equal(result.ingredients[0].id,"lentils");
  assert.equal(result.ingredients[0].quantity,"250 g");
  assert.equal(result.ingredients[0].section,"sauce");
  assert.deepEqual(result.ingredients[0].future,{kind:"second"});
  assert.equal(Object.hasOwn(result.ingredients[0],"prep"),false);
  assert.deepEqual(result.steps[0].uses,{lentils:"200 g"});
  assert.equal(result.steps[0].section,"sauce");
  assert.deepEqual(result.image_paths,["cover.webp"]);
  assert.deepEqual(original,before);
  assert.equal(isDirty(),false);
});

test("moving duplicate ingredient rows keeps their values, metadata, and step links",async()=>{
  const original=recipe({
    ingredients:[
      {id:"oil-sauce",name:"Oil",quantity:"1 tbsp",section:"Sauce",source_note:"for sauce"},
      {id:"oil-topping",name:"Oil",quantity:"2 tbsp",section:"Topping",source_note:"for topping"}
    ],
    steps:[
      {action:"Whisk into the sauce.",ingredient_ids:["oil-sauce"],heat:"none",duration:0},
      {action:"Drizzle over the topping.",ingredient_ids:["oil-topping"],heat:"none",duration:0}
    ]
  });
  const session=editor(original);
  const [sauce,topping]=session.ingredients;
  const html=session.api.renderEditor(original);
  assert.doesNotMatch(html,/data-move-ingredient/);
  assert.match(html,/<button[^>]*data-ingredient-drag draggable="true"[^>]*aria-label="Reorder Oil"/);
  await session.moveIngredient(0,"ArrowUp");
  assert.equal(session.ingredients[0].row,sauce.row);
  topping.fields[".ingredient-quantity"].value="3 tbsp";
  topping.fields[".ingredient-disclosure"].open=true;
  await session.moveIngredient(1,"ArrowUp");
  assert.equal(session.ingredients[0].row,topping.row);
  assert.equal(session.ingredients[1].row,sauce.row);
  assert.equal(topping.fields[".ingredient-disclosure"].open,true);
  assert.equal(topping.fields["[data-ingredient-drag]"].focused,true);
  assert.equal(session.reorderStatus.textContent,"Oil moved to position 1 of 2.");
  await session.moveIngredient(0,"ArrowDown");
  assert.equal(session.ingredients[0].row,sauce.row);

  const dataTransfer={setData(type,value){this[type]=value;}};
  await session.ingredientManager.fire("dragstart",{target:sauce.fields["[data-ingredient-drag]"],dataTransfer});
  assert.equal(dataTransfer.effectAllowed,"move");
  await session.ingredientManager.fire("dragover",{target:topping.row,clientY:75,dataTransfer});
  assert.equal(sauce.row.classList.contains("is-dragging"),true);
  assert.equal(topping.row.classList.contains("is-drop-after"),true);
  await session.ingredientManager.fire("drop",{target:topping.row,dataTransfer});
  assert.equal(sauce.row.classList.contains("is-dragging"),false);
  assert.equal(topping.row.classList.contains("is-drop-after"),false);
  assert.equal(session.isDirty(),true);
  await session.form.fire("submit");
  assert.deepEqual(session.saved[0].ingredients,[{...original.ingredients[1],quantity:"3 tbsp"},original.ingredients[0]]);
  assert.deepEqual(session.saved[0].steps,original.steps);
});

test("invalid inputs reopen both their row and its editor section",async()=>{
  const original=recipe();
  const session=editor(original);
  const html=session.api.renderEditor(original);
  assert.match(html,/<details[^>]*id="ingredient-editor" open>\s*<summary/);
  assert.match(html,/<details[^>]*id="steps-editor" open>\s*<summary/);
  assert.match(html,/<details class="ingredient-disclosure">/);
  assert.match(html,/<details class="step-row" data-stage="cook">/);
  const blank=session.api.renderEditor();
  assert.match(blank,/<details class="ingredient-disclosure" open>/);
  assert.match(blank,/<details class="step-row" data-stage="" open>/);
  session.ingredientEditor.open=false;
  session.stepsEditor.open=false;
  await session.ingredientManager.fire("invalid",{target:session.ingredients[0].fields[".ingredient-name"]});
  await session.stepBuilder.fire("invalid",{target:session.steps[0].fields[".step-action"]});
  assert.equal(session.ingredientEditor.open,true);
  assert.equal(session.ingredients[0].fields[".ingredient-disclosure"].open,true);
  assert.equal(session.stepsEditor.open,true);
  assert.equal(session.steps[0].row.open,true);
  assert.equal(session.isDirty(),false);
});

test("disclosure summaries update with the edited values and highlight temperatures and times",async()=>{
  const session=editor(recipe());
  const ingredient=session.ingredients[0].fields;
  ingredient[".ingredient-name"].value="Rice <fresh>";
  ingredient[".ingredient-quantity"].value="200 g";
  ingredient[".ingredient-section"].value=" Sauce ";
  await session.form.fire("input",{target:ingredient[".ingredient-name"]});
  assert.equal(ingredient[".ingredient-summary-name"].textContent,"Rice <fresh>");
  assert.equal(ingredient[".ingredient-summary-meta"].textContent,"200 g · Sauce");
  assert.equal(ingredient["[data-ingredient-drag]"].getAttribute("aria-label"),"Reorder Rice <fresh>");
  const step=session.steps[0].fields;
  step[".step-action"].value="Bake at 350°F for 5–7 min.\nCheck <carefully>.";
  await session.form.fire("input",{target:step[".step-action"]});
  assert.match(step[".step-summary-action"].innerHTML,/Bake at <span class="temperature-mention">177°C<\/span> for <span class="time-mention">5–7 min<\/span>\. Check &lt;carefully&gt;\./);
  assert.equal(step[".step-action"].value,"Bake at 350°F for 5–7 min.\nCheck <carefully>.");
});

test("editors show legacy temperatures in Celsius and normalize submitted directions",async()=>{
  const original=recipe({
    advance_prep:true,advance_prep_note:"Keep below 40°F overnight.",
    ingredients:[{id:"rice",name:"Rice",quantity:"150 g",prep:"Warm the water to 100°F."}],
    steps:[{stage:"cook",action:"Bake at 350°F (180 °C).",ingredient_ids:["rice"],duration_seconds:300}]
  });
  const before=plain(original);
  const session=editor(original);
  const html=session.api.renderEditor(original);
  assert.match(html,/id="advance-prep-note"[^>]+value="Keep below 4°C overnight\."/);
  assert.match(html,/<textarea class="input ingredient-prep"[^>]*>Warm the water to 38°C\.<\/textarea>/);
  assert.match(html,/<textarea class="step-action"[^>]*>Bake at 180 °C\.<\/textarea>/);
  assert.equal(session.isDirty(),false);
  session.fields["advance-prep-note"].value="Chill to 36°F.";
  session.ingredients[0].fields[".ingredient-prep"].value="Warm the water to 105°F.";
  session.steps[0].fields[".step-action"].value="Bake at 400°F for 5 minutes.";
  await session.form.fire("submit");
  assert.equal(session.saved[0].advance_prep_note,"Chill to 2°C.");
  assert.equal(session.saved[0].ingredients[0].prep,"Warm the water to 41°C.");
  assert.equal(session.saved[0].steps[0].action,"Bake at 204°C for 5 minutes.");
  assert.deepEqual(original,before);
});

test("editing ingredient tags cleans and saves terms, and clearing removes the field",async()=>{
  const original=recipe({ingredients:[
    {id:"rice",name:"Rice",quantity:"150 g",tags:["Rice blend","A & <B>"],source_note:"For serving"}
  ]});
  const {api,ingredients,form,saved,isDirty}=editor(original);
  const html=api.renderEditor(original);
  assert.match(html,/<label class="field tags-field">.*class="input ingredient-tags" value="Rice blend, A &amp; &lt;B&gt;"/);
  const input=ingredients[0].fields[".ingredient-tags"];
  input.value=" Blend , blend,  DEGGI   MIRCH, ,\ndeggi mirch, Basmati ";
  await form.fire("input",{target:input});
  assert.equal(isDirty(),true);
  await form.fire("submit");
  assert.deepEqual(saved[0].ingredients,[{...original.ingredients[0],tags:["Blend","DEGGI MIRCH","Basmati"]}]);
  input.value=" , ";
  await form.fire("input",{target:input});
  await form.fire("submit");
  assert.equal(Object.hasOwn(saved[1].ingredients[0],"tags"),false);
  assert.equal(saved[1].ingredients[0].source_note,"For serving");
});

test("ingredient terms round trip through comma-separated fields and permanent settings",()=>{
  const {api}=editor(recipe());
  const entries=[" Red  Chilli, CHILLI ",null,"chilli\nBeef","  ",3,"RED CHILLI"];
  const cleaned=Array.from(api.ingredientTerms(entries));
  assert.deepEqual(cleaned,["Red Chilli","CHILLI","Beef"]);
  assert.deepEqual(Array.from(api.ingredientTerms(cleaned.join(", "))),cleaned);
  assert.deepEqual(Array.from(api.permanentIngredients()),["Salt","Pepper"]);
  assert.deepEqual(Array.from(api.permanentIngredients({permanentIngredients:[]})),[]);
  assert.deepEqual(Array.from(api.permanentIngredients({permanentIngredients:entries})),cleaned);
});

test("tag highlights preserve longest names and permanent highlights add no links",()=>{
  const {api}=editor(recipe());
  const fresh={name:"Fresh Red Chilli",tags:["Chilli"]};
  const dried={name:"Dried Red Chilli",tags:["chilli"]};
  const powder={name:"Deggi mirch",tags:["Chilli powder"]};
  const sauce={name:"Sauce",tags:["Glaze (hot) & mild"]};
  const ingredients=[fresh,dried,powder,sauce];
  const action="Stir in CHILLI POWDER, chilli, glaze (hot) & mild, salt, and pepper. Keep peppercorns <whole>.";
  const html=api.highlightIngredients(action,ingredients);
  assert.deepEqual([...html.matchAll(/class="cook-ingredient-mention">([^<]+)<\/span>/g)].map(match=>match[1]),[
    "CHILLI POWDER","chilli","glaze (hot) &amp; mild","salt","pepper"
  ]);
  assert.match(html,/Keep peppercorns &lt;whole&gt;\.$/);
  assert.deepEqual(Array.from(api.mentionedIngredients(action,ingredients,new Set([dried]))),[dried,powder,sauce]);
  assert.match(api.highlightIngredients("Add chilli.",[{name:fresh.name,ingredient:fresh}],[]),/>chilli<\/span>/);
  assert.equal(api.highlightIngredients("Add salt.",[],[]),"Add salt.");
});

test("ingredient and step removal both wait for confirmation",async()=>{
  let allowRemoval=false;
  const session=editor(recipe(),{},{confirm:()=>allowRemoval});
  const [ingredient]=session.ingredients;
  const [step]=session.steps;
  await session.removeRow(ingredient);
  await session.removeRow(step);
  assert.match(session.confirmationMessages[0],/ingredient/i);
  assert.match(session.confirmationMessages[1],/step/i);
  assert.deepEqual(session.ingredients,[ingredient]);
  assert.deepEqual(session.steps,[step]);
  assert.equal(session.isDirty(),false);
  allowRemoval=true;
  await session.removeRow(ingredient);
  await session.removeRow(step);
  assert.equal(session.confirmationMessages.length,4);
  assert.equal(session.isDirty(),true);
  await session.form.fire("submit");
  assert.deepEqual(session.saved[0].ingredients,[]);
  assert.deepEqual(session.saved[0].steps,[]);
});

test("legacy category values remain selectable and survive an ordinary edit",async()=>{
  const original=recipe({category:"Family favourites"});
  const {api,fields,form,saved}=editor(original);
  const html=api.renderEditor(original);
  assert.match(html,/<label for="category">Category<\/label>/);
  assert.match(html,/<option value="Family favourites" selected>Family favourites<\/option>/);
  fields.title.value="Family curry";
  await form.fire("submit");
  assert.equal(saved[0].category,"Family favourites");
  assert.equal(saved[0].schema_version,3);
});

test("the Cuisine field displays and updates a saved recipe's cuisine",async()=>{
  const original=recipe({origin:"India"});
  const {api,fields,form,saved}=editor(original);
  assert.match(api.renderEditor(original,["India","France"]),/<label for="origin">Cuisine<\/label><input id="origin"[^>]+value="India"/);
  fields.origin.value="France";
  await form.fire("submit");
  assert.equal(saved[0].origin,"France");
});

test("section grouping keeps adjacent runs and original row indices without reordering or mutating",()=>{
  const {api}=editor(recipe());
  const items=[
    {name:"Rice"},
    {name:"Tomato",section:"  Sauce \n ingredients  "},
    {name:"Garlic",section:"Sauce ingredients"},
    {name:"Salt",section:" "},
    {name:"Oil",section:"Sauce ingredients"}
  ];
  const before=plain(items);
  const groups=api.sectionGroups(items);
  assert.deepEqual(plain(groups).map(({title,items})=>({title,indices:items.map(({index})=>index)})),[
    {title:"",indices:[0]},
    {title:"Sauce ingredients",indices:[1,2]},
    {title:"",indices:[3]},
    {title:"Sauce ingredients",indices:[4]}
  ]);
  assert.equal(groups[1].items[0].item,items[1]);
  assert.deepEqual(items,before);
  assert.equal(api.sectionName(" \t Day  before\n cooking "),"Day before cooking");
  for(const value of [null,undefined,123,{title:"Sauce"},["Sauce"]]) assert.equal(api.sectionName(value),"");
  assert.deepEqual(plain(api.sectionGroups(null)),[]);
});

test("ingredient and step section titles roundtrip with advance-prep metadata and preserve recipe details",async()=>{
  const original=recipe({
    schema_version:3,author:"cook@example.com",rating:5,future:{revision:1},
    ingredients:[{id:"rice",name:"Rice",quantity:"150 g",prep:"Rinse",source_note:"Keep"}],
    steps:[{id:"simmer",stage:"cook",action:"Simmer",ingredient_ids:["rice"],heat:"low",duration:15,uses:{rice:"150 g"}}]
  });
  const before=plain(original);
  const {api,ingredients,steps,fields,form,saved,isDirty,draftChanges}=editor(original);
  ingredients[0].fields[".ingredient-section"].value="  Sauce   & toppings ";
  steps[0].fields[".step-section"].value="  Day   before ";
  fields["advance-prep"].checked=true;
  await fields["advance-prep"].fire("change");
  await form.fire("change",{target:fields["advance-prep"]});
  fields["advance-prep-note"].value="  Marinate overnight  ";
  await form.fire("input",{target:fields["advance-prep-note"]});
  assert.equal(fields["advance-prep-note"].disabled,false);
  assert.equal(isDirty(),true);
  assert.equal(draftChanges.at(-1),true);
  await form.fire("submit");
  const result=saved[0];
  assert.equal(result.ingredients[0].section,"Sauce & toppings");
  assert.equal(result.steps[0].section,"Day before");
  assert.equal(result.advance_prep,true);
  assert.equal(result.advance_prep_note,"Marinate overnight");
  assert.equal(result.ingredients[0].id,"rice");
  assert.equal(result.ingredients[0].source_note,"Keep");
  assert.equal(result.steps[0].id,"simmer");
  assert.deepEqual(result.steps[0].ingredient_ids,["rice"]);
  assert.deepEqual(result.steps[0].uses,{rice:"150 g"});
  assert.deepEqual(result.future,original.future);
  assert.equal(result.author,original.author);
  assert.equal(result.rating,5);
  assert.deepEqual(result.image_paths,["cover.webp"]);
  assert.equal(isDirty(),false);
  assert.deepEqual(original,before);
  const html=api.renderEditor(result);
  assert.match(html,/class="input ingredient-section" value="Sauce &amp; toppings" list="recipe-section-titles"/);
  assert.match(html,/class="input step-section" value="Day before" list="recipe-section-titles"/);
  assert.match(html,/id="advance-prep" type="checkbox" checked/);
  assert.match(html,/id="advance-prep-note"[^>]*value="Marinate overnight"/);
  const reopened=editor(result);
  await reopened.form.fire("submit");
  assert.deepEqual(reopened.saved[0],result);
});

test("clearing section titles and disabling advance prep removes saved labels and timing notes",async()=>{
  const {ingredients,steps,fields,form,saved,isDirty}=editor(recipe({
    advance_prep:true,advance_prep_note:"Rest for 8 hours",
    ingredients:[{name:"Rice",quantity:"150 g",section:"Side"}],
    steps:[{action:"Simmer",ingredient_ids:[],heat:"low",duration:15,section:"Cooking"}]
  }));
  ingredients[0].fields[".ingredient-section"].value="  ";
  steps[0].fields[".step-section"].value="";
  fields["advance-prep"].checked=false;
  await fields["advance-prep"].fire("change");
  await form.fire("change",{target:fields["advance-prep"]});
  assert.equal(fields["advance-prep-note"].disabled,true);
  assert.equal(fields["advance-prep-note"].value,"Rest for 8 hours");
  assert.equal(isDirty(),true);
  await form.fire("submit");
  assert.equal(Object.hasOwn(saved[0].ingredients[0],"section"),false);
  assert.equal(Object.hasOwn(saved[0].steps[0],"section"),false);
  assert.equal(saved[0].advance_prep,false);
  assert.equal(Object.hasOwn(saved[0],"advance_prep_note"),false);
  assert.equal(isDirty(),false);
  fields["advance-prep"].checked=true;
  await fields["advance-prep"].fire("change");
  fields["advance-prep-note"].value="  ";
  await form.fire("submit");
  assert.equal(saved[1].advance_prep,true);
  assert.equal(Object.hasOwn(saved[1],"advance_prep_note"),false);
});

test("changing only advance-prep timing marks a draft dirty and clearing it saves without an empty note",async()=>{
  const {fields,form,saved,isDirty,draftChanges}=editor(recipe({advance_prep:true,advance_prep_note:"Rest overnight"}));
  assert.equal(isDirty(),false);
  fields["advance-prep-note"].value="Chill for 4 hours";
  await form.fire("input",{target:fields["advance-prep-note"]});
  assert.equal(isDirty(),true);
  assert.equal(draftChanges.at(-1),true);
  await form.fire("submit");
  assert.equal(saved[0].advance_prep_note,"Chill for 4 hours");
  assert.equal(isDirty(),false);
  fields["advance-prep-note"].value="";
  await form.fire("input",{target:fields["advance-prep-note"]});
  assert.equal(isDirty(),true);
  await form.fire("submit");
  assert.equal(saved[1].advance_prep,true);
  assert.equal(Object.hasOwn(saved[1],"advance_prep_note"),false);
});

test("typing section titles refreshes shared suggestions and safely escapes custom names",async()=>{
  const {ingredients,steps,fields,form,isDirty}=editor(recipe());
  ingredients[0].fields[".ingredient-section"].value='Sauce <hot> & "sweet"';
  steps[0].fields[".step-section"].value="Day before";
  await form.fire("input",{target:ingredients[0].fields[".ingredient-section"]});
  assert.equal(isDirty(),true);
  assert.match(fields["recipe-section-titles"].innerHTML,/<option value="Sauce &lt;hot&gt; &amp; &quot;sweet&quot;"><\/option>/);
  assert.match(fields["recipe-section-titles"].innerHTML,/<option value="Day before"><\/option>/);
  steps[0].fields[".step-section"].value=' Sauce <hot> & "sweet" ';
  await form.fire("input",{target:steps[0].fields[".step-section"]});
  assert.equal((fields["recipe-section-titles"].innerHTML.match(/<option /g)||[]).length,1);
  assert.doesNotMatch(fields["recipe-section-titles"].innerHTML,/Day before/);
});

test("untouched future section metadata survives ordinary edits and can be explicitly cleared",async()=>{
  const section={id:"future-section",revision:8};
  const {fields,ingredients,steps,form,saved,isDirty}=editor(recipe({
    schema_version:7,
    ingredients:[{name:"Rice",quantity:"150 g",section}],
    steps:[{action:"Cook",ingredient_ids:[],heat:"low",duration:10,section:17}]
  }));
  fields.title.value="Updated rice";
  await form.fire("submit");
  assert.equal(saved[0].schema_version,7);
  assert.deepEqual(saved[0].ingredients[0].section,section);
  assert.equal(saved[0].steps[0].section,17);
  assert.equal(isDirty(),false);
  await form.fire("input",{target:ingredients[0].fields[".ingredient-section"]});
  await form.fire("input",{target:steps[0].fields[".step-section"]});
  assert.equal(isDirty(),true);
  await form.fire("submit");
  assert.equal(Object.hasOwn(saved[1].ingredients[0],"section"),false);
  assert.equal(Object.hasOwn(saved[1].steps[0],"section"),false);
});

test("step selection distinguishes duplicate manual ingredients by section and keeps stable IDs through renames",async()=>{
  const session=editor(recipe({ingredients:[],steps:[{action:"Mix",ingredient_ids:[],heat:"none",duration:0}]}));
  session.ingredients.push(
    ingredientRow({name:"Oil",quantity:"1 tbsp",section:"Sauce"}),
    ingredientRow({name:"Oil",quantity:"2 tbsp",section:"Topping"})
  );
  await session.openStepPicker(0);
  assert.match(session.modalMarkup,/Choose step ingredients/);
  assert.match(session.modalMarkup,/data-id="oil"[^>]*>Oil — Sauce \(1 tbsp\)/);
  assert.match(session.modalMarkup,/data-id="oil-2"[^>]*>Oil — Topping \(2 tbsp\)/);
  assert.doesNotMatch(session.modalMarkup,/>Chicken</);
  const topping=await session.chooseIngredient("oil-2");
  assert.equal(topping.getAttribute("aria-pressed"),"true");
  assert.equal(session.steps[0].fields[".step-ingredients"].dataset.ids,"oil-2");
  assert.equal(session.steps[0].fields[".step-ingredients"].textContent,"Oil");
  await session.chooseIngredient("oil");
  session.ingredients[1].fields[".ingredient-name"].value="Sesame oil";
  await session.form.fire("input",{target:session.ingredients[1].fields[".ingredient-name"]});
  await session.form.fire("submit");
  assert.deepEqual(session.saved[0].ingredients.map(({id})=>id),["oil","oil-2"]);
  assert.equal(session.saved[0].ingredients[1].name,"Sesame oil");
  assert.deepEqual(session.saved[0].steps[0].ingredient_ids,["oil-2","oil"]);
  const reopened=editor(session.saved[0]);
  assert.match(reopened.api.renderEditor(session.saved[0]),/class="button button-ghost step-ingredients"[^>]*>Sesame oil, Oil<\/button>/);
  await reopened.openStepPicker(0);
  assert.match(reopened.modalMarkup,/data-id="oil-2" aria-pressed="true">Sesame oil — Topping \(2 tbsp\)/);
  await reopened.chooseIngredient("oil");
  await reopened.form.fire("submit");
  assert.deepEqual(reopened.saved[0].steps[0].ingredient_ids,["oil-2"]);
});

test("step picker uses live recipe ingredients with custom IDs and pins selected fallback IDs",async()=>{
  const session=editor(recipe({
    ingredients:[{id:"custom-oil",name:"Oil",quantity:"1 tbsp",section:"Sauce"},{name:"Sugar",quantity:"2 tbsp",section:"Finish"}],
    steps:[{action:"Mix",ingredient_ids:[],heat:"none",duration:0}]
  }));
  session.ingredients[0].fields[".ingredient-section"].value="Live sauce";
  session.ingredients[0].fields[".ingredient-quantity"].value="3 tbsp";
  await session.openStepPicker(0);
  assert.match(session.modalMarkup,/data-id="custom-oil"[^>]*>Oil — Live sauce \(3 tbsp\)/);
  assert.match(session.modalMarkup,/data-id="sugar"[^>]*>Sugar — Finish \(2 tbsp\)/);
  await session.chooseIngredient("custom-oil");
  await session.chooseIngredient("sugar");
  assert.equal(session.ingredients[1].row.dataset.id,"sugar");
  session.ingredients[1].fields[".ingredient-name"].value="Brown sugar";
  await session.form.fire("input",{target:session.ingredients[1].fields[".ingredient-name"]});
  await session.form.fire("submit");
  assert.equal(session.saved[0].ingredients[0].id,"custom-oil");
  assert.equal(session.saved[0].ingredients[1].id,"sugar");
  assert.deepEqual(session.saved[0].steps[0].ingredient_ids,["custom-oil","sugar"]);
  assert.equal(session.steps[0].fields[".step-ingredients"].textContent,"Oil, Brown sugar");
});

test("step editor saves, renames, and removes prepared components independently of ingredients",async()=>{
  const original=recipe({
    ingredients:[{id:"lemon",name:"Lemon",quantity:"1"},{id:"oil",name:"Olive oil",quantity:"2 tbsp"}],
    steps:[
      {action:"Whisk the lemon juice and oil.",ingredient_ids:["lemon","oil"]},
      {action:"Pour the dressing over the rice.",ingredient_ids:[]}
    ]
  });
  const session=editor(original);
  const prepares=session.steps[0].fields[".step-prepares"];
  prepares.value="  Lemon   dressing ";
  await session.form.fire("input",{target:prepares});
  await session.openStepPicker(0);
  assert.doesNotMatch(session.modalMarkup,/Lemon dressing/);
  await session.openStepPicker(1);
  assert.match(session.modalMarkup,/Prepared in earlier steps/);
  assert.match(session.modalMarkup,/data-id="prepared-1" data-prepared aria-pressed="false">Lemon dressing \(step 1\)/);
  const choice=await session.chooseIngredient("prepared-1",{prepared:true});
  assert.equal(choice.getAttribute("aria-pressed"),"true");
  assert.equal(session.steps[1].fields[".step-ingredients"].textContent,"Lemon dressing");
  await session.form.fire("submit");
  assert.deepEqual(session.saved[0].ingredients,original.ingredients);
  assert.deepEqual(session.saved[0].steps[0].produces,{id:"prepared-1",name:"Lemon dressing"});
  assert.deepEqual(session.saved[0].steps[0].ingredient_ids,["lemon","oil"]);
  assert.deepEqual(session.saved[0].steps[1].ingredient_ids,[]);
  assert.deepEqual(session.saved[0].steps[1].prepared_ids,["prepared-1"]);

  const reopened=editor(session.saved[0]);
  const renamed=reopened.steps[0].fields[".step-prepares"];
  renamed.value="Citrus dressing";
  await reopened.form.fire("input",{target:renamed});
  assert.equal(reopened.steps[1].fields[".step-ingredients"].textContent,"Citrus dressing");
  await reopened.form.fire("submit");
  assert.deepEqual(reopened.saved[0].steps[0].produces,{id:"prepared-1",name:"Citrus dressing"});
  assert.deepEqual(reopened.saved[0].steps[1].prepared_ids,["prepared-1"]);

  await reopened.removeRow(reopened.steps[0]);
  assert.match(reopened.confirmationMessages.at(-1),/lose their links to Citrus dressing/);
  await reopened.form.fire("submit");
  assert.equal(reopened.saved[1].steps.length,1);
  assert.equal(Object.hasOwn(reopened.saved[1].steps[0],"prepared_ids"),false);
  assert.equal(reopened.steps[0].fields[".step-ingredients"].textContent,"Choose ingredients");
});

test("new colliding IDs reserve explicit and unique legacy IDs while unnamed slugs receive safe identities",async()=>{
  const session=editor(recipe({
    ingredients:[
      {id:"oil",name:"Olive oil",quantity:"1 tbsp"},
      {name:"Oil 2",quantity:"2 tbsp"},
      {name:"Rice",quantity:"100 g"}
    ],steps:[]
  }));
  session.ingredients.push(ingredientRow({name:"Oil",quantity:"1 tsp"}),ingredientRow({name:"胡椒",quantity:"1 tsp"}));
  await session.form.fire("submit");
  const ingredients=session.saved[0].ingredients;
  assert.equal(ingredients[0].id,"oil");
  assert.equal(Object.hasOwn(ingredients[1],"id"),false);
  assert.equal(Object.hasOwn(ingredients[2],"id"),false);
  assert.equal(ingredients[3].id,"oil-3");
  assert.equal(ingredients[4].id,"ingredient");
  assert.equal(new Set(ingredients.map(item=>item.id??session.api.ingredientId(item.name))).size,ingredients.length);
});

test("renaming a referenced legacy ingredient pins its existing implicit ID",async()=>{
  const session=editor(recipe({ingredients:[{name:"Rice",quantity:"150 g"}]}));
  session.ingredients[0].fields[".ingredient-name"].value="Basmati rice";
  await session.form.fire("input",{target:session.ingredients[0].fields[".ingredient-name"]});
  await session.form.fire("submit");
  assert.equal(session.saved[0].ingredients[0].id,"rice");
  assert.deepEqual(session.saved[0].steps[0].ingredient_ids,["rice"]);
});

test("ingredient-name ING continues to open the catalogue selector",async()=>{
  const session=editor(recipe({ingredients:[{name:"",quantity:""}],steps:[]}));
  const input=session.ingredients[0].fields[".ingredient-name"];
  input.value="ING";
  await session.form.fire("input",{target:input});
  assert.match(session.modalMarkup,/aria-label="Choose ingredients"/);
  assert.match(session.modalOptionsMarkup,/data-id="tomato"/);
  await session.chooseIngredient("tomato");
  assert.equal(input.value,"Tomato");
  await session.form.fire("submit");
  assert.equal(session.saved[0].ingredients[0].name,"Tomato");
});

test("step instructions render in a multiline field and save their line breaks",async()=>{
  const original=recipe({steps:[{action:"Heat the pan.\nKeep it below <200°C>.",ingredient_ids:[],heat:"low",duration:4,section:"Cooking"}]});
  const {api,steps,form,saved}=editor(original);
  const html=api.renderEditor(original);
  assert.doesNotMatch(html,/Type or ING|Action \(ING for ingredients\)/);
  assert.match(html,/<textarea class="step-action" rows="5" required>Heat the pan\.\nKeep it below &lt;200°C&gt;\.<\/textarea>/);
  assert.match(html,/<\/textarea>[\s\S]*class="button button-ghost step-ingredients"[^>]*>Choose ingredients<\/button>[\s\S]*class="input step-duration-minutes"[\s\S]*class="input step-duration-seconds"/);
  assert.doesNotMatch(html,/<span>Heat<\/span>|step-heat/);
  steps[0].fields[".step-action"].value="Heat the pan.\n\nStir for 4 minutes.";
  await form.fire("submit");
  assert.deepEqual(saved[0].steps,[{...original.steps[0],action:"Heat the pan.\n\nStir for 4 minutes."}]);
});

test("step durations read exact seconds and fall back to rounded legacy minutes",()=>{
  const duration=editor(recipe()).api.stepDurationSeconds;
  assert.equal(duration({duration_seconds:0,duration:5}),0);
  assert.equal(duration({duration_seconds:30,duration:10}),30);
  assert.equal(duration({duration_seconds:Number.MAX_SAFE_INTEGER}),Number.MAX_SAFE_INTEGER);
  for(const duration_seconds of [-1,1.5,"30",Number.MAX_SAFE_INTEGER+1,null,undefined]) {
    assert.equal(duration({duration_seconds,duration:"1.19"}),71);
  }
  for(const invalid of [-.01,Infinity,Number.MAX_SAFE_INTEGER,"unknown",undefined]) {
    assert.equal(duration({duration:invalid}),0);
  }
  assert.equal(duration(undefined),0);
});

test("legacy fractional minutes open as minutes and seconds and survive ordinary edits",async()=>{
  const original=recipe({schema_version:3,steps:[{action:"Whisk",ingredient_ids:[],duration:1.75,heat:"none"}]});
  const {api,fields,form,saved}=editor(original);
  const html=api.renderEditor(original);
  assert.match(html,/Timer minutes<\/span><input[^>]*value="1"/);
  assert.match(html,/Timer seconds<\/span><input[^>]*min="0" max="59" step="1" value="45"/);
  fields.title.value="Updated curry";
  await form.fire("submit");
  assert.equal(saved[0].schema_version,3);
  assert.deepEqual(saved[0].steps,original.steps);
});

test("editing a timer migrates every step to seconds and keeps that schema during further edits",async()=>{
  const original=recipe({schema_version:3,steps:[
    {action:"Whisk",ingredient_ids:[],duration:2,heat:"none"},
    {action:"Simmer",ingredient_ids:[],duration:5.25,heat:"low",extra:true}
  ]});
  const {steps,form,saved,isDirty}=editor(original);
  const first=steps[0].fields;
  first[".step-duration-minutes"].value="";
  first[".step-duration-seconds"].value="30";
  assert.equal(isDirty(),true);
  await form.fire("submit");
  assert.equal(saved[0].schema_version,4);
  assert.deepEqual(saved[0].steps,[
    {action:"Whisk",ingredient_ids:[],heat:"none",duration_seconds:30},
    {action:"Simmer",ingredient_ids:[],heat:"low",extra:true,duration_seconds:315}
  ]);
  assert.equal(isDirty(),false);

  first[".step-duration-minutes"].value="2";
  first[".step-duration-seconds"].value="0";
  await form.fire("submit");
  assert.equal(saved[1].schema_version,4);
  assert.equal(saved[1].steps[0].duration_seconds,120);

  first[".step-duration-minutes"].value="";
  first[".step-duration-seconds"].value="";
  await form.fire("submit");
  assert.equal(saved[2].steps[0].duration_seconds,0);
  assert.equal(Object.hasOwn(saved[2].steps[0],"duration"),false);
});

test("a new step uses exact seconds without introducing heat metadata or lowering a newer schema",async()=>{
  const original=recipe({schema_version:5});
  const {api,steps,form,saved}=editor(original);
  const html=api.renderEditor();
  assert.match(html,/Timer minutes<\/span><input[^>]*value="10"/);
  assert.match(html,/Timer seconds<\/span><input[^>]*value="0"/);
  steps.push(stepRow({action:"Whisk",duration_seconds:90}));
  await form.fire("submit");
  assert.equal(saved[0].schema_version,5);
  assert.deepEqual(saved[0].steps[1],{action:"Whisk",ingredient_ids:[],duration_seconds:90});
  assert.equal(saved[0].steps[0].duration_seconds,900);
});

test("a step timer rejects combinations that exceed the largest safe duration",async()=>{
  const {steps,form,saved}=editor(recipe());
  const fields=steps[0].fields;
  fields[".step-duration-minutes"].value=String(Math.floor(Number.MAX_SAFE_INTEGER/60));
  fields[".step-duration-seconds"].value="59";
  await form.fire("submit");
  assert.equal(saved.length,0);
  assert.equal(fields[".step-duration-seconds"].validationMessage,"Enter a shorter timer.");
  fields[".step-duration-seconds"].value=String(Number.MAX_SAFE_INTEGER%60);
  await form.fire("submit");
  assert.equal(saved[0].steps[0].duration_seconds,Number.MAX_SAFE_INTEGER);
});

test("the editor accepts legacy and new whole pot counts without a cookbook limit",async()=>{
  const {api,fields,form,saved}=editor(recipe({pot_count:6}),{maxPotCount:3});
  const input=api.renderEditor(recipe({pot_count:6})).match(/<input id="pot-count"[^>]*>/)[0];
  assert.match(input,/min="0" step="1"[^>]*value="6"/);
  assert.doesNotMatch(input,/\bmax=/);
  await form.fire("submit");
  assert.equal(saved[0].pot_count,6);
  fields["pot-count"].value="105";
  await form.fire("submit");
  assert.equal(saved[1].pot_count,105);
  for(const invalid of ["-1","1.5",String(Number.MAX_SAFE_INTEGER+1)]) {
    fields["pot-count"].value=invalid;
    await form.fire("submit");
    assert.equal(saved.length,2);
    assert.match(fields["pot-count"].validationMessage,/whole number.*0 or greater/);
  }
  fields["pot-count"].value="0";
  await form.fire("submit");
  assert.equal(saved[2].pot_count,0);
});

test("new rows do not inherit removed metadata and clearing servings removes the old override",async()=>{
  const {ingredients,fields,form,saved}=editor(recipe({ingredients:[
    {name:"Rice",quantity:"150 g",section:"side",future_flag:true}
  ]}));
  ingredients.splice(0,1,ingredientRow({name:"Pasta",quantity:"200 g"}));
  fields.servings.value="";
  await form.fire("submit");
  assert.equal(Object.hasOwn(saved[0],"servings"),false);
  assert.deepEqual(saved[0].ingredients,[{name:"Pasta",quantity:"200 g"}]);
});

test("a new recipe defaults to one pot even if cookbook settings used to define a limit",()=>{
  const {api}=editor(recipe(),{maxPotCount:7});
  const input=api.renderEditor().match(/<input id="pot-count"[^>]*>/)[0];
  assert.match(input,/\bvalue="1"/);
  assert.doesNotMatch(input,/\bmax=/);
});

test("recipe editors omit rating controls while ordinary edits preserve the existing rating",async()=>{
  const original=recipe({rating:5,imageEmoji:"👩🏽‍🍳"});
  const {api,fields,form,saved}=editor(original);
  for(const html of [api.renderEditor(),api.renderEditor(original)]) {
    assert.doesNotMatch(html,/<(?:select|input)\b[^>]*\bid="rating"/);
    assert.doesNotMatch(html,/<label[^>]*for="rating"/);
    assert.match(html,/<input id="emoji" type="hidden"/);
    assert.match(html,/<button[^>]*type="button"[^>]*id="choose-emoji"[^>]*aria-haspopup="dialog"/);
    assert.doesNotMatch(html,/maxlength="2"/);
  }
  fields.title.value="Updated curry";
  await form.fire("submit");
  assert.equal(saved[0].rating,5);
  assert.equal(saved[0].imageEmoji,"👩🏽‍🍳");
});

test("the emoji picker saves complete Unicode sequences and announces draft changes",async()=>{
  const {emojiTrigger,emojiPreview,emojiEvents,pickerCalls,draftChanges,fields,form,saved,isDirty}=editor(recipe({rating:4}));
  for(const value of ["👩🏽‍🍳","🇳🇿","👨‍👩‍👧‍👦",""]) {
    await emojiTrigger.fire("click");
    const picker=pickerCalls.at(-1);
    assert.equal(picker.trigger,emojiTrigger);
    assert.equal(picker.value,fields.emoji.value);
    picker.onSelect(value);
    assert.equal(fields.emoji.value,value);
    assert.equal(emojiPreview.textContent,value||"🍽️");
    assert.deepEqual(emojiEvents.at(-1),{type:"input",bubbles:true});
    assert.equal(draftChanges.at(-1),true);
    assert.equal(isDirty(),true);
    await form.fire("submit");
    assert.equal(saved.at(-1).imageEmoji,value);
    assert.equal(saved.at(-1).rating,4);
    assert.equal(isDirty(),false);
  }
});

test("new recipes retain the default rating without an editor rating field",async()=>{
  const {form,saved}=editor(recipe({rating:5}),{},{creating:true});
  await form.fire("submit");
  assert.equal(saved[0].rating,3);
});

test("recipe authors can clear Spicy and ordinary edits omit the Human marker",async()=>{
  const original=recipe({spicy:true,human:true});
  const {api,fields,form,saved}=editor(original);
  const html=api.renderEditor(original);
  assert.match(html,/<input id="spicy" type="checkbox" checked><span>Spicy<\/span>/);
  assert.doesNotMatch(html,/id="human"/);
  fields.human.checked=false;
  fields.spicy.checked=false;
  await form.fire("submit");
  assert.equal(saved[0].spicy,false);
  assert.equal(Object.hasOwn(saved[0],"human"),false);
});

test("the cookbook owner submits only deliberate changes to the Human marker",async()=>{
  const original=recipe({human:true});
  const {api,fields,form,saved}=editor(original,{},{canMarkHuman:true});
  const html=api.renderEditor(original,[],{canMarkHuman:true});
  assert.match(html,/<input id="human" type="checkbox" checked><span>Written or tested by a human<\/span>/);
  fields.title.value="Updated curry";
  await form.fire("submit");
  assert.equal(Object.hasOwn(saved[0],"human"),false);
  assert.equal(Object.hasOwn(saved[0],"spicy"),false);
  fields.human.checked=false;
  await form.fire("submit");
  assert.equal(saved[1].human,false);
  fields.title.value="Latest curry";
  await form.fire("submit");
  assert.equal(Object.hasOwn(saved[2],"human"),false);
  fields.human.checked=true;
  await form.fire("submit");
  assert.equal(saved[3].human,true);
});

test("marker changes made during a save use the submitted states as the next baseline",async()=>{
  let resolveSave;
  const operation=new Promise(resolve=>{resolveSave=resolve;});
  const {fields,form,saved,isDirty}=editor(recipe(),{},{
    canMarkHuman:true,onSave:()=>saved.length===1?operation:true
  });
  fields.spicy.checked=true;
  fields.human.checked=true;
  const pending=form.fire("submit");
  assert.equal(saved[0].spicy,true);
  assert.equal(saved[0].human,true);
  fields.spicy.checked=false;
  fields.human.checked=false;
  resolveSave(true);
  await pending;
  assert.equal(isDirty(),true);
  await form.fire("submit");
  assert.equal(saved[1].spicy,false);
  assert.equal(saved[1].human,false);
  assert.equal(isDirty(),false);
});

test("a recovered draft retries marker changes against the last saved recipe",async()=>{
  const savedRecipe=recipe({spicy:true,human:false});
  const attempted={...savedRecipe,spicy:false,human:true};
  const {form,saved}=editor(attempted,{},{canMarkHuman:true,savedRecipe});
  await form.fire("submit");
  assert.equal(saved[0].spicy,false);
  assert.equal(saved[0].human,true);
});

for(const phase of ["photo preparation","persistence"]) {
  test(`emoji selection stays available during pending ${phase} and survives a failed save`,async()=>{
    let rejectPending;
    const operation=new Promise((resolve,reject)=>{rejectPending=reject;});
    const options=phase==="photo preparation"
      ? {photos:{hasPendingURL:()=>true,addPendingURL:()=>operation}}
      : {onSave:()=>operation};
    const {fields,form,emojiTrigger,emojiPreview,emojiEvents,pickerCalls,saved,isDirty}=editor(recipe({imageEmoji:"🥘"}),{},options);
    await emojiTrigger.fire("click");
    const previousPicker=pickerCalls[0];
    fields.title.value="Curry with a new title";
    const submission=form.fire("submit");
    assert.equal(saved.length,phase==="persistence"?1:0);
    assert.equal(form.inert,false);
    previousPicker.onSelect("👩🏽‍🍳");
    assert.equal(fields.emoji.value,"👩🏽‍🍳");
    assert.equal(emojiPreview.textContent,"👩🏽‍🍳");
    assert.deepEqual(emojiEvents.at(-1),{type:"input",bubbles:true});
    await emojiTrigger.fire("click");
    assert.equal(pickerCalls.length,2);
    pickerCalls.at(-1).onSelect("🇳🇿");
    if(saved.length) assert.equal(saved[0].imageEmoji,"🥘");
    rejectPending(new Error("Could not finish saving."));
    await submission;
    assert.equal(isDirty(),true);
    assert.equal(fields.emoji.value,"🇳🇿");
    assert.equal(emojiPreview.textContent,"🇳🇿");
  });
}

test("saving shows immediate progress and blocks duplicate saves while Cancel stays usable",async()=>{
  let resolveSave;
  const operation=new Promise(resolve=>{resolveSave=resolve;});
  let cancelled=0;
  const {fields,form,saved,isDirty,saveButton,cancelButton,status}=editor(recipe(),{}, {
    onSave:()=>operation,onCancel:()=>cancelled++
  });
  fields.title.value="Updated curry";
  const submission=form.fire("submit");
  assert.equal(saved.length,1);
  assert.match(saveButton.innerHTML,/save-spinner.*Saving changes/);
  assert.equal(saveButton.getAttribute("aria-busy"),"true");
  assert.equal(saveButton.disabled,true);
  assert.equal(cancelButton.disabled,false);
  assert.equal(form.inert,false);
  assert.equal(status.textContent,"Saving changes…");
  assert.equal(status.getAttribute("role"),"status");
  assert.equal(status.hidden,false);
  await form.fire("submit");
  await cancelButton.fire("click");
  assert.equal(saved.length,1);
  assert.equal(cancelled,1);
  resolveSave(true);
  await submission;
  assert.equal(saveButton.innerHTML,"Save Recipe");
  assert.equal(saveButton.getAttribute("aria-busy"),null);
  assert.equal(saveButton.disabled,false);
  assert.equal(cancelButton.disabled,false);
  assert.equal(form.inert,false);
  assert.equal(status.hidden,true);
  assert.equal(isDirty(),false);
});

test("a background save records only its snapshot and keeps the actual recipe ID for newer edits",async()=>{
  let resolveSave;
  const operation=new Promise(resolve=>{resolveSave=resolve;});
  let current;
  const editingIds=[];
  const photoPaths=["cover.webp"];
  let photoBusy=false,pendingURL=false;
  const {fields,form,saved,isDirty}=editor(recipe(),{}, {
    creating:true,
    photos:{snapshot:()=>[...photoPaths],isBusy:()=>photoBusy,hasPendingURL:()=>pendingURL},
    onSave:(result,isCurrent,editingId)=>{
      current=isCurrent;
      editingIds.push(editingId);
      return saved.length===1 ? operation : result;
    }
  });
  fields.title.value="Updated curry";
  const submission=form.fire("submit");
  assert.equal(current(),true);
  photoBusy=true;
  assert.equal(current(),false);
  photoBusy=false;
  pendingURL=true;
  assert.equal(current(),false);
  pendingURL=false;
  assert.equal(current(),true);
  photoPaths.push("second.webp");
  assert.equal(current(),false);
  photoPaths.pop();
  assert.equal(current(),true);
  photoPaths.push("second.webp");
  fields.title.value="Newer title";
  await form.fire("input",{target:fields.title});
  resolveSave({...saved[0],id:"existing-shared-curry"});
  await submission;
  assert.equal(isDirty(),true);
  assert.equal(fields.title.value,"Newer title");
  assert.deepEqual(saved[0].image_paths,["cover.webp"]);
  fields.title.value="Updated curry";
  photoPaths.pop();
  assert.equal(isDirty(),false,"returning to the submitted snapshot clears the draft warning");
  fields.title.value="Newer title";
  photoPaths.push("second.webp");
  await form.fire("submit");
  assert.equal(saved[1].id,"existing-shared-curry");
  assert.equal(saved[1].title,"Newer title");
  assert.deepEqual(saved[1].image_paths,["cover.webp","second.webp"]);
  assert.deepEqual(editingIds,[undefined,"existing-shared-curry"]);
  assert.equal(isDirty(),false);
});

test("failed saves keep an accessible persistent error and draft so the same changes can be retried",async()=>{
  let rejectSave;
  let attempt=0;
  const operation=new Promise((resolve,reject)=>{rejectSave=reject;});
  const {fields,form,saved,isDirty,saveButton,cancelButton,status}=editor(recipe(),{}, {
    onSave:()=>++attempt===1 ? operation : true
  });
  fields.title.value="Curry with extra garlic";
  const submission=form.fire("submit");
  rejectSave(new Error("Could not save the recipe. Connect Drive again and retry."));
  await submission;
  assert.equal(status.hidden,false);
  assert.equal(status.dataset.state,"error");
  assert.equal(status.getAttribute("role"),"alert");
  assert.equal(status.getAttribute("aria-live"),"assertive");
  assert.equal(status.textContent,"Could not save the recipe. Connect Drive again and retry.");
  assert.equal(status.scrolledIntoView,true);
  assert.equal(fields.title.value,"Curry with extra garlic");
  assert.equal(isDirty(),true);
  assert.equal(saveButton.disabled,false);
  assert.equal(cancelButton.disabled,false);
  assert.equal(form.inert,false);
  assert.equal(saveButton.innerHTML,"Save Recipe");
  await form.fire("submit");
  assert.equal(saved.length,2);
  assert.deepEqual(saved[0],saved[1]);
  assert.equal(isDirty(),false);
  assert.equal(status.hidden,true);
});

test("declining a save clears progress and retains the unsaved draft without an error",async()=>{
  const {fields,form,isDirty,status,saveButton}=editor(recipe(),{}, {onSave:()=>false});
  fields.title.value="Another curry";
  await form.fire("submit");
  assert.equal(isDirty(),true);
  assert.equal(fields.title.value,"Another curry");
  assert.equal(status.hidden,true);
  assert.equal(status.textContent,"");
  assert.equal(saveButton.disabled,false);
});

test("pending photo preparation has progress and a caught failure before persistence begins",async()=>{
  let rejectPhoto;
  const operation=new Promise((resolve,reject)=>{rejectPhoto=reject;});
  let photoAttempts=0;
  const {fields,form,saved,isDirty,saveButton,cancelButton,status}=editor(recipe(),{}, {
    photos:{hasPendingURL:()=>true,addPendingURL:()=>{photoAttempts++;return operation;}}
  });
  fields.title.value="Curry with a photo";
  const submission=form.fire("submit");
  assert.match(saveButton.innerHTML,/Saving changes/);
  assert.equal(saveButton.disabled,true);
  assert.equal(cancelButton.disabled,false);
  assert.equal(saved.length,0);
  await form.fire("submit");
  assert.equal(photoAttempts,1);
  rejectPhoto(new Error("Could not prepare the photo."));
  await submission;
  assert.equal(saved.length,0);
  assert.equal(isDirty(),true);
  assert.equal(status.textContent,"Could not prepare the photo.");
  assert.equal(status.getAttribute("role"),"alert");
  assert.equal(status.hidden,false);
  assert.equal(saveButton.disabled,false);
  assert.equal(cancelButton.disabled,false);
  assert.equal(form.inert,false);
});

test("photo preparation adds the submitted URL without absorbing field edits made while waiting",async()=>{
  let finishPhoto;
  const ready=new Promise(resolve=>{finishPhoto=resolve;});
  let pendingURL=true;
  const photoPaths=[];
  let submittedCurrent;
  const {fields,form,saved,isDirty}=editor(recipe(),{}, {
    photos:{
      snapshot:()=>[...photoPaths],
      hasPendingURL:()=>pendingURL,
      addPendingURL:async()=>{
        await ready;
        pendingURL=false;
        photoPaths.push("https://example.test/curry.jpg");
        return true;
      }
    },
    onSave:(result,isCurrent)=>{submittedCurrent=isCurrent();return result;}
  });
  fields.title.value="Curry with a photo";
  const submission=form.fire("submit");
  fields.title.value="More garlic";
  finishPhoto();
  await submission;
  assert.equal(saved[0].title,"Curry with a photo");
  assert.deepEqual(saved[0].image_paths,["https://example.test/curry.jpg"]);
  assert.equal(submittedCurrent,false);
  assert.equal(isDirty(),true);
});

test("a failed photo check restores the form without persisting or hiding photo validation",async()=>{
  const {form,saved,isDirty,status,saveButton,cancelButton}=editor(recipe(),{}, {
    photos:{hasPendingURL:()=>true,addPendingURL:async()=>false}
  });
  await form.fire("submit");
  assert.equal(saved.length,0);
  assert.equal(isDirty(),true);
  assert.equal(status.hidden,true);
  assert.equal(saveButton.disabled,false);
  assert.equal(cancelButton.disabled,false);
  assert.equal(form.inert,false);
});

test("unexpected save errors receive a useful fallback message",async()=>{
  const {form,status}=editor(recipe(),{}, {onSave:()=>Promise.reject(null)});
  await form.fire("submit");
  assert.match(status.textContent,/Could not save the recipe.*changes are still here.*Try again/);
  assert.equal(status.getAttribute("role"),"alert");
});
