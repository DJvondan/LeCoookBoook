const Inventory = (() => {
  const HISTORY_KEY = "lecoookboook.cooking-history.v1";
  const LEGACY_HISTORY_KEY = "lecoookboook.pantry.v1";
  const SETTINGS_KEY = "lecoookboook.settings.v1";
  const regionNames = new Intl.DisplayNames("en", {type:"region", fallback:"none"});
  const originAliases = new Map([
    ["us", "United States"], ["usa", "United States"], ["unitedstates", "United States"],
    ["unitedstatesofamerica", "United States"], ["theunitedstates", "United States"],
    ["theunitedstatesofamerica", "United States"], ["american", "United States"],
    ["gb", "United Kingdom"], ["gbr", "United Kingdom"], ["uk", "United Kingdom"],
    ["unitedkingdom", "United Kingdom"], ["greatbritain", "United Kingdom"],
    ["unitedkingdomofgreatbritainandnorthernireland", "United Kingdom"],
    ["uae", "United Arab Emirates"], ["unitedarabemirates", "United Arab Emirates"],
    ["czechrepublic", "Czechia"], ["czechia", "Czechia"],
    ["turkey", "Türkiye"], ["turkiye", "Türkiye"],
    ["republicofkorea", "South Korea"], ["southkorea", "South Korea"],
    ["vietnam", "Vietnam"],
    ["ivorycoast", "Côte d’Ivoire"], ["cotedivoire", "Côte d’Ivoire"],
    ["unknown", "Unspecified"], ["notspecified", "Unspecified"]
  ]);
  const minorWords = new Set(["and", "of", "the", "de", "del", "la", "y"]);
  const originPalette = ["#0369A1", "#047857", "#B45309", "#BE185D", "#6D28D9", "#B91C1C", "#0F766E", "#4338CA"];
  const categories = [
    {id:"veg",label:"Fruit & vegetables"},
    {id:"meat",label:"Meat"},
    {id:"fish",label:"Fish & seafood"},
    {id:"dairy",label:"Dairy & eggs"},
    {id:"starch",label:"Grains & baking"},
    {id:"other",label:"Other"}
  ];
  const ingredientNames = new Map();
  const canTomatoNames = new Set(["tomato","tomatoes","chopped-tomatoes","diced-tomatoes","crushed-tomatoes"]);
  // Approximate ingredient weights use US recipe measures from:
  // https://www.kingarthurbaking.com/learn/ingredient-weight-chart
  // Keep each reference with its exact ingredient identity and aliases. A
  // preferred unit describes how to measure an ingredient, not its density.
  const ingredients = [
    ["meat","Chicken","Poultry","g"],
    ["meat","Chicken Thighs","Poultry","each",["Chicken Thigh","Boneless Chicken Thighs","Boneless Skinless Chicken Thighs"]],
    ["meat","Chicken Breast","Poultry","each",["Chicken Breasts","Boneless Chicken Breast","Boneless Skinless Chicken Breast"]],
    ["meat","Beef","Beef","g"],["meat","Ground Beef","Beef","g",["Minced Beef","Beef Mince"]],
    ["meat","Pork","Pork","g"],["meat","Lamb","Lamb","g"],
    ["fish","Salmon","Fish","g"],["fish","Cod","Fish","g"],["fish","Tuna","Fish","g"],
    ["fish","Shrimp","Fish","g",["Shrimps","Prawn","Prawns"]],
    ["dairy","Milk","Dairy","ml"],["dairy","Butter","Dairy","g"],["dairy","Cream","Dairy","ml"],
    ["dairy","Cheddar","Dairy","g",["Cheddar Cheese"]],["dairy","Parmesan","Dairy","g",["Parmesan Cheese"]],
    ["dairy","Yogurt","Dairy","g",["Yoghurt"]],["dairy","Eggs","Dairy","each",["Egg"]],
    ["veg","Onion","Vegetable","each",["Onions"]],
    ["veg","Garlic","Vegetable","clove",["Garlic Clove","Garlic Cloves","Clove of Garlic","Cloves of Garlic","Fresh Garlic"]],
    ["veg","Tomato","Vegetable","each",["Tomatoes","Fresh Tomato","Fresh Tomatoes"]],
    ["veg","Carrot","Vegetable","each",["Carrots"]],["veg","Potato","Vegetable","each",["Potatoes"]],
    ["veg","Bell Pepper","Vegetable","each",["Bell Peppers","Capsicum","Capsicums"]],
    ["veg","Spinach","Vegetable","g"],["veg","Broccoli","Vegetable","g"],
    ["veg","Lemon","Fruit","each",["Lemons"]],["veg","Lime","Fruit","each",["Limes"]],
    ["veg","Apple","Fruit","each",["Apples"]],["veg","Mushrooms","Vegetable","g",["Mushroom"]],
    ["starch","Rice","Starch","g"],["starch","Pasta","Starch","g"],["starch","Bread","Starch","slice"],
    ["starch","Flour","Starch","g",["All Purpose Flour","Plain Flour","Unbleached All Purpose Flour"],{grams:120,unit:"cup"}],
    ["starch","Bread Flour","Starch","g",[],{grams:120,unit:"cup"}],
    ["starch","Almond Flour","Starch","g",["Blanched Almond Flour"],{grams:96,unit:"cup"}],
    ["starch","Sugar","Baking","g",["Granulated Sugar","White Sugar","Granulated White Sugar","White Granulated Sugar"],{grams:198,unit:"cup"}],
    ["starch","Unsweetened Cocoa","Baking","g",["Unsweetened Cocoa Powder","Cocoa Unsweetened","Cocoa Powder Unsweetened"],{grams:84,unit:"cup"}],
    ["starch","Cornstarch","Baking","g",["Corn Starch"],{grams:112,unit:"cup"}],
    ["starch","Baking Powder","Baking","g",[],{grams:4,unit:"tsp"}],
    ["starch","Baking Soda","Baking","g",["Bicarbonate of Soda","Sodium Bicarbonate"],{grams:6,unit:"tsp"}],
    ["other","Olive Oil","Oil","ml"],["other","Vegetable Oil","Oil","ml"],
    ["other","Water","Liquid","ml"],["other","Vinegar","Condiment","ml"],
    ["other","Chicken Stock","Stock","ml",["Chicken Broth"]],
    ["other","Vegetable Stock","Stock","ml",["Vegetable Broth","Veg Stock","Veg Broth"]],
    ["other","Beef Stock","Stock","ml",["Beef Broth"]],
    ["other","Soy Sauce","Condiment","ml"],["other","Salt","Seasoning","g"],
    ["other","Black Pepper","Seasoning","g"],
    ["other","Ground Black Pepper","Seasoning","g",["Black Pepper Ground"]],
    ["other","Black Peppercorns","Seasoning","g",["Whole Black Peppercorns"]],
    ["other","Paprika","Seasoning","g"],["other","Ground Cumin","Seasoning","g",["Cumin Powder"]],
    ["other","Ground Cinnamon","Seasoning","g",["Cinnamon Powder"]],
    ["other","Ground Turmeric","Seasoning","g",["Turmeric Powder"]],
    ["other","Chilli Powder","Seasoning","g",["Chili Powder"]],
    ["other","Dried Oregano","Seasoning","g"],["other","Dried Basil","Seasoning","g"],
    ["other","Chickpeas","Legumes","g",["Chickpea","Garbanzo Beans"]],
    ["other","Canned Tomatoes","Canned","can",[
      "Tinned Tomatoes","Can of Tomatoes","Tin of Tomatoes",
      "Canned Chopped Tomatoes","Tinned Chopped Tomatoes","Chopped Canned Tomatoes","Chopped Tinned Tomatoes",
      "Chopped Tomatoes (Canned)","Chopped Tomatoes (Tinned)","Can of Chopped Tomatoes","Tin of Chopped Tomatoes",
      "Canned Diced Tomatoes","Tinned Diced Tomatoes","Canned Crushed Tomatoes","Tinned Crushed Tomatoes"
    ]]
  ].map(([category,name,group,unit,aliases=[],weightReference])=>{
    const measurement=unit==="g"?"mass":unit==="ml"?"volume":"count";
    const item={id:ingredientId(name),name,category,group,unit,measurement};
    if(weightReference) item.weightReference=weightReference;
    for (const alias of [name,...aliases]) ingredientNames.set(ingredientId(alias),item);
    return item;
  });

  function ingredientId(name) {
    return name.normalize("NFKD").toLowerCase().replace(/\p{M}/gu,"").replace(/[^\p{L}\p{N}]+/gu,"-").replace(/^-|-$/g,"");
  }
  function ingredientInfo(value,unit) {
    const name=typeof value==="string"?value.normalize("NFKC").trim().replace(/\s+/g," "):"";
    const id=ingredientId(name);
    const info=ingredientNames.get(id);
    if(unit==="can" && (canTomatoNames.has(id) || info?.id==="tomato")) return ingredientNames.get("canned-tomatoes");
    return info||{id,name,category:"other",group:"Other",unit:"each",measurement:"unknown"};
  }
  function getCookedHistory() {
    try {
      const saved=localStorage.getItem(HISTORY_KEY);
      // Preserve cooking history from older versions without altering the legacy data.
      const history=saved===null ? JSON.parse(localStorage.getItem(LEGACY_HISTORY_KEY))?.cooked_history : JSON.parse(saved);
      return [...new Set((Array.isArray(history)?history:[]).filter(id=>typeof id==="string"))];
    } catch { return []; }
  }
  function completeCooking(recipeId) {
    const history=getCookedHistory();
    if(!history.includes(recipeId)) history.push(recipeId);
    localStorage.setItem(HISTORY_KEY,JSON.stringify(history));
  }
  function removeCookedRecipe(recipeId) {
    localStorage.setItem(HISTORY_KEY,JSON.stringify(getCookedHistory().filter(id=>id!==recipeId)));
  }
  function getSettings() {
    const fallback = {theme:"system",originColors:{India:"#FF9933",France:"#0055A4",Italy:"#009246"}};
    try { return {...fallback,...JSON.parse(localStorage.getItem(SETTINGS_KEY))}; } catch { return fallback; }
  }
  function saveSettings(settings) { localStorage.setItem(SETTINGS_KEY,JSON.stringify(settings)); }
  function cleanOrigin(value) {
    return typeof value === "string" ? value.normalize("NFKC").trim().replace(/\s+/g, " ") : "";
  }
  function nameKey(name) {
    return name.normalize("NFKD").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  }
  function canonicalOrigin(value) {
    const name = cleanOrigin(value);
    const key = nameKey(name);
    if (!key) return "";
    if (originAliases.has(key)) return originAliases.get(key);
    if (/^n\s*\/\s*a$/i.test(name)) return "Unspecified";
    if (/^[a-z]{2}$/i.test(name) && key !== "zz") {
      const region = regionNames.of(key.toUpperCase());
      if (region) return originAliases.get(nameKey(region)) ?? region;
    }
    return name.toLowerCase().replace(/\p{L}+/gu, (word, index) =>
      index && minorWords.has(word) ? word : word[0].toUpperCase() + word.slice(1)
    );
  }
  function originKey(value) {
    return nameKey(canonicalOrigin(value));
  }
  function originName(value, knownNames = []) {
    const name = canonicalOrigin(value);
    const key = nameKey(name);
    const known = knownNames.find(label => originKey(label) === key);
    return known ? canonicalOrigin(known) : name;
  }
  function defaultOriginColor(name) {
    const key = originKey(name);
    let index = 0;
    for (const char of key) index = (index * 31 + char.codePointAt(0)) % originPalette.length;
    return originPalette[index];
  }
  function originColors(recipes = []) {
    const colors = new Map();
    const configured = typeof CookbookSettings !== "undefined" ? CookbookSettings.get().originColors : getSettings().originColors;
    for (const [name, color] of Object.entries(configured ?? {})) {
      const label = originName(name, [...colors.keys()]);
      if (label && (!colors.has(label) || cleanOrigin(name) === label)) colors.set(label, color);
    }
    for (const recipe of recipes) {
      const label = originName(recipe.origin, [...colors.keys()]);
      if (label && !colors.has(label)) colors.set(label, defaultOriginColor(label));
    }
    return Object.fromEntries(colors);
  }
  function registerOrigin(value) {
    if(typeof CookbookSettings !== "undefined") return CookbookSettings.registerOrigin(value);
    const settings = getSettings();
    const colors = originColors();
    const label = originName(value, Object.keys(colors));
    if (label && !Object.hasOwn(colors, label)) {
      settings.originColors = {...colors, [label]: defaultOriginColor(label)};
      saveSettings(settings);
    }
    return label;
  }
  return {
    ingredients,categories,ingredientInfo,getCookedHistory,completeCooking,removeCookedRecipe,
    getSettings,saveSettings,originKey,originName,originColors,registerOrigin
  };
})();

if (typeof module !== "undefined" && module.exports) module.exports = Inventory;
