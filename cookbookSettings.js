const CookbookSettings = (() => {
  const inventory = typeof Inventory !== "undefined" ? Inventory :
    typeof module !== "undefined" && module.exports ? require("./inventory.js") : null;
  const CACHE_KEY = "lecoookboook.cookbook-settings.v1";
  const CATEGORY_FALLBACK = "Uncategorized";
  const DEFAULT_CATEGORIES = ["Dinner","Breakfast","Starter","Dessert","Drink","Sauce","Bread"];
  const DEFAULT_ORIGINS = {India:"#FF9933",France:"#0055A4",Italy:"#009246"};
  const ORIGIN_PALETTE = ["#0369A1","#047857","#B45309","#BE185D","#6D28D9","#B91C1C","#0F766E","#4338CA"];
  const PERSONAL_KEYS = ["theme","defaultServings","defaultUnitSystem","recipeServingCounts","recipeUnitSystems","unitSystem","backgroundSaturation","backgroundOpacity","backgroundFile","cookingTextColors","permanentIngredients"];
  let memory = null, memoryKey = null;

  const clone = value => JSON.parse(JSON.stringify(value));
  const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const nameKey = value => value.normalize("NFKC").toLocaleLowerCase("en");
  function cacheKey() {
    const folder = typeof window !== "undefined" ? window.LECOOOKBOOOK_CONFIG?.googleDriveFolderId : "";
    return `${CACHE_KEY}.${encodeURIComponent(typeof folder === "string" && folder.trim() ? folder.trim() : "local")}`;
  }
  function cleanCategory(value) {
    if(typeof value !== "string") throw new TypeError("Category names must be text.");
    const name = value.normalize("NFKC").trim().replace(/\s+/g," ");
    if(!name || name.length > 80 || /[\/\\\u0000-\u001f\u007f]/.test(value) || /[\/\\]/.test(name)) {
      throw new TypeError("Category names must contain 1–80 characters without slashes or control characters.");
    }
    return name;
  }
  function cleanCategories(values) {
    if(!Array.isArray(values)) throw new TypeError("Cookbook categories must be a list of names.");
    const names = new Map();
    for(const value of values) {
      const name = cleanCategory(value);
      const key = nameKey(name);
      if(key !== nameKey(CATEGORY_FALLBACK) && !names.has(key)) names.set(key,name);
    }
    return [...names.values()];
  }
  function cleanOrigin(value,known = []) {
    if(inventory) return inventory.originName(value,known);
    return typeof value === "string" ? value.normalize("NFKC").trim().replace(/\s+/g," ") : "";
  }
  function cleanOrigins(values) {
    if(!object(values)) throw new TypeError("Cuisine colors must be an object of names and hex colors.");
    const colors = new Map();
    for(const [name,color] of Object.entries(values)) {
      const label = cleanOrigin(name,[...colors.keys()]);
      if(!label || typeof color !== "string" || !/^#[\da-f]{6}$/i.test(color)) {
        throw new TypeError("Each cuisine needs a name and a six-digit hex color.");
      }
      colors.set(label,color.toUpperCase());
    }
    return Object.fromEntries(colors);
  }
  function baseDefaults() {
    return {schema_version:1,categories:[...DEFAULT_CATEGORIES],originColors:{...DEFAULT_ORIGINS}};
  }
  function defaults() {
    const settings = baseDefaults();
    if(inventory) {
      const legacy = inventory.getSettings().originColors;
      if(object(legacy)) {
        for(const [name,color] of Object.entries(legacy)) {
          const label = cleanOrigin(name,Object.keys(settings.originColors));
          if(label && typeof color === "string" && /^#[\da-f]{6}$/i.test(color)) settings.originColors[label] = color.toUpperCase();
        }
      }
    }
    return settings;
  }
  function normalize(value,{strict = true} = {}) {
    if(!object(value)) {
      if(strict) throw new TypeError("Cookbook settings must be a JSON object.");
      return baseDefaults();
    }
    if(value.schema_version !== undefined && value.schema_version !== 1) {
      throw new Error("This cookbook settings version is not supported. Update the app before changing it.");
    }
    const fallback = baseDefaults();
    const result = {...clone(value),schema_version:1};
    result.categories = value.categories === undefined ? fallback.categories : cleanCategories(value.categories);
    result.originColors = value.originColors === undefined ? fallback.originColors : cleanOrigins(value.originColors);
    delete result.maxPotCount;
    PERSONAL_KEYS.forEach(key => { delete result[key]; });
    return result;
  }
  function get() {
    const key = cacheKey();
    if(memory === null || memoryKey !== key) {
      let next = defaults();
      try {
        const saved = localStorage.getItem(key);
        if(saved !== null) next = normalize(JSON.parse(saved));
      } catch { /* Leave unreadable or newer cached data intact. */ }
      memory = next;
      memoryKey = key;
    }
    return clone(memory);
  }
  function set(value,{persist=true}={}) {
    const next = normalize(value);
    const key = cacheKey();
    if(persist) localStorage.setItem(key,JSON.stringify(next));
    memory = next;
    memoryKey = key;
    return clone(next);
  }
  function replace(value) { return set(value); }
  function categoryName(value,settings = get()) {
    if(value === undefined || value === null || value === "") return CATEGORY_FALLBACK;
    if(typeof value === "string" && !value.trim()) return CATEGORY_FALLBACK;
    const name = cleanCategory(value);
    const key = nameKey(name);
    if(key === nameKey(CATEGORY_FALLBACK)) return CATEGORY_FALLBACK;
    return settings.categories.find(label => nameKey(label) === key) || name;
  }
  function categories(recipes = []) {
    const names = new Map(get().categories.map(name => [nameKey(name),name]));
    for(const recipe of recipes) {
      const name = categoryName(recipe?.category);
      const key = nameKey(name);
      if(key !== nameKey(CATEGORY_FALLBACK) && !names.has(key)) names.set(key,name);
    }
    return [...names.values(),CATEGORY_FALLBACK];
  }
  function normalizeRecipe(recipe,settings) {
    if(!object(recipe)) throw new TypeError("A recipe must be a JSON object.");
    const version = Number.isSafeInteger(recipe.schema_version) && recipe.schema_version > 3 ? recipe.schema_version : 3;
    return {...clone(recipe),schema_version:version,category:categoryName(recipe.category,settings)};
  }
  function withOrigin(settings,value) {
    const next = normalize(settings);
    const label = cleanOrigin(value,Object.keys(next.originColors));
    if(label && !Object.hasOwn(next.originColors,label)) {
      next.originColors[label] = ORIGIN_PALETTE[Math.floor(Math.random()*ORIGIN_PALETTE.length)];
    }
    return next;
  }
  function registerOrigin(value) {
    const current = get();
    const label = cleanOrigin(value,Object.keys(current.originColors));
    if(label && !Object.hasOwn(current.originColors,label)) set(withOrigin(current,label));
    return label;
  }
  return {get,set,replace,normalize,defaults,categories,categoryName,normalizeRecipe,withOrigin,registerOrigin,cacheKey};
})();

if (typeof module !== "undefined" && module.exports) module.exports = CookbookSettings;
