const App = (() => {
  const app=document.getElementById("app");
  let recipes=[], layout="grid", driveConnected=false, connectingDrive=false, filter={search:"",category:[],time:[],rating:[],cuisine:[],meat:[],pots:[]};
  let draftCheck=null, renderedHash=null, routeIndex=0, cookActionObserver=null;
  const pendingRatings=new Set();
  const manualRecipeDrafts=new Map();
  const formRecipeDrafts=new WeakMap();
  let pendingRecipeChange=null;
  const DRIVE_OAUTH_STATE_KEY="lecoookboook.drive-oauth-state.v1";
  const DRIVE_OAUTH_RETURN_KEY="lecoookboook.drive-oauth-return.v1";
  const driveExpiredMessage="Your Google Drive session expired. Connect Drive again and retry.";
  const discardMessage="You have unsaved recipe changes. Leave without saving?";
  const countries=["India","France","Italy","Japan","Mexico","Spain","Thailand","United States"];
  const timeOptions=["15","30","45","60"];
  const thresholdFilters=new Set(["time","rating","pots"]);
  const backgrounds=[{file:"default.png",label:"Default"},{file:"christmas.png",label:"Christmas"},{file:"easter.png",label:"Easter"}];
  const cookingColorProperties={
    instructions:"--cook-instruction-color",
    ingredients:"--cook-ingredient-color",
    temperature:"--temperature-color",
    time:"--time-color"
  };
  let filtersExpanded=false, savingSettings=false, refreshingApp=false;
  let driveAuthorization=null, driveExpiryTimer=null;
  let managedAuthorization=null, managedExpired=false, managedCatalogStatus=null, managedWriteUnavailable=false;
  let leavingForGoogle=false;
  const inviteSecret=/^[A-Za-z0-9_-]{43}$/;
  let displayedBackgroundFile="";

  function readOnlyCatalog() { return window.LECOOOKBOOOK_CONFIG?.appsScriptCatalogMode==="read-only"; }
  function appsScriptDrive() { return readOnlyCatalog()||Boolean(window.LECOOOKBOOOK_CONFIG?.appsScriptUrl); }
  function managedDrive() { return appsScriptDrive()||Boolean(window.LECOOOKBOOOK_CONFIG?.googleAuthBackendUrl); }
  function appsScriptReader() { return appsScriptDrive()&&managedAuthorization?.actor.role==="reader"; }
  function canAddRecipe() { return !readOnlyCatalog()&&(!managedDrive()||(driveConnected&&!driveSessionExpired()&&RecipeService.canCreateRecipe())); }
  function showAddRecipeAction() { return !readOnlyCatalog()&&(!managedDrive()||managedAuthorization?.actor?.role!=="reader"); }
  function canRateRecipe(recipe) { return !managedDrive()||RecipeService.canRateRecipe(recipe); }
  function sessionExpiredMessage() { return managedDrive()?"Your cookbook session expired. Sign in again and retry.":driveExpiredMessage; }
  function editPermissionMessage() {
    return managedDrive()?"Only the verified recipe creator or a cookbook admin can change this recipe.":"Only the recipe author or cookbook owner can change this recipe.";
  }

  function cuisineOptions(colors) {
    const options = new Map(countries.map(name => [Inventory.originKey(name), name]));
    Object.keys(colors).forEach(name => options.set(Inventory.originKey(name), name));
    return [...options.values()].sort((a,b) => a.localeCompare(b));
  }

  async function init() {
    bindGlobal();
    applyTheme();
    recipes=RecipeService.getCache();
    if(managedDrive()) {
      DriveOAuthCache.clear();
      const handoff=CookbookConnection.takeHandoff();
      managedCatalogStatus="loading";
      route();
      await connectManagedOnLoad(handoff);
      return;
    }
    loadLegacyGoogle();
    const redirected=consumeDriveRedirect();
    route();
    if(redirected?.error) toast(redirected.error);
    else if(redirected?.access_token) await completeDriveConnection(redirected);
    else await restoreDriveConnection();
  }
  function applyTheme(settings=Inventory.getSettings()) {
    const appearance=backgroundAppearance(settings);
    const theme=appearance.dark?"dark":"light";
    document.documentElement.dataset.theme=theme;
    applyBackgroundAppearance(settings,appearance);
    applyCookingTextColors(settings.cookingTextColors?.[theme]);
    const file=selectedBackgroundFile(settings);
    applyBackgroundImage(RecipeService.appBackgroundImageSource(file),file);
  }
  function normalizeBackgroundFile(file) {
    const filename=file==="default-bright.png"?"default.png":file;
    return backgrounds.some(background=>background.file===filename)?filename:null;
  }
  function selectedBackgroundFile(settings=Inventory.getSettings()) {
    const configured=window.LECOOOKBOOOK_CONFIG?.appBackgroundFile;
    return normalizeBackgroundFile(settings.backgroundFile)||normalizeBackgroundFile(configured)||"default.png";
  }
  function backgroundPercent(value,maximum) {
    return typeof value==="number"&&Number.isFinite(value)?Math.round(Math.max(0,Math.min(maximum,value))):null;
  }
  function backgroundAppearance(settings) {
    const theme=settings.theme||"system";
    const dark=theme==="dark"||(theme==="system"&&matchMedia("(prefers-color-scheme:dark)").matches);
    return {dark,saturation:backgroundPercent(settings.backgroundSaturation,150)??(dark?82:88),opacity:backgroundPercent(settings.backgroundOpacity,100)??100};
  }
  function applyBackgroundAppearance(settings,appearance) {
    const style=document.documentElement.style;
    for(const [key,value,maximum] of [["--app-bg-saturation",settings.backgroundSaturation,150],["--app-bg-opacity",settings.backgroundOpacity,100]]) {
      const percent=backgroundPercent(value,maximum);
      if(percent===null) style.removeProperty(key);
      else style.setProperty(key,String(percent/100));
    }
    const fadedLight=!appearance.dark&&(appearance.opacity<=60||selectedBackgroundFile(settings)==="easter.png");
    style.setProperty("--page-heading-color",fadedLight?"var(--text-primary)":"#FFF3DB");
    style.setProperty("--page-heading-shadow",fadedLight?"none":"0 1px 3px #1C1917");
  }
  function applyCookingTextColors(colors) {
    const style=document.documentElement.style;
    for(const [key,property] of Object.entries(cookingColorProperties)) {
      const color=colors?.[key];
      if(typeof color==="string"&&/^#[\da-f]{6}$/i.test(color)) style.setProperty(property,color);
      else style.removeProperty(property);
    }
  }
  function applyBackgroundImage(source,file=selectedBackgroundFile()) {
    displayedBackgroundFile=file;
    const imageSource=source||`backgrounds/${encodeURIComponent(file)}`;
    document.documentElement.style.setProperty("--app-bg-image",`url("${imageSource}")`);
  }
  async function refreshBackgroundImage(settings=Inventory.getSettings()) {
    const file=selectedBackgroundFile(settings);
    applyBackgroundImage(RecipeService.appBackgroundImageSource(file),file);
    if(!driveConnected||driveSessionExpired()) return;
    try { await RecipeService.loadAppBackgroundImage(file); } catch { /* Keep the built-in background available offline. */ }
    if(displayedBackgroundFile===file) applyBackgroundImage(RecipeService.appBackgroundImageSource(file),file);
  }
  function bindGlobal() {
    window.addEventListener("hashchange",route);
    window.addEventListener("pageshow",event=>{
      if(event.persisted&&leavingForGoogle) {
        leavingForGoogle=false;
        connectingDrive=false;
        updateDriveButton();
      }
    });
    document.addEventListener("visibilitychange",()=>{
      if(managedAuthorization&&managedAuthorization.expiresAt<=Date.now()) expireManagedConnection();
      updateDriveButton();
    });
    document.addEventListener("keydown",e=>{
      if(e.key!=="Escape") return;
      document.querySelector(".selector-modal")?.remove();
      document.querySelectorAll(".filter-select[open]").forEach(menu=>{
        menu.open=false;
        menu.querySelector("summary").focus();
      });
    });
    document.addEventListener("click",event=>{
      if(!event.target.isConnected) return;
      document.querySelectorAll(".filter-select[open]").forEach(menu=>{
        if(!menu.contains(event.target)) menu.open=false;
      });
    });
  }
  function warnBeforeUnload(event) {
    if (!manualRecipeDrafts.size&&!draftCheck?.()) return;
    event.preventDefault();
    event.returnValue="";
  }
  function syncDraftWarning() {
    if (manualRecipeDrafts.size||draftCheck?.()) window.addEventListener("beforeunload",warnBeforeUnload);
    else window.removeEventListener("beforeunload",warnBeforeUnload);
  }
  function watchDraft(check=null) {
    draftCheck=check;
    syncDraftWarning();
  }
  function canLeaveDraft() {
    return !draftCheck?.() || confirm(discardMessage);
  }
  function navigate(hash) {
    if (hash===location.hash || !canLeaveDraft()) return;
    watchDraft();
    location.hash=hash;
  }
  function driveSessionExpired() {
    if(managedDrive()) return Boolean(managedAuthorization&&managedAuthorization.expiresAt<=Date.now());
    return driveAuthorization!==null&&!DriveOAuthCache.usable(driveAuthorization);
  }
  function driveButtonLabel() {
    if(managedDrive()) {
      if(connectingDrive) return "Connecting…";
      if(driveConnected||appsScriptReader()) return "Sign out";
      if(managedAuthorization&&!driveSessionExpired()) return "Retry cookbook";
      return managedExpired?"Sign in again":"Sign in with Google";
    }
    if(connectingDrive) return "Connecting Drive…";
    if(driveSessionExpired()) return "Reconnect Drive";
    return driveConnected ? "Drive connected" : "Connect Drive";
  }
  function driveStatusText() {
    if(readOnlyCatalog()) return managedCatalogNotice()||"Anyone can browse the cookbook without an account. Recipe contributions are currently unavailable.";
    if(managedDrive()) {
      if(appsScriptReader()) return `Signed in as ${managedAuthorization.actor.email}. You need an invitation to contribute.`;
      if(driveConnected) return `Signed in as ${managedAuthorization.actor.email} (${managedAuthorization.actor.role}).`;
      if(managedWriteUnavailable) return "The published cookbook is available. Editing is temporarily unavailable.";
      if(managedAuthorization&&!connectingDrive) return "Google sign-in succeeded. The shared cookbook could not be loaded.";
      return managedCatalogNotice()||(appsScriptDrive()?"Anyone can browse recipes. Sign in with Google to submit a recipe for review.":"Anyone can browse recipes. Approved contributors can sign in to add recipes.");
    }
    if(!window.LECOOOKBOOOK_CONFIG?.googleOAuthClientId) return "OAuth Web Client ID is not configured in config.js.";
    if(driveSessionExpired()) return "Reconnect Drive to resume saving to the shared folder.";
    return driveConnected?"Connected. New saves go to Google Drive.":"Connect Drive to save recipes to the shared folder.";
  }
  function signInBusy() {
    return connectingDrive||savingSettings||managedCatalogStatus==="loading";
  }
  function updateDriveButton() {
    const button=document.getElementById("drive-auth");
    if(button) {
      button.textContent=driveButtonLabel();
      button.disabled=signInBusy();
    }
    const addButton=document.getElementById("add-google-auth");
    if(addButton) {
      addButton.textContent=addGoogleButtonLabel();
      addButton.disabled=signInBusy();
    }
    const inviteButton=document.getElementById("invite-sign-in");
    if(inviteButton) inviteButton.disabled=signInBusy();
    const status=document.getElementById("drive-status");
    if(status) status.textContent=driveStatusText();
  }
  function shell(content) {
    const helpActive=isActive("/help");
    let privacy="";
    try {
      const url=new URL(window.LECOOOKBOOOK_CONFIG?.privacyPolicyUrl);
      if(url.protocol==="https:"&&!url.username&&!url.password) {
        privacy=`<footer class="privacy-footer small"><a href="${Forms.escapeHtml(url.href)}">Privacy policy</a></footer>`;
      }
    } catch { /* The deployment may have no public privacy policy URL configured yet. */ }
    return `<div class="app-shell"><header class="navbar"><div class="nav-inner"><button class="brand" data-nav="#/"><span class="brand-mark">🍲</span><span class="brand-name">Le CoookBoook</span></button>
      <button class="hamburger" id="menu-toggle" aria-label="Open navigation">☰</button>
      <nav class="nav-links" id="nav-links">
        <button class="nav-link ${isActive("/")?"active":""}" data-nav="#/">Home</button>
        <button class="nav-link ${isActive("/shopping-list")?"active":""}" data-nav="#/shopping-list">Shopping list</button>
        <button class="nav-link ${isActive("/settings")?"active":""}" data-nav="#/settings">Settings</button>
        <button class="nav-link ${helpActive?"active":""}" data-nav="#/help"${helpActive?' aria-current="page"':""}>Help</button>
        ${readOnlyCatalog()?"":`<button class="button button-ghost auth-button" id="drive-auth" ${signInBusy()?"disabled":""}>${driveButtonLabel()}</button>`}
      </nav></div></header>${content}${privacy}</div>`;
  }
  function bindShell() {
    document.querySelectorAll("[data-nav]").forEach(b=>b.addEventListener("click",()=>navigate(b.dataset.nav)));
    document.getElementById("menu-toggle")?.addEventListener("click",()=>document.getElementById("nav-links").classList.toggle("open"));
    document.getElementById("drive-auth")?.addEventListener("click",connectDrive);
    document.getElementById("retry-catalog")?.addEventListener("click",()=>{
      if(!signInBusy()&&managedCatalogStatus==="error") void connectManagedOnLoad(null);
    });
  }
  function isActive(path) { const hash=location.hash||"#/"; const current=hash.slice(1).split("/")[1]||""; return path==="/"?current==="":path===`/${current}`; }
  function canModifyRecipe(recipe) {
    return Boolean(recipe && RecipeService.canModifyRecipe(recipe));
  }
  function recipeNameKey(name) {
    return String(name||"").trim().toLowerCase();
  }
  function recipeConflict(recipe,editingId) {
    const id=recipe.id||Forms.recipeId(recipe.title);
    const name=recipeNameKey(recipe.title);
    const others=recipes.filter(item=>item.id!==editingId);
    return others.find(item=>recipeNameKey(item.title)===name) || others.find(item=>item.id===id) || null;
  }
  function approveRecipeOverwrite(conflict, draftTitle) {
    if(!conflict) return true;
    if(!canModifyRecipe(conflict)) {
      alert(`A recipe named “${conflict.title}” already exists and belongs to another author. You can’t overwrite it.`);
      return false;
    }
    return confirm(`A recipe named “${conflict.title}” already exists.\n\nSaving “${draftTitle}” will overwrite it. Continue?`);
  }
  function route() {
    const nextHash=location.hash==="#/import" ? "#/add/import" : location.hash||"#/";
    const nextIndex=history.state?.recipeRouteIndex;
    if (nextHash===renderedHash && draftCheck) return;
    if (nextHash!==renderedHash && !canLeaveDraft()) {
      if (Number.isInteger(nextIndex) && nextIndex!==routeIndex) history.go(routeIndex-nextIndex);
      else history.replaceState({recipeRouteIndex:routeIndex},"",renderedHash);
      return;
    }

    applyTheme();
    EmojiPicker.close();
    watchDraft();
    document.querySelector(".selector-modal")?.remove();
    cookActionObserver?.disconnect();
    cookActionObserver=null;
    CookMode.close();
    if (Number.isInteger(nextIndex)) routeIndex=nextIndex;
    else if (renderedHash!==null) routeIndex++;
    renderedHash=nextHash;
    history.replaceState({...history.state,recipeRouteIndex:routeIndex},"",location.hash==="#/import" ? nextHash : location.href);

    const hash=nextHash.slice(1);
    if(hash==="/add" || hash==="/add/import") {
      if(canAddRecipe()) renderAddRecipe(hash.endsWith("/import") ? "import" : "manual");
      else renderAddRecipeAccess();
    }
    else if(hash==="/invite"||hash.startsWith("/invite/")) renderInvite(hash.slice("/invite/".length));
    else if(hash.startsWith("/recipe/")) {
      const parts=hash.split("/");
      const id=decodeURIComponent(parts[2]);
      const recipe=recipes.find(r=>r.id===id);
      const draft=manualRecipeDrafts.get(id);
      if(parts[3]==="edit" && (recipe||draft)) {
        if(pendingRecipeChange===id) {
          toast("This recipe is still saving. You can reopen its editor when the save finishes.");
          renderedHash=`#/recipe/${encodeURIComponent(id)}`;
          history.replaceState(history.state,"",renderedHash);
          renderDetail(id);
        } else if(recipe?canModifyRecipe(recipe):canAddRecipe()) renderEditor(draft?.recipe||recipe,draft);
        else {
          toast(editPermissionMessage());
          renderDetail(id);
        }
      }
      else renderDetail(id);
    } else if(hash.startsWith("/cook/"))renderCook(decodeURIComponent(hash.split("/")[2]));
    else if(hash==="/shopping-list")renderShoppingList();
    else if(hash==="/settings")renderSettings();
    else if(hash==="/help")renderHelp();
    else renderDashboard();
  }
  function recipePotCount(recipe) {
    const value=recipe.pot_count;
    const count=typeof value==="string"&&/^\d+$/.test(value.trim())?Number(value):value;
    return Number.isSafeInteger(count)&&count>=0?count:null;
  }
  function renderDashboard() {
    const categories=CookbookSettings.categories(recipes);
    const potCounts=[...new Set(recipes.map(recipePotCount).filter(value=>value!==null))].sort((a,b)=>a-b);
    filter.category=[...new Set(filter.category.map(value=>CookbookSettings.categoryName(value)).filter(value=>categories.includes(value)))];
    filter.pots=filter.pots.filter(value=>potCounts.includes(Number(value)));
    const cuisineColors=Inventory.originColors(recipes);
    const cuisineNames=cuisineOptions(cuisineColors);
    const filterGroups={
      category:{label:"Category",options:categories,matches:(item,value)=>item.category===value},
      time:{label:"Time",options:timeOptions,matches:({recipe},value)=>recipe.cook_time<=Number(value)},
      rating:{label:"Rating",options:["3","4","5"],matches:({recipe},value)=>recipe.rating>=Number(value)},
      cuisine:{label:"Cuisine",options:cuisineNames,matches:(item,value)=>item.cuisineKey===Inventory.originKey(value)},
      meat:{label:"Meat",options:Forms.meatTypes,matches:({recipe},value)=>recipe.meat_type===value},
      pots:{label:"Pot count",options:potCounts.map(String),matches:({potCount},value)=>potCount!==null&&potCount<=Number(value)}
    };
    const activeFilters=Object.keys(filterGroups).filter(key=>filter[key].length);
    const query=filter.search.toLowerCase();
    const searchMatches=recipes.map(recipe=>{
      const cuisine=Inventory.originName(recipe.origin,cuisineNames);
      return {recipe,cuisine,cuisineKey:Inventory.originKey(cuisine),potCount:recipePotCount(recipe),category:CookbookSettings.categoryName(recipe.category)};
    }).filter(({recipe,cuisine,category})=>!query||
      `${recipe.title} ${recipe.origin} ${cuisine} ${dietaryLabels(recipe.meat_type).join(" ")} ${category}`.toLowerCase().includes(query)
    ).map(item=>({
      ...item,
      excludedBy:activeFilters.filter(key=>!filter[key].some(value=>filterGroups[key].matches(item,value)))
    }));
    const filtered=searchMatches.filter(item=>item.excludedBy.length===0);
    const groups=categories.map(category=>({category,items:filtered.filter(item=>item.category===category)})).filter(group=>group.items.length);
    const filterMenus=Object.entries(filterGroups).map(([key,{label,options,matches}])=>{
      const compatible=searchMatches.filter(item=>item.excludedBy.every(group=>group===key));
      const visible=[...new Set([...options,...filter[key]])].filter(value=>
        filter[key].includes(value)||compatible.some(item=>matches(item,value))
      );
      return filterSelect(key,label,visible);
    }).join("");
    app.innerHTML=shell(`<main class="main dashboard-page">
      <header class="dashboard-head">
        <h1 class="dashboard-title"><img src="assets/recipes-title.png" alt="Recipes"></h1>
        ${showAddRecipeAction()?`<button class="button button-primary" id="add-recipe"><span aria-hidden="true">＋</span> Add Recipe</button>`:""}
      </header>
      ${renderManagedCatalogNotice()}
      ${renderManualRecipeDrafts()}
      ${renderPendingReview()}
      <div class="recipe-search">
        <div class="search-toolbar">
          <div class="search"><span class="search-icon" aria-hidden="true">⌕</span><input id="search" class="input" aria-label="Search recipes" placeholder="Search recipes…" value="${Forms.escapeHtml(filter.search)}"></div>
          <div class="filter-actions">
            <button type="button" class="button button-ghost filter-toggle" id="toggle-filters" aria-controls="recipe-filters" aria-expanded="${filtersExpanded}">Filters${activeFilters.length ? ` (${activeFilters.length})` : ""}</button>
            <button type="button" class="button button-ghost filter-reset" id="clear-filters" ${activeFilters.length?"":"disabled"}>Clear filters</button>
          </div>
          <div class="layout-toggle"><button id="grid-layout" class="${layout==="grid"?"active":""}" aria-label="Grid view">▦</button><button id="list-layout" class="${layout==="list"?"active":""}" aria-label="List view">☷</button></div>
        </div>
        <div class="filter-options" id="recipe-filters" role="group" aria-label="Recipe filters" ${filtersExpanded?"":"hidden"}>
          ${filterMenus}
        </div>
      </div>
      ${filtered.length?`<div class="recipe-groups">${groups.map((group,index)=>`<section class="recipe-category-group" aria-labelledby="recipe-category-${index}"><h2 class="recipe-category-heading" id="recipe-category-${index}">${Forms.escapeHtml(group.category)}</h2><div class="recipe-grid ${layout==="list"?"list":""}" id="${index?`recipe-grid-${index}`:"recipe-grid"}">${group.items.map(({recipe,cuisine})=>card(recipe,cuisine,cuisineColors)).join("")}</div></section>`).join("")}</div>`:managedCatalogNotice()&&!recipes.length?"":`<div class="empty-state"><div class="empty-icon" aria-hidden="true">🥣</div><h2>${recipes.length?"No recipes match your search and filters.":canAddRecipe()?"Add your first recipe to get started.":"No recipes have been added yet."}</h2>${canAddRecipe()?'<button class="button button-primary" id="empty-add">Add Recipe</button>':""}</div>`}</main>`);
    bindShell();
    document.getElementById("add-recipe")?.addEventListener("click",()=>location.hash="#/add");
    document.getElementById("empty-add")?.addEventListener("click",()=>location.hash="#/add");
    document.getElementById("search").addEventListener("input",e=>{filter.search=e.target.value;renderDashboard();document.getElementById("search")?.focus();});
    const filterToggle=document.getElementById("toggle-filters");
    filterToggle.addEventListener("click",()=>{
      filtersExpanded=!filtersExpanded;
      filterToggle.setAttribute("aria-expanded",String(filtersExpanded));
      document.getElementById("recipe-filters").hidden=!filtersExpanded;
      if(!filtersExpanded) document.querySelectorAll(".filter-select[open]").forEach(menu=>{menu.open=false;});
    });
    document.querySelectorAll("[data-filter-option]").forEach(input=>input.addEventListener("change",()=>{
      const key=input.dataset.filterOption;
      const value=input.value;
      const scrollTop=input.closest(".filter-menu").scrollTop;
      updateFilterSelection(key,value,input.checked);
      renderDashboard();
      const menu=document.querySelector(`[data-filter="${key}"]`);
      menu.open=true;
      const changedOption=[...menu.querySelectorAll("[data-filter-option]")].find(option=>option.value===value);
      (changedOption||menu.querySelector("summary")).focus({preventScroll:true});
      menu.querySelector(".filter-menu").scrollTop=scrollTop;
    }));
    document.querySelectorAll("[data-clear-filter]").forEach(button=>button.addEventListener("click",()=>{
      const key=button.dataset.clearFilter;
      filter[key]=[];
      renderDashboard();
      const menu=document.querySelector(`[data-filter="${key}"]`);
      menu.open=true;
      menu.querySelector("summary").focus({preventScroll:true});
    }));
    document.getElementById("clear-filters").addEventListener("click",()=>{
      Object.keys(filter).filter(key=>key!=="search").forEach(key=>{filter[key]=[];});
      renderDashboard();
      document.getElementById("toggle-filters").focus();
    });
    document.getElementById("grid-layout").addEventListener("click",()=>{layout="grid";renderDashboard();});
    document.getElementById("list-layout").addEventListener("click",()=>{layout="list";renderDashboard();});
    document.querySelectorAll(".recipe-card").forEach(c=>c.addEventListener("click",()=>location.hash=`#/recipe/${encodeURIComponent(c.dataset.id)}`));
  }
  function updateFilterSelection(key,value,checked) {
    if(thresholdFilters.has(key)) {
      filter[key]=checked?[value]:[];
      return;
    }
    const selected=new Set(filter[key]);
    if(checked) {
      selected.add(value);
      if(key==="meat"&&value==="Vegetarian") selected.add("Vegan");
    } else selected.delete(value);
    filter[key]=[...selected];
  }
  function filterOptionLabel(key,value) {
    if(key==="time") return `Up to ${formatRecipeLength(value,{long:true})}`;
    if(key==="rating") return `At or above ${value} stars`;
    if(key==="pots") return `Up to ${value} ${Number(value)===1?"pot":"pots"}`;
    return value;
  }
  function formatRecipeLength(value,{long=false}={}) {
    const total=typeof value==="string"&&value.trim()?Number(value):value;
    if(!Number.isSafeInteger(total)||total<0) return "";
    const hours=Math.floor(total/60);
    const minutes=total%60;
    const hourLabel=long?(hours===1?"hour":"hours"):"hr";
    const minuteLabel=long?(minutes===1?"minute":"minutes"):"min";
    const parts=[];
    if(hours) parts.push(`${hours} ${hourLabel}`);
    if(minutes||!hours) parts.push(`${minutes} ${minuteLabel}`);
    return parts.join(" ");
  }
  function filterSelect(key,label,options) {
    const selected=filter[key];
    const selectedLabels=selected.map(value=>filterOptionLabel(key,value));
    const summary=`${label} (${selectedLabels.length>1?selectedLabels.length:selectedLabels[0]||"any"})`;
    const title=selectedLabels.length>1?`${label} (${selectedLabels.join(", ")})`:summary;
    const inputType=thresholdFilters.has(key)?"radio":"checkbox";
    const choices=options.map(value=>`<label class="filter-choice">
      <input type="${inputType}" name="filter-${key}" data-filter-option="${key}" value="${Forms.escapeHtml(value)}" ${selected.includes(value)?"checked":""}>
      <span>${Forms.escapeHtml(filterOptionLabel(key,value))}</span>
    </label>`).join("");
    return `<details class="filter-select" data-filter="${key}">
      <summary class="input filter-summary" title="${Forms.escapeHtml(title)}"><span class="filter-summary-text">${Forms.escapeHtml(summary)}</span></summary>
      <div class="filter-menu">
        ${choices?`<fieldset class="filter-choices"><legend class="sr-only">${Forms.escapeHtml(label)}</legend>${choices}</fieldset>`:`<p class="filter-empty">No matching options.</p>`}
        <button type="button" class="filter-clear" data-clear-filter="${key}" ${selected.length?"":"disabled"}>Clear selection</button>
      </div>
    </details>`;
  }
  function recipeArtwork(recipe,fallbackClass,{lazy=false}={}) {
    const source=RecipePhotos.cover(recipe);
    if(source) return `<img src="${Forms.escapeHtml(source)}" alt="${Forms.escapeHtml(recipe.title)}" referrerpolicy="no-referrer"${lazy?' loading="lazy"':""}>`;
    return `<span class="${fallbackClass}">${Forms.escapeHtml(recipe.imageEmoji||"🍽️")}</span>`;
  }
  function dietaryLabels(meatType) { return meatType==="Vegan"?["Vegan","Vegetarian"]:[meatType]; }
  function advancePrepNotice(recipe) {
    if(recipe.advance_prep!==true) return "";
    const note=typeof recipe.advance_prep_note==="string"?recipe.advance_prep_note.trim():"";
    return `<div class="advance-prep-notice" role="note"><strong><span aria-hidden="true">◷</span> Advance prep required</strong><p>${Forms.highlightRecipeText(note||"Some steps need to be done hours or a day before cooking. Check the step sections before starting.")}</p></div>`;
  }
  function card(r, cuisine, cuisineColors) {
    const length=formatRecipeLength(r.cook_time);
    const note=typeof r.advance_prep_note==="string"?r.advance_prep_note.trim():"";
    const badge=r.advance_prep===true?`<span class="advance-prep-badge" title="${Forms.escapeHtml(note||"Prepare some steps hours or a day before cooking.")}"><span aria-hidden="true">◷</span> Advance prep</span>`:"";
    const markers=[
      r.spicy===true?`<span role="img" aria-label="Spicy" title="Spicy">🌶️</span>`:"",
      r.human===true?`<span role="img" aria-label="Human-written or tested" title="Human-written or tested">👤</span>`:""
    ].join("");
    return `<article class="card recipe-card" data-id="${Forms.escapeHtml(r.id)}"><div class="cuisine-strip" style="background:${Forms.escapeHtml(cuisineColors[cuisine]||"#F59E0B")}"></div><div class="card-image">${recipeArtwork(r,"card-placeholder",{lazy:true})}${badge}</div><div class="card-body"><div class="card-title-row"><h3>${Forms.escapeHtml(r.title)}</h3><span class="rating">★ ${Forms.escapeHtml(r.rating)}</span></div><p class="recipe-category-label">${Forms.escapeHtml(CookbookSettings.categoryName(r.category))}</p><div class="card-meta">${length?`<span class="time-mention">${length}</span>`:""}<span class="card-diets">${Forms.escapeHtml(r.meat_type)}</span>${markers?`<span class="recipe-card-markers">${markers}</span>`:""}</div></div></article>`;
  }
  function detailStep(step,index,instruction,componentNotes) {
    const number=index+1;
    const total=Forms.stepDurationSeconds(step);
    const minutes=Math.floor(total/60);
    const seconds=total%60;
    const time=[minutes?`${minutes} min`:"",seconds?`${seconds} sec`:""].filter(Boolean).join(" ");
    const duration=time?` <span class="recipe-step-duration">${time}</span>`:"";
    return `<div class="step-item" id="recipe-step-${number}"><div class="step-number">${number}</div><div><strong class="recipe-step-instruction cook-step-instruction">${instruction}</strong>${duration}${componentNotes}</div></div>`;
  }
  function detailIngredient(ingredient,index,system,scale,steps) {
    const name=Forms.escapeHtml(ingredient.name);
    const label=steps?.length
      ? `<button type="button" class="ingredient-step-toggle" aria-pressed="false" aria-controls="${steps.map(number=>`recipe-step-${number}`).join(" ")}" aria-label="${name}, ${steps.length===1?"step":"steps"} ${steps.join(", ")}">${name}</button>`
      : `<span>${name}</span>`;
    const prep=ingredient.prep ? `<small class="ingredient-prep">${Forms.highlightRecipeText(ingredient.prep)}</small>` : "";
    return `<div class="ingredient-row">
      <div class="ingredient-description">${label}${prep}</div>
      <div class="ingredient-details">
        <div class="ingredient-quantities">
          <strong class="ingredient-amount" data-ingredient-index="${index}">${Forms.escapeHtml(RecipeUnits.formatRecipeQuantity(ingredient.quantity,system,scale,ingredient))}</strong>
        </div>
      </div>
    </div>`;
  }
  function ingredientRows(recipe,system,scale,ingredientSteps=new Map()) {
    const groups=new Map();
    const ingredients=Array.isArray(recipe.ingredients)?recipe.ingredients:[];
    ingredients.forEach((ingredient,index)=>{
      const section=Forms.sectionName(ingredient.section);
      const row=detailIngredient(ingredient,index,system,scale,ingredientSteps.get(ingredient));
      groups.set(section,(groups.get(section)||"")+row);
    });
    const hasSections=[...groups.keys()].some(Boolean);
    return [...groups].map(([title,rows])=>{
      return hasSections?`<section class="recipe-ingredient-section"><h3>${Forms.escapeHtml(title||"Other ingredients")}</h3>${rows}</section>`:rows;
    }).join("");
  }
  function detailSteps(recipe) {
    const ingredients=Array.isArray(recipe.ingredients)?recipe.ingredients:[];
    const permanent=Forms.permanentIngredients();
    const ingredientSteps=new Map();
    const groups=Forms.sectionGroups(recipe.steps);
    const components=Forms.preparedComponents(recipe.steps);
    const hasSections=groups.some(group=>group.title);
    const html=groups.map(group=>{
      const rows=group.items.map(({item,index})=>{
        const linked=Forms.stepIngredients(item,ingredients);
        const prepared=Forms.stepPreparedInputs(item,components,index);
        const output=Forms.stepOutput(item,components,index);
        const action=Forms.stepInstruction(item,[...linked,...prepared],{expandShortActions:true});
        const knownLinks=new Set(linked.map(({ingredient})=>ingredient).filter(Boolean));
        const preparedMentions=output?[...prepared,output]:prepared;
        const used=Forms.mentionedIngredients(action,ingredients,knownLinks,preparedMentions);
        for(const ingredient of used) {
          if(!ingredientSteps.has(ingredient)) ingredientSteps.set(ingredient,[]);
          ingredientSteps.get(ingredient).push(index+1);
        }
        const mentions=[...ingredients,...linked.filter(({ingredient})=>!ingredient),...preparedMentions];
        const componentNotes=[
          ...prepared.map(({name,stepNumber})=>`Uses <strong>${Forms.escapeHtml(name)}</strong> from step ${stepNumber}`),
          ...(output?[`Makes <strong>${Forms.escapeHtml(output.name)}</strong>`]:[])
        ].map(note=>`<p class="step-component-note">${note}</p>`).join("");
        return detailStep(item,index,Forms.highlightIngredients(action,mentions,permanent),componentNotes);
      }).join("");
      return hasSections?`<section class="recipe-step-section"><h3>${Forms.escapeHtml(group.title||"Other steps")}</h3>${rows}</section>`:rows;
    }).join("");
    return {html,ingredientSteps};
  }
  function unitSwapLabel(recipe) {
    const target=RecipeUnits.recipeSwapTarget(recipe);
    return target==="metric" ? "Show metric units" : target==="imperial" ? "Show imperial units" : "Show original units";
  }
  function renderIngredientCard(recipe,ingredientSteps,locked=false) {
    const settings=Inventory.getSettings();
    const alternate=RecipeUnits.recipeSwapTarget(recipe);
    const system=RecipeUnits.recipeSystem(recipe);
    const servings=RecipeUnits.recipeServings(recipe,settings);
    const scale=RecipeUnits.servingScale(recipe,settings);
    const note=recipeQuantityNote(servings,scale,system);
    const rows=ingredientRows(recipe,system,scale,ingredientSteps);
    return `<div class="card ingredients-card">
      <div class="ingredients-heading">
        <div class="ingredients-title-row">
          <h2>Ingredients</h2>
          <button type="button" class="button button-ghost" id="add-shopping-list" aria-live="polite" ${locked?"disabled":""}>Add to shopping list</button>
        </div>
        <div class="recipe-quantity-controls">
          ${servings?`<label class="recipe-units-control">Servings
            <input id="recipe-target-servings" class="input recipe-servings-input" type="number" min="1" step="1" value="${servings}" aria-describedby="recipe-units-note">
          </label>
          <button type="button" class="button button-ghost recipe-servings-reset" id="reset-recipe-servings" ${RecipeUnits.servingOverride(recipe.id,settings)?"":"hidden"}>Reset servings</button>`:""}
          ${alternate?`<button type="button" class="button button-ghost recipe-unit-swap" id="recipe-unit-swap" aria-describedby="recipe-units-note">${unitSwapLabel(recipe)}</button>`:""}
        </div>
      </div>
      <p class="small recipe-units-note" id="recipe-units-note" ${note?"":"hidden"}>${note}</p>
      <div id="recipe-ingredient-list">${rows}</div>
    </div>`;
  }
  function recipeQuantityNote(servings,scale,system) {
    const notes=[];
    if(!servings) notes.push("Set the recipe’s serving count in Edit to scale quantities.");
    if(scale!==1) notes.push("Recognized amounts are scaled. Other amounts and directions stay as written.");
    if(system!=="original") notes.push("Converted amounts are approximate.");
    return notes.join(" ");
  }
  function bindRecipeUnits(recipe) {
    const swap=document.getElementById("recipe-unit-swap");
    const servingInput=document.getElementById("recipe-target-servings");
    const resetServings=document.getElementById("reset-recipe-servings");
    const note=document.getElementById("recipe-units-note");
    const ingredientList=document.getElementById("recipe-ingredient-list");
    const shoppingButton=document.getElementById("add-shopping-list");
    const amounts=ingredientList.querySelectorAll("[data-ingredient-index]");
    function updateAmounts() {
      const settings=Inventory.getSettings();
      const system=RecipeUnits.recipeSystem(recipe);
      const scale=RecipeUnits.servingScale(recipe,settings);
      const servings=RecipeUnits.recipeServings(recipe,settings);
      note.textContent=recipeQuantityNote(servings,scale,system);
      note.hidden=!note.textContent;
      if(swap) swap.textContent=unitSwapLabel(recipe);
      if(servingInput) {
        servingInput.value=servings;
        resetServings.hidden=!RecipeUnits.servingOverride(recipe.id,settings);
      }
      amounts.forEach(amount=>{
        const ingredient=recipe.ingredients[Number(amount.dataset.ingredientIndex)];
        amount.textContent=RecipeUnits.formatRecipeQuantity(ingredient.quantity,system,scale,ingredient);
      });
      syncShoppingButton(shoppingButton,ShoppingList.hasRecipe(recipe,servings));
    }
    swap?.addEventListener("click",()=>{
      RecipeUnits.swapSystem(recipe);
      updateAmounts();
    });
    function saveServings(value) {
      try { RecipeUnits.saveServingOverride(recipe.id,value); }
      catch { toast("Could not save servings."); }
      updateAmounts();
    }
    servingInput?.addEventListener("change",()=>{
      if(!servingInput.reportValidity()) return;
      if(servingInput.value&&!RecipeUnits.servingCount(servingInput.value)) {
        toast("Enter a whole number above zero.");
        return;
      }
      saveServings(servingInput.value);
    });
    resetServings?.addEventListener("click",()=>{
      saveServings(null);
      servingInput.focus();
    });
    syncShoppingButton(shoppingButton,ShoppingList.hasRecipe(recipe));
  }
  function bindIngredientSteps() {
    const buttons=document.querySelectorAll(".ingredient-step-toggle");
    const steps=document.querySelectorAll(".steps-card .step-item");
    let selected=null,hovered=null,focused=null;
    function updateHighlights() {
      const preview=(hovered||focused)?.getAttribute("aria-controls").split(" ")||[];
      const selection=selected?.getAttribute("aria-controls").split(" ")||[];
      steps.forEach(step=>{
        step.classList.toggle("is-ingredient-preview",preview.includes(step.id));
        step.classList.toggle("is-ingredient-selected",selection.includes(step.id));
      });
    }
    buttons.forEach(button=>{
      button.addEventListener("pointerenter",event=>{
        if(event.pointerType!=="mouse") return;
        hovered=button;
        updateHighlights();
      });
      button.addEventListener("pointerleave",()=>{
        if(hovered!==button) return;
        hovered=null;
        updateHighlights();
      });
      button.addEventListener("focus",()=>{
        if(!button.matches(":focus-visible")) return;
        focused=button;
        updateHighlights();
      });
      button.addEventListener("blur",()=>{
        if(focused!==button) return;
        focused=null;
        updateHighlights();
      });
      button.addEventListener("click",()=>{
        selected?.setAttribute("aria-pressed","false");
        selected=selected===button?null:button;
        selected?.setAttribute("aria-pressed","true");
        updateHighlights();
      });
    });
  }
  function syncShoppingButton(button,added) {
    button.innerHTML=added?'Added <span aria-hidden="true">✓</span>':"Add to shopping list";
    button.classList.toggle("is-added",added);
    button.title=added?"Open shopping list":"Add to shopping list";
    button.setAttribute("aria-label",added?"Added to shopping list. Open shopping list":"Add to shopping list");
  }
  function recipeRatingValue(recipe) {
    const rating=Number(recipe.rating);
    return Number.isInteger(rating)&&rating>=1&&rating<=5 ? String(rating) : "";
  }
  function renderRecipeRating(recipe,locked=false) {
    const current=Number(recipeRatingValue(recipe));
    const busy=pendingRatings.has(recipe.id);
    return `<div class="recipe-rating-control" id="recipe-rating" role="radiogroup" aria-label="Recipe rating" aria-busy="${busy}" data-recipe-id="${Forms.escapeHtml(recipe.id)}">
      ${[1,2,3,4,5].map(rating=>`<button type="button" class="recipe-rating-star" role="radio" data-rating="${rating}" data-filled="${rating<=current}" aria-checked="${rating===current}" aria-label="Rate ${rating} out of 5 stars" title="Rate ${rating} out of 5 stars" tabindex="${rating===(current||1)?0:-1}" ${busy||locked?"disabled":""}>${rating<=current?"★":"☆"}</button>`).join("")}
      <span class="sr-only" id="recipe-rating-status" aria-live="polite">${busy?"Saving rating…":current?`${current} out of 5 stars`:"Not rated"}</span>
    </div>`;
  }
  function setRatingControls(recipe, busy) {
    const group=document.getElementById("recipe-rating");
    if(group?.dataset.recipeId!==recipe.id) return;
    const current=Number(recipeRatingValue(recipe));
    group.setAttribute("aria-busy",String(busy));
    group.querySelectorAll("[data-rating]").forEach(button=>{
      const rating=Number(button.dataset.rating);
      button.dataset.filled=String(rating<=current);
      button.textContent=rating<=current?"★":"☆";
      button.setAttribute("aria-checked",String(rating===current));
      button.tabIndex=rating===(current||1)?0:-1;
      button.disabled=busy||!canRateRecipe(recipe);
    });
    document.getElementById("recipe-rating-status").textContent=busy?"Saving rating…":current?`${current} out of 5 stars`:"Not rated";
    const edit=document.getElementById("edit-detail");
    if(edit) edit.disabled=busy;
  }
  function bindRecipeRating(id) {
    const group=document.getElementById("recipe-rating");
    const buttons=[...group.querySelectorAll("[data-rating]")];
    async function rate(rating,button) {
      const recipe=recipes.find(item=>item.id===id);
      if(!recipe||!canRateRecipe(recipe)) return;
      if(managedDrive()&&driveSessionExpired()) { toast(sessionExpiredMessage()); return; }
      if(pendingRatings.has(id)||rating<1||rating>5||!Number.isInteger(rating)||String(rating)===recipeRatingValue(recipe)) return;
      if(pendingRecipeChange===id||manualRecipeDrafts.has(id)) { toast("Finish saving the recipe before rating it."); return; }
      if(connectingDrive) { toast("Wait for Google Drive to finish connecting, then try again."); return; }
      if(refreshingApp) return;
      const restoreFocus=document.activeElement===button;
      pendingRatings.add(id);
      setRatingControls({...recipe,rating},true);
      let updated=recipe;
      try {
        updated=await RecipeService.rate(id,rating);
        recipes=recipes.map(item=>item.id===id ? updated : item);
        toast("Rating saved.");
        if(!location.hash||location.hash==="#/") {
          const searchFocused=document.activeElement?.id==="search";
          renderDashboard();
          if(searchFocused) document.getElementById("search").focus();
        }
      } catch(error) {
        if(error.recipeSaved&&error.savedRecipe&&error.reason!=="driveSessionChanged") {
          updated=error.savedRecipe;
          recipes=recipes.map(item=>item.id===id ? updated : item);
          toast("Rating saved to Google Drive, but the browser copy could not be updated. Reload the cookbook.");
        } else toast(error.reason==="driveSessionChanged"?error.message:driveConnected ? `Could not save your rating. ${driveErrorMessage(error)}` : "Could not save your rating. Try again.");
        void reconcileContributorError(error);
      } finally {
        pendingRatings.delete(id);
        setRatingControls(recipes.find(item=>item.id===id)||updated,false);
        if(restoreFocus&&button.isConnected&&document.activeElement===document.body) button.focus();
      }
    }
    buttons.forEach(button=>{
      button.addEventListener("click",()=>rate(Number(button.dataset.rating),button));
      button.addEventListener("keydown",event=>{
        const key=event.key;
        if(!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown","Home","End"].includes(key)) return;
        event.preventDefault();
        if(pendingRatings.has(id)||button.disabled) return;
        const index=Number(button.dataset.rating)-1;
        const next=key==="Home"?0:key==="End"?4:(index+(["ArrowRight","ArrowUp"].includes(key)?1:4))%5;
        buttons[next].focus();
        void rate(next+1,buttons[next]);
      });
    });
  }
  function renderManualRecipeDrafts() {
    if(!manualRecipeDrafts.size) return "";
    return `<section class="recipe-save-status recipe-save-drafts" aria-labelledby="recipe-save-drafts-heading">
      <h2 id="recipe-save-drafts-heading">Recipe drafts</h2>
      <ul>${[...manualRecipeDrafts].map(([id,{recipe,error}])=>`<li><a href="#/recipe/${encodeURIComponent(id)}">${Forms.escapeHtml(recipe.title)}</a> <span>${error?"Save needs attention":"Saving…"}</span></li>`).join("")}</ul>
    </section>`;
  }
  function renderPendingReview() {
    if(!appsScriptDrive()||!driveConnected) return "";
    const pending=recipes.filter(recipe=>recipe.pending===true);
    if(!pending.length) return "";
    return `<section class="card recipe-save-status recipe-save-drafts" aria-labelledby="pending-review-heading">
      <h2 id="pending-review-heading">Pending review</h2>
      <ul>${pending.map(recipe=>`<li><a href="#/recipe/${encodeURIComponent(recipe.id)}">${Forms.escapeHtml(recipe.title)}</a></li>`).join("")}</ul>
    </section>`;
  }
  function renderDetail(id) {
    const saved=recipes.find(x=>x.id===id);
    const draft=manualRecipeDrafts.get(id);
    const r=draft?.recipe||saved;
    if(!r){renderMissingRecipe();return;}
    const canModify=saved?canModifyRecipe(saved):Boolean(draft&&canAddRecipe());
    const locked=Boolean(draft);
    const pendingReview=appsScriptDrive()&&saved?.pending===true;
    const canPublish=pendingReview&&!locked&&RecipeService.canManageCookbook()&&typeof saved.pendingRevision==="string";
    const cuisineColors=Inventory.originColors(recipes);
    const cuisine=Inventory.originName(r.origin,Object.keys(cuisineColors));
    const potCount=recipePotCount(r);
    const length=formatRecipeLength(r.cook_time);
    const photo=RecipePhotos.cover(r);
    const steps=detailSteps(r);
    app.innerHTML=shell(`<main class="main recipe-detail-page">
      <div class="detail-header">
        <button class="button button-ghost recipe-back" id="back-detail" aria-label="Back to recipes">
          <span aria-hidden="true">←</span><span class="recipe-back-label">Recipes</span>
        </button>
        <div class="detail-actions">
          ${canPublish?`<button type="button" class="button button-primary" id="publish-recipe" ${pendingRecipeChange===id?"disabled":""}>Publish recipe</button>`:""}
          <button class="button button-ghost" id="edit-detail" ${pendingRatings.has(id)||pendingRecipeChange===id||!canModify?"hidden":""}>${draft?.error?"Edit draft":"Edit"}</button>
        </div>
      </div>
      ${draft?draft.error?`<section class="recipe-save-status" data-state="error" aria-label="Recipe draft">
        <p role="alert">${Forms.escapeHtml(draft.error)}</p>
        <p>Your submitted draft is available here, including its photos.</p>
        <button type="button" class="button button-ghost" id="discard-recipe-draft">Discard draft</button>
      </section>`:`<p class="recipe-save-status" id="recipe-save-pending" role="status">Saving recipe…</p>`:""}
      ${pendingReview?'<p class="recipe-save-status" role="status">Pending review. Visitors will see this version after it is approved and published.</p>':""}
      <header class="card recipe-overview ${photo?"with-photo":""}">
        <div class="recipe-summary">
          ${photo?"":`<span class="recipe-mark" aria-hidden="true">${Forms.escapeHtml(r.imageEmoji||"🍽️")}</span>`}
          <div class="recipe-summary-text">
            <h1>${Forms.escapeHtml(r.title)}</h1>
            <div class="recipe-facts">
              <span class="tag">${Forms.escapeHtml(CookbookSettings.categoryName(r.category))}</span>
              ${length?`<span class="tag time-mention">${length}</span>`:""}
              <span class="tag" style="border-left:4px solid ${Forms.escapeHtml(cuisineColors[cuisine]||"#F59E0B")}">${Forms.escapeHtml(cuisine)}</span>
              <span class="tag">${Forms.escapeHtml(r.meat_type)}</span>
              ${potCount===null?"":`<span class="tag">${potCount} ${potCount===1?"pot":"pots"}</span>`}
              ${renderRecipeRating(r,locked||!canRateRecipe(r))}
            </div>
            ${advancePrepNotice(r)}
          </div>
        </div>
        <div class="recipe-cook-action">
          <button class="button button-primary recipe-cook-button" id="cook-detail" ${locked?"disabled":""}>Start cooking</button>
        </div>
        ${photo?`<div class="gallery">${recipeArtwork(r,"recipe-mark")}</div>`:""}
      </header>
      <div class="recipe-detail-content${steps.html?"":" prep-only"}">
        ${renderIngredientCard(r,steps.ingredientSteps,locked)}
        ${steps.html?`<section class="card steps-card">
          <h2>Steps</h2>
          ${steps.html}
        </section>`:""}
      </div>
    </main>`);
    bindShell();
    bindRecipeRating(id);
    document.getElementById("publish-recipe")?.addEventListener("click",event=>void publishReviewedRecipe(saved,event.currentTarget));
    bindRecipeUnits(r);
    bindIngredientSteps();
    document.getElementById("add-shopping-list").addEventListener("click",event=>{
      if(locked) return;
      try {
        if(ShoppingList.hasRecipe(r)) { navigate("#/shopping-list"); return; }
        ShoppingList.setRecipe(r,RecipeUnits.recipeServings(r));
        syncShoppingButton(event.currentTarget,true);
      } catch { toast("Could not save your shopping list in this browser."); }
    });
    document.getElementById("back-detail").addEventListener("click",()=>location.hash="#/");
    document.getElementById("edit-detail").addEventListener("click",()=>location.hash=`#/recipe/${encodeURIComponent(id)}/edit`);
    document.getElementById("discard-recipe-draft")?.addEventListener("click",()=>{
      if(!confirm("Discard this recipe draft?")) return;
      manualRecipeDrafts.delete(id);
      syncDraftWarning();
      if(saved) route();
      else location.hash="#/";
    });
    const cookButton=document.getElementById("cook-detail");
    cookButton.addEventListener("click",()=>{
      if(locked) return;
      history.pushState({fromRecipeDetail:id},"",`#/cook/${encodeURIComponent(id)}`);
      route();
    });
    const stickyTop=document.querySelector(".navbar").offsetHeight+document.querySelector(".detail-header").offsetHeight;
    if("IntersectionObserver" in window) {
      cookActionObserver=new IntersectionObserver(([entry])=>{
        cookButton.classList.toggle("is-docked",entry.boundingClientRect.top<(entry.rootBounds?.top??stickyTop));
      },{rootMargin:`-${stickyTop}px 0px 0px 0px`,threshold:1});
      cookActionObserver.observe(cookButton.parentElement);
    }
  }
  async function publishReviewedRecipe(recipe,button) {
    if(pendingRecipeChange!==null||savingSettings||pendingRatings.has(recipe.id)) return;
    if(driveSessionExpired()) { toast(sessionExpiredMessage()); return; }
    if(!confirm(`Publish “${recipe.title}” to the public cookbook?`)) return;
    pendingRecipeChange=recipe.id;
    button.disabled=true;
    try {
      const published=await RecipeService.publishRecipe(recipe);
      rememberSavedRecipe(published);
      toast(published.publicationQueued?"Recipe approved. The public cookbook will update after the Pages build.":"Recipe approved. The public cookbook will update when it is next published.");
    } catch(error) {
      toast(`Could not publish the recipe. ${driveErrorMessage(error)}`);
      void reconcileContributorError(error);
      if(driveErrorStatus(error)===409) {
        try { recipes=await RecipeService.list(); }
        catch { toast("Reload the cookbook to see the latest draft."); }
      }
    } finally {
      pendingRecipeChange=null;
      if(button.isConnected) { button.disabled=false; route(); }
      else refreshDashboardIfVisible();
    }
  }
  function renderEditor(recipe,draft) {
    const cuisineNames=cuisineOptions(Inventory.originColors(recipes));
    const canMarkHuman=RecipeService.canManageCookbook();
    const savedRecipe=recipes.find(item=>item.id===recipe.id)??null;
    if(draft) recipe={...recipe,spicy:recipe.spicy??savedRecipe?.spicy,human:recipe.human??savedRecipe?.human};
    app.innerHTML=shell(`<main class="main recipe-editor-page">
      <header class="recipe-editor-header">
        <div class="recipe-editor-heading">
          <h1>${draft?"Edit recipe draft":"Edit Recipe"}</h1>
          ${draft?"":`<button type="button" class="icon-button" id="delete-recipe" aria-label="Delete recipe" title="Delete recipe" style="color:var(--danger)">
            <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
              <path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5"/>
            </svg>
          </button>`}
        </div>
        ${Forms.renderEditorActions()}
      </header>
      ${draft?.error?`<p class="recipe-save-status" data-state="error">${Forms.escapeHtml(draft.error)}</p>`:""}
      ${Forms.renderEditor(recipe,cuisineNames,{canMarkHuman})}
    </main>`);
    bindShell();
    const form=document.getElementById("recipe-form");
    const isDirty=Forms.bindEditor(recipe,{
      canMarkHuman,
      ...(draft?{savedRecipe}:{}),
      onCancel:()=>navigate(`#/recipe/${encodeURIComponent(recipe.id)}`),
      onSave:(out,isCurrent,editingId)=>saveManualRecipe(out,form,{
        isCurrent,editingId:draft?draft.editingId:editingId,recoveryId:draft?recipe.id:undefined
      }),
      onDraftStateChange:syncDraftWarning
    });
    watchDraft(isDirty);
    if(!draft) bindRecipeDelete(recipe,form,isDirty);
  }
  function bindRecipeDelete(recipe,form,isDirty) {
    const button=document.getElementById("delete-recipe");
    const editor=form.closest(".recipe-editor-page");
    const saveButton=editor.querySelector("[data-save-recipe]");
    const withdrawing=appsScriptDrive()&&recipe.pending===true;
    if(withdrawing) {
      button.setAttribute("aria-label","Withdraw draft");
      button.title="Withdraw draft";
    }
    button.addEventListener("click",async()=>{
      if(!canModifyRecipe(recipe)) {
        toast(editPermissionMessage());
        return;
      }
      if(editor.inert || saveButton.disabled) return;
      if(pendingRecipeChange!==null||savingSettings||pendingRatings.has(recipe.id)) {
        toast("Wait for the current save to finish, then delete the recipe.");
        return;
      }
      if(connectingDrive) { toast("Wait for Google Drive to finish connecting, then try again."); return; }
      if(driveSessionExpired()) { toast(sessionExpiredMessage()); return; }
      const warnings=[withdrawing?`Withdraw the draft for “${recipe.title}”?`:`Are you sure you want to delete “${recipe.title}”?`];
      if(driveConnected&&!withdrawing) warnings.push("This removes the recipe from the shared Google Drive collection.");
      if(isDirty()) warnings.push("Your unsaved changes will also be lost.");
      if(!confirm(warnings.join("\n\n"))) return;
      const startHash=location.hash;
      pendingRecipeChange=recipe.id;
      editor.inert=true;
      let restored;
      try { restored=await RecipeService.remove(recipe.id); }
      catch(error) {
        editor.inert=false;
        if(button.isConnected) button.focus();
        toast(`${withdrawing?"Could not withdraw the draft.":"Could not delete the recipe."} ${driveErrorMessage(error)}`);
        void reconcileContributorError(error);
        return;
      } finally {
        pendingRecipeChange=null;
      }
      if(restored) rememberSavedRecipe(restored);
      else {
        if(!withdrawing) {
          try { Inventory.removeCookedRecipe(recipe.id); }
          catch { toast("Recipe deleted, but cooking history could not be updated."); }
        }
        recipes=recipes.filter(item=>item.id!==recipe.id);
      }
      toast(withdrawing?"Draft withdrawn.":"Recipe deleted");
      if(editor.isConnected&&location.hash===startHash) {
        watchDraft();
        location.hash="#/";
      } else refreshDashboardIfVisible();
    });
  }
  function addGoogleButtonLabel() {
    if(connectingDrive||managedAuthorization) return driveButtonLabel();
    return "Continue with Google";
  }
  function renderAddRecipeAccess() {
    const reader=appsScriptReader()||(driveConnected&&managedAuthorization?.actor.role==="reader");
    app.innerHTML=shell(`<main class="main recipe-editor-page add-recipe-page">
      <header class="recipe-editor-header"><h1>Add Recipe</h1></header>
      <section class="card recipe-save-status">
        <p>${readOnlyCatalog()?"Recipe contributions are currently unavailable.":appsScriptDrive()?(reader?"Ask a cookbook contributor to invite you before you can add a recipe.":"Sign in with Google. You need an invitation before you can contribute."):(reader?"Your account has read-only access. Ask a cookbook admin for contributor access.":"Sign in with an approved Google account to add a recipe.")}</p>
        ${reader||readOnlyCatalog()?"":`<button type="button" class="button button-primary" id="add-google-auth" ${signInBusy()?"disabled":""}>${addGoogleButtonLabel()}</button>`}
        <a class="button button-ghost" href="#/">Back to recipes</a>
      </section>
    </main>`);
    bindShell();
    document.getElementById("add-google-auth")?.addEventListener("click",connectDrive);
  }
  function renderInvite(secret) {
    const available=appsScriptDrive()&&!readOnlyCatalog();
    const valid=available&&inviteSecret.test(secret);
    const authorization=managedAuthorization;
    app.innerHTML=shell(`<main class="main recipe-editor-page">
      <header class="recipe-editor-header"><h1>Cookbook invitation</h1></header>
      <section class="card recipe-save-status">
        ${!valid?`<p>${available?"This invitation link is incomplete. Ask the contributor to share the full link again.":"Recipe contributions are currently unavailable."}</p>`:
          authorization?`<p>Accept this invitation with <strong>${Forms.escapeHtml(authorization.actor.email)}</strong>. If the invitation went to a different address, sign out and choose that Google account.</p>
            <button type="button" class="button button-primary" id="accept-invite" ${signInBusy()?"disabled":""}>Accept invitation</button>`:
            `<p>Sign in with the Google account that matches the email address on the invitation.</p>
            <button type="button" class="button button-primary" id="invite-sign-in" ${signInBusy()?"disabled":""}>Continue with Google</button>`}
        <a class="button button-ghost" href="#/">Back to recipes</a>
        <p id="invite-status" role="status" aria-live="polite"></p>
      </section>
    </main>`);
    bindShell();
    document.getElementById("invite-sign-in")?.addEventListener("click",connectDrive);
    document.getElementById("accept-invite")?.addEventListener("click",async event=>{
      const button=event.currentTarget;
      const status=document.getElementById("invite-status");
      button.disabled=true;
      status.textContent="Accepting invitation…";
      try {
        const authorized=await CookbookConnection.contributorIdentity("acceptInvite",authorization,{invitation:secret});
        if(managedAuthorization?.token!==authorization.token) return;
        managedAuthorization=authorized;
        if(button.isConnected) history.replaceState(history.state,"","#/");
        toast("Invitation accepted. You can now submit recipes.");
        await connectManagedOnLoad(null,{verified:true});
      } catch(error) {
        if(!button.isConnected) return;
        if(driveErrorStatus(error)===401) {
          toast(error.message);
          await expireManagedConnection(authorization.token);
        } else status.textContent=error.message;
      } finally {
        if(button.isConnected) button.disabled=false;
      }
    });
  }
  function renderAddRecipe(initialTab) {
    const cuisineNames=cuisineOptions(Inventory.originColors(recipes));
    const canMarkHuman=RecipeService.canManageCookbook();
    app.innerHTML=shell(`<main class="main recipe-editor-page add-recipe-page">
      <header class="recipe-editor-header"><h1>Add Recipe</h1>${Forms.renderEditorActions()}</header>
      <div class="add-recipe-tabs" role="tablist" aria-label="Ways to add a recipe">
        <button type="button" class="add-recipe-tab" id="recipe-manual-tab" role="tab" aria-controls="recipe-manual-panel">Enter manually</button>
        <button type="button" class="add-recipe-tab" id="recipe-import-tab" role="tab" aria-controls="recipe-import-panel">Import</button>
      </div>
      <div id="recipe-manual-panel" role="tabpanel" aria-labelledby="recipe-manual-tab">${Forms.renderEditor(null,cuisineNames,{canMarkHuman})}</div>
      <div id="recipe-import-panel" role="tabpanel" aria-labelledby="recipe-import-tab">${RecipeImport.render()}</div>
    </main>`);
    bindShell();
    const tabs=[document.getElementById("recipe-manual-tab"),document.getElementById("recipe-import-tab")];
    const panels=tabs.map(tab=>document.getElementById(tab.getAttribute("aria-controls")));
    const editorActions=document.getElementById("recipe-editor-actions");
    const manualForm=document.getElementById("recipe-form");
    const importForm=document.getElementById("import-recipe-form");

    function selectTab(index) {
      editorActions.hidden=index!==0;
      tabs.forEach((tab,i)=>{
        const selected=i===index;
        tab.setAttribute("aria-selected",String(selected));
        tab.tabIndex=selected?0:-1;
        panels[i].hidden=!selected;
      });
      renderedHash=index===0 ? "#/add" : "#/add/import";
      if (location.hash!==renderedHash) history.replaceState(history.state,"",renderedHash);
    }

    const manualDirty=Forms.bindEditor(null,{
      canMarkHuman,
      onCancel:()=>navigate("#/"),
      onSave:(recipe,isCurrent,editingId)=>saveManualRecipe(recipe,manualForm,{
        isCurrent:()=>isCurrent()&&!panels[0].hidden&&!importDirty(),editingId
      }),
      onDraftStateChange:syncDraftWarning
    });
    const importDirty=RecipeImport.bind(
      (recipe,isCurrent,editingId)=>saveAndOpen(recipe,"Recipe imported",importForm,{
        isCurrent:()=>isCurrent()&&!panels[1].hidden&&!manualDirty(),editingId
      }),
      toast,syncDraftWarning
    );
    watchDraft(()=>manualDirty() || importDirty());

    tabs.forEach((tab,i)=>{
      tab.addEventListener("click",()=>selectTab(i));
      tab.addEventListener("keydown",event=>{
        const next={ArrowLeft:1-i,ArrowRight:1-i,Home:0,End:1}[event.key];
        if (next===undefined) return;
        event.preventDefault();
        selectTab(next);
        tabs[next].focus();
      });
    });
    selectTab(initialTab==="import"?1:0);
  }
  function renderShoppingList() {
    app.innerHTML=shell(ShoppingList.render(recipes));
    bindShell();
    ShoppingList.bind(recipes,{toast});
  }
  function renderHelp() {
    app.innerHTML=shell(`<main class="main help-page">
      <h1>Help</h1>
      <section class="card help-card" aria-labelledby="help-overview">
        <h2 id="help-overview">Using the cookbook</h2>
        <p>Find a recipe on Home and open it to adjust servings, start cooking, or add its ingredients to your shopping list. Change your preferred units or default servings in Settings.</p>
        ${readOnlyCatalog()?"<p>Recipes are open to everyone. Recipe contributions are currently unavailable.</p>":appsScriptDrive()?"<p>Open an invitation from a cookbook contributor and sign in with Google to join. A cookbook administrator reviews submissions before visitors can see them.</p>":managedDrive()?"<p>Choose <strong>Add Recipe</strong> and sign in with Google to contribute. Approved contributors can add recipes and edit their own.</p>":"<p>Choose <strong>Connect Drive</strong> before saving a recipe to share it with your cookbook. Recipes saved while disconnected stay in this browser.</p>"}
      </section>
      ${readOnlyCatalog()?"":`<section class="card help-card" aria-labelledby="help-manual">
        <h2 id="help-manual">Add a recipe manually</h2>
        <ol>
          <li>On Home, select <strong>Add Recipe</strong> and choose <strong>Enter manually</strong>.</li>
          <li>Enter the recipe name, cuisine, category, meat type, cook time, and pot or pan count. Add the original number of servings if you want to scale quantities later. Select <strong>Spicy</strong> to show a chilli on the recipe card. For work that needs to happen ahead of time, select <strong>Requires advance prep</strong> and optionally add a timing note.</li>
          <li>Enter each ingredient with its quantity and unit, such as <em>200 g</em>. Use <strong>Add ingredient</strong> for more rows. Add a prep note such as <em>finely chopped</em> to show it in the opening cooking checklist. Give adjacent ingredients the same optional section title to group them.</li>
          <li>Write each step in order, including any heat levels or temperatures in the instructions. Use <strong>Choose ingredients</strong> to link ingredients, and set a timer in minutes and seconds as needed. Use <strong>Add step</strong> for more rows and optional section titles such as <em>Day before</em> or <em>Cooking</em> to group them.</li>
          <li>When a step makes something you use later, such as a sauce, name it in <strong>Prepares (optional)</strong>. In a later step, pick it from <strong>Prepared in earlier steps</strong> under <strong>Choose ingredients</strong>.</li>
          <li>In <strong>Photos</strong>, you can choose image files, paste an image, or add an image URL. Select <strong>Save Recipe</strong> to save and open the recipe.</li>
        </ol>
        <a class="button button-ghost" href="#/add">Enter a recipe manually</a>
      </section>
      <section class="card help-card" aria-labelledby="help-import">
        <h2 id="help-import">Import a recipe with AI</h2>
        <ol>
          <li>On Home, select <strong>Add Recipe</strong>, open <strong>Import</strong>, and select <strong>Copy prompt</strong>. If clipboard access is unavailable, copy the selected text and choose <strong>I’ve copied the prompt</strong>.</li>
          <li>Paste the prompt into your AI tool and include the source recipe as a website link, pasted text, or attached photos. Send it and copy the complete JSON from the reply.</li>
          <li>Return to the cookbook and select <strong>Paste output</strong>. You can also choose <strong>Paste manually or upload a file</strong> to paste into the <strong>Recipe JSON</strong> box or select a <code>.json</code> file. If you already have JSON, select <strong>I already have JSON</strong> to go straight to this form.</li>
          <li>Check the ingredient amounts, servings, and cooking times against your source. Add recipe photos in the import form if you want them on the saved recipe, then select <strong>Import recipe</strong>. If the importer flags a problem, correct the JSON or ask the AI tool for a corrected version and try again.</li>
        </ol>
        <a class="button button-ghost" href="#/add/import">Open recipe import</a>
      </section>`}
    </main>`);
    bindShell();
  }
  function categorySettingRow(name="") {
    return `<div class="cookbook-category-row">
      <input class="input cookbook-category-name" value="${Forms.escapeHtml(name)}" placeholder="Category name" aria-label="Category name" maxlength="80" required>
      <button type="button" class="icon-button category-remove" data-remove-category aria-label="${Forms.escapeHtml(name?`Remove ${name} category option`:"Remove category option")}" title="Remove category option">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5"/></svg>
      </button>
    </div>`;
  }
  function cuisineColorRow(name="",color="#F59E0B") {
    return `<div class="cuisine-color-row">
      <input class="input cuisine-name" value="${Forms.escapeHtml(name)}" placeholder="Cuisine" aria-label="Cuisine name">
      <input type="color" class="cuisine-color" value="${Forms.escapeHtml(color)}" aria-label="${Forms.escapeHtml(name?`${name} color`:"Cuisine color")}">
    </div>`;
  }
  function renderCookbookSettings(cookbook) {
    return `<section class="card settings-card" id="cookbook-settings" aria-labelledby="cookbook-settings-heading">
      <h2 id="cookbook-settings-heading">Cookbook</h2>
      <p class="settings-scope">Shared with everyone using this cookbook.</p>
      <fieldset class="cookbook-categories-field"><legend>Categories</legend>
        <div id="cookbook-categories">${cookbook.categories.map(categorySettingRow).join("")}</div>
        <button type="button" class="button button-ghost" id="add-category">＋ Add category</button>
      </fieldset>
      <h3>Cuisine colors</h3>
      <div id="cuisine-colors">${Object.entries(cookbook.originColors).map(([name,color])=>cuisineColorRow(name,color)).join("")}</div>
      <button type="button" class="button button-ghost" id="add-cuisine">＋ Add cuisine</button>
    </section>`;
  }
  function bindCookbookSettings(cookbook,markEdited) {
    const categoryList=document.getElementById("cookbook-categories");
    const addCategory=document.getElementById("add-category");
    const categoryInputs=()=>[...categoryList.querySelectorAll(".cookbook-category-name")];
    addCategory.addEventListener("click",()=>{
      markEdited();
      categoryList.insertAdjacentHTML("beforeend",categorySettingRow());
      categoryList.lastElementChild.querySelector("input").focus();
    });
    categoryList.addEventListener("input",event=>{
      categoryInputs().forEach(input=>input.setCustomValidity(""));
      if(event.target.matches(".cookbook-category-name")) {
        const name=event.target.value.trim();
        event.target.closest(".cookbook-category-row").querySelector("[data-remove-category]").setAttribute("aria-label",name?`Remove ${name} category option`:"Remove category option");
      }
    });
    categoryList.addEventListener("click",event=>{
      const remove=event.target.closest("[data-remove-category]");
      if(!remove) return;
      markEdited();
      const row=remove.closest(".cookbook-category-row");
      const next=row.nextElementSibling?.querySelector("input")||row.previousElementSibling?.querySelector("input")||addCategory;
      row.remove();
      categoryInputs().forEach(input=>input.setCustomValidity(""));
      next.focus();
    });
    const cuisineList=document.getElementById("cuisine-colors");
    document.getElementById("add-cuisine").addEventListener("click",()=>{
      markEdited();
      cuisineList.insertAdjacentHTML("beforeend",cuisineColorRow());
      cuisineList.lastElementChild.querySelector("input").focus();
    });
    return baseline=>{
      const inputs=categoryInputs();
      const seenCategories=new Set();
      inputs.forEach(input=>input.setCustomValidity(""));
      for(const input of inputs) {
        try {
          if(!input.value.trim()) throw new Error("Enter a category name or remove this row.");
          const name=CookbookSettings.categoryName(input.value);
          if(name==="Uncategorized") throw new Error("Uncategorized is included automatically. Choose another name.");
          const key=name.normalize("NFKC").trim().replace(/\s+/g," ").toLocaleLowerCase("en");
          if(seenCategories.has(key)) throw new Error("This category already exists. Choose another name.");
          seenCategories.add(key);
        } catch(error) { input.setCustomValidity(error.message); }
        if(!input.reportValidity()) return null;
      }
      const editedCuisines=new Map();
      const knownCuisines=cuisineOptions(cookbook.originColors);
      cuisineList.querySelectorAll(".cuisine-color-row").forEach(row=>{
        const name=Inventory.originName(row.querySelector(".cuisine-name").value,knownCuisines);
        const key=Inventory.originKey(name);
        if(key&&!editedCuisines.has(key)) editedCuisines.set(key,[name,row.querySelector(".cuisine-color").value]);
      });
      return CookbookSettings.normalize({...baseline,categories:inputs.map(input=>input.value),originColors:Object.fromEntries(editedCuisines.values())});
    };
  }
  function permanentIngredientRows(ingredients) {
    return ingredients.map((name,index)=>{
      const label=Forms.escapeHtml(name);
      return `<li class="permanent-ingredient-row"><span>${label}</span>
        <button type="button" class="permanent-ingredient-remove" data-remove-permanent-ingredient="${index}" aria-label="Remove ${label}">×</button>
      </li>`;
    }).join("");
  }
  function renderPermanentIngredients(ingredients) {
    const catalogue=Inventory.ingredients.map(({name})=>name).sort((a,b)=>a.localeCompare(b));
    return `<section class="permanent-ingredients-field" aria-labelledby="permanent-ingredients-heading">
      <h4 id="permanent-ingredients-heading">Permanent ingredients</h4>
      <p class="small" id="permanent-ingredients-help">Highlight these words wherever they appear in recipe instructions and Cooking mode. Saved in this browser.</p>
      <ul class="permanent-ingredient-list" id="permanent-ingredients" role="list">${permanentIngredientRows(ingredients)}</ul>
      <p class="small" id="permanent-ingredients-empty"${ingredients.length?" hidden":""}>No permanent ingredients.</p>
      <form class="permanent-ingredient-add" id="permanent-ingredient-form">
        <input type="text" class="input" id="permanent-ingredient-name" list="permanent-ingredient-options" placeholder="Ingredient name" aria-label="Permanent ingredient name" aria-describedby="permanent-ingredients-help" autocomplete="off" required>
        <button type="submit" class="button button-ghost" aria-label="Add ingredient">Add</button>
        <datalist id="permanent-ingredient-options">${catalogue.map(name=>`<option value="${Forms.escapeHtml(name)}"></option>`).join("")}</datalist>
      </form>
    </section>`;
  }
  function bindPermanentIngredients(initialIngredients,markEdited) {
    let ingredients=[...initialIngredients];
    const list=document.getElementById("permanent-ingredients");
    const empty=document.getElementById("permanent-ingredients-empty");
    const form=document.getElementById("permanent-ingredient-form");
    const input=document.getElementById("permanent-ingredient-name");
    const removeSelector="[data-remove-permanent-ingredient]";
    function updateList() {
      list.innerHTML=permanentIngredientRows(ingredients);
      empty.hidden=ingredients.length>0;
      markEdited();
    }
    function addIngredient() {
      const terms=Forms.ingredientTerms(input.value);
      const next=Forms.ingredientTerms([...ingredients,...terms]);
      input.setCustomValidity(terms.length!==1?"Enter one ingredient name at a time."
        :next.length===ingredients.length?"This ingredient is already on the list.":"");
      if(!input.reportValidity()) return false;
      ingredients=next;
      input.value="";
      updateList();
      return true;
    }
    input.addEventListener("input",()=>input.setCustomValidity(""));
    form.addEventListener("submit",event=>{
      event.preventDefault();
      if(addIngredient()) input.focus();
    });
    list.addEventListener("click",event=>{
      const button=event.target.closest(removeSelector);
      if(!button) return;
      const index=Number(button.dataset.removePermanentIngredient);
      const [removed]=ingredients.splice(index,1);
      const [name,extra]=Forms.ingredientTerms(input.value);
      if(name&&!extra&&name.toLowerCase()===removed.toLowerCase()) input.value="";
      input.setCustomValidity("");
      updateList();
      const next=list.children[Math.min(index,ingredients.length-1)]?.querySelector(removeSelector)||input;
      next.focus();
    });
    return ()=>{
      if(input.value.trim()&&!addIngredient()) return null;
      return [...ingredients];
    };
  }
  let pendingSettingsDraft=null;
  function personalSettingsDraft(settings) {
    return {
      theme:settings.theme,
      backgroundFile:normalizeBackgroundFile(settings.backgroundFile),
      backgroundSaturation:backgroundPercent(settings.backgroundSaturation,150),
      backgroundOpacity:backgroundPercent(settings.backgroundOpacity,100),
      cookingTextColors:{...settings.cookingTextColors},
      permanentIngredients:Forms.permanentIngredients(settings),
      defaultUnitSystem:RecipeUnits.defaultSystem(settings),
      defaultServings:RecipeUnits.servingCount(settings.defaultServings)
    };
  }
  function legacyContributorEmailHint(email) {
    // Older Apps Script deployments return the address instead of the hint.
    const address=typeof email==="string"&&email.trim().toLowerCase().match(/^([^@\s]+)@([^@\s]+)$/);
    if(!address) return "Email hidden";
    const local=Array.from(address[1]);
    const domain=address[2];
    const dot=domain.lastIndexOf(".");
    const domainName=Array.from(dot>0?domain.slice(0,dot):domain);
    const suffix=dot>0?domain.slice(dot):"";
    const localHint=local.length>=5?`${local.slice(0,2).join("")}•••${local.at(-1)}`:local.length>1?`${local[0]}•••`:"•••";
    return `${localHint}@${domainName.length>1?domainName[0]:""}•••${suffix}`;
  }
  function renderContributorSettings() {
    if(!appsScriptDrive()||!driveConnected||appsScriptReader()) return "";
    return `<section class="card settings-card contributor-settings" id="contributor-settings" aria-labelledby="contributor-settings-heading">
      <h2 id="contributor-settings-heading">Contributors</h2>
      <div class="contributors-layout">
        <div id="contributor-list"></div>
        <section class="contributor-invite" aria-labelledby="invite-contributor-heading">
          <h3 id="invite-contributor-heading">Invite a contributor</h3>
          <form id="invite-contributor-form">
            <div class="field"><label for="invite-email">Google account email</label><input id="invite-email" class="input" type="email" autocomplete="off" required maxlength="254"></div>
            <button type="submit" class="button button-primary">Create invitation</button>
          </form>
          <div class="contributor-invite-result" id="invite-result" hidden>
            <p class="small">Share this link privately with the person you invited.</p>
            <div class="field"><label for="invite-link">Invitation link</label><input id="invite-link" class="input" type="text" readonly autocomplete="off"></div>
            <button type="button" class="button button-ghost" id="copy-invite-link">Copy invitation link</button>
          </div>
        </section>
      </div>
      <p class="contributor-status small" id="contributor-status" role="status" aria-live="polite"></p>
    </section>`;
  }
  function bindContributorSettings() {
    const panel=document.getElementById("contributor-settings");
    if(!panel) return;
    const authorization=managedAuthorization;
    const list=document.getElementById("contributor-list");
    const status=document.getElementById("contributor-status");
    const form=document.getElementById("invite-contributor-form");
    const email=document.getElementById("invite-email");
    const result=document.getElementById("invite-result");
    const link=document.getElementById("invite-link");
    let busy=false, createdInviteId;
    function draw({contributors,invitations,canRemove}) {
      const roster=(entries,pending)=>`<ul class="contributor-roster" role="list">${entries.map(entry=>{
        const hint=Forms.escapeHtml(entry.emailHint||legacyContributorEmailHint(entry.email));
        const meta=pending
          ? Number.isFinite(entry.expiresAt)?`Expires ${Forms.escapeHtml(new Date(entry.expiresAt).toLocaleDateString())}`:""
          : entry.role==="admin"?"Administrator":"Contributor";
        const action=pending?"Cancel invitation":"Remove";
        const actionLabel=pending?`Cancel invitation for ${hint}`:`Remove contributor ${hint}`;
        return `<li class="contributor-entry">
          <div><span class="contributor-email">${hint}</span>${meta?`<small class="contributor-meta">${meta}</small>`:""}</div>
          ${canRemove&&(pending||entry.role!=="admin")?`<button type="button" class="button button-ghost" aria-label="${actionLabel}" data-remove-contributor="${Forms.escapeHtml(entry.id)}" data-pending="${pending}">${action}</button>`:""}
        </li>`;
      }).join("")}</ul>`;
      list.innerHTML=`${contributors.length?roster(contributors,false):'<p class="small">No contributors to show.</p>'}
        ${invitations.length?`<h3>Pending invitations</h3>${roster(invitations,true)}`:""}`;
    }
    async function refresh() {
      const entries=await CookbookConnection.contributorRequest("contributors",authorization);
      if(panel.isConnected) draw(entries);
    }
    async function run(message,action) {
      if(busy||managedAuthorization?.token!==authorization?.token) return;
      busy=true;
      panel.setAttribute("aria-busy","true");
      form.querySelector("button").disabled=true;
      status.textContent=message;
      try { await action(); }
      catch(error) {
        if(panel.isConnected) status.textContent=error.message;
        await reconcileContributorError(error,authorization);
      } finally {
        busy=false;
        panel.removeAttribute("aria-busy");
        form.querySelector("button").disabled=false;
      }
    }
    void run("Loading contributors…",async()=>{await refresh(); status.textContent="";});
    form.addEventListener("submit",event=>{
      event.preventDefault();
      const address=email.value.trim();
      void run("Creating invitation…",async()=>{
        const {id,invitation}=await CookbookConnection.contributorRequest("inviteContributor",authorization,{email:address});
        if(!inviteSecret.test(invitation)) throw new Error("Could not read the invitation link.");
        if(!panel.isConnected) return;
        const url=new URL(location.href);
        url.search="";
        url.hash=`/invite/${invitation}`;
        link.value=url.href;
        createdInviteId=id;
        result.hidden=false;
        email.value="";
        status.textContent="Invitation created.";
        await refresh();
      });
    });
    document.getElementById("copy-invite-link").addEventListener("click",async()=>{
      try { await navigator.clipboard.writeText(link.value); status.textContent="Invitation link copied."; }
      catch { link.focus(); link.select(); status.textContent="Copy the selected invitation link."; }
    });
    list.addEventListener("click",event=>{
      const button=event.target.closest("[data-remove-contributor]");
      if(!button||busy) return;
      const pending=button.dataset.pending==="true";
      const name=button.closest(".contributor-entry").querySelector(".contributor-email").textContent;
      if(!confirm(pending?`Cancel the invitation for ${name}?`:`Remove contributor access for ${name}?`)) return;
      void run(pending?"Canceling invitation…":"Removing contributor…",async()=>{
        const id=button.dataset.removeContributor;
        await CookbookConnection.contributorRequest("removeContributor",authorization,{id});
        if(createdInviteId===id) { link.value=""; result.hidden=true; createdInviteId=undefined; }
        await refresh();
        status.textContent=pending?"Invitation canceled.":"Contributor removed.";
      });
    });
  }
  function renderSettings() {
    let openedSubmission=pendingSettingsDraft;
    const savedSettings=Inventory.getSettings();
    let personalBaseline=personalSettingsDraft(savedSettings);
    const settings={...savedSettings,...openedSubmission?.personal};
    const permanentIngredients=Forms.permanentIngredients(settings);
    const background=backgroundAppearance(settings);
    const showCookbook=driveConnected&&RecipeService.canManageCookbook();
    let cookbookBaseline=showCookbook?CookbookSettings.normalize({...RecipeService.getCookbookSettings(),originColors:Inventory.originColors(recipes)}):null;
    const cookbook=showCookbook?(openedSubmission?.cookbook||cookbookBaseline):null;
    const configuredFolder=window.LECOOOKBOOOK_CONFIG?.googleDriveFolderId||"";
    app.innerHTML=shell(`<main class="main settings-page">
      <div class="settings-head"><h1 class="page-title-art"><img src="assets/settings.png" alt="Settings"></h1><button class="button button-primary" id="save-settings" ${savingSettings?'disabled aria-busy="true"':""}>${savingSettings?"Saving…":"Save Settings"}</button></div>
      <div class="settings-grid" id="settings-fields">
        ${cookbook?renderCookbookSettings(cookbook):""}
        <section class="card settings-card" aria-labelledby="personal-settings-heading">
          <h2 id="personal-settings-heading">Your preferences</h2>
          <div class="settings-preferences">
            <div>
              <div class="field"><label for="theme">Color mode</label><select id="theme" class="input">${[["system","System"],["light","Light"],["dark","Dark"]].map(([value,label])=>`<option value="${value}" ${settings.theme===value?"selected":""}>${label}</option>`).join("")}</select></div>
              <section class="background-settings" aria-labelledby="background-settings-heading">
                <div class="settings-section-heading"><h3 id="background-settings-heading">Background</h3><button type="button" class="button button-ghost" id="reset-background" aria-label="Reset background">Reset</button></div>
                <div class="background-picker" role="radiogroup" aria-labelledby="background-settings-heading">${backgrounds.map(({file,label})=>`<label class="background-option"><input type="radio" name="background-file" value="${file}" ${selectedBackgroundFile(settings)===file?"checked":""}><img src="backgrounds/${file}" alt="" loading="lazy" width="240" height="104"><span>${label}</span><svg class="background-selected" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m5 12 4 4L19 6"/></svg></label>`).join("")}</div>
                <div class="field"><div class="background-range-label"><label for="background-opacity">Visibility</label><output id="background-opacity-value" for="background-opacity">${background.opacity}%</output></div><input class="background-range" id="background-opacity" type="range" min="0" max="100" step="1" value="${background.opacity}" aria-valuetext="${background.opacity}% visibility"></div>
                <div class="field"><div class="background-range-label"><label for="background-saturation">Saturation</label><output id="background-saturation-value" for="background-saturation">${background.saturation}%</output></div><input class="background-range" id="background-saturation" type="range" min="0" max="150" step="1" value="${background.saturation}" aria-valuetext="${background.saturation}% saturation"></div>
              </section>
            </div>
            <div>
              <section class="cooking-text-settings" aria-labelledby="cooking-text-settings-heading">
                <div class="settings-section-heading"><h3 id="cooking-text-settings-heading">Cooking text</h3><button type="button" class="button button-ghost" id="reset-cooking-text" aria-label="Reset cooking text colors">Reset</button></div>
                <div class="cooking-color-fields">
                  <label class="cook-step-instruction">Instructions<input type="color" id="cook-color-instructions"></label>
                  <label class="cook-ingredient-mention">Ingredients<input type="color" id="cook-color-ingredients"></label>
                  <label class="temperature-mention">Temperature<input type="color" id="cook-color-temperature"></label>
                  <label class="time-mention">Time<input type="color" id="cook-color-time"></label>
                </div>
                <p class="cooking-text-preview cook-step-instruction">${Forms.highlightIngredients("Roast the garlic at 180°C for 20 minutes.",[{name:"Garlic"}],[])}</p>
                ${renderPermanentIngredients(permanentIngredients)}
              </section>
              <div class="form-grid settings-defaults">
                <div class="field"><label for="default-unit-system">Default units</label><select id="default-unit-system" class="input">${[["original","Recipe default"],["metric","Metric"],["imperial","Imperial"]].map(([value,label])=>`<option value="${value}" ${RecipeUnits.defaultSystem(settings)===value?"selected":""}>${label}</option>`).join("")}</select></div>
                <div class="field"><label for="default-target-servings">Default servings</label><input id="default-target-servings" class="input" type="number" min="1" step="1" value="${RecipeUnits.servingCount(settings.defaultServings)||""}" placeholder="Recipe default" title="Leave blank to use each recipe’s serving count"></div>
              </div>
            </div>
          </div>
          <h3>${readOnlyCatalog()?"Shared cookbook":managedDrive()?"Google sign-in":"Google Drive"}</h3>${managedDrive()?"":`<p class="small">${configuredFolder?"Folder configured: "+Forms.escapeHtml(configuredFolder):"No Google Drive folder configured."}</p>`}<p class="small" id="drive-status">${Forms.escapeHtml(driveStatusText())}</p>
          <section class="dev-settings" aria-labelledby="dev-settings-heading">
            <h3 id="dev-settings-heading">Developer</h3>
            <p class="small">${readOnlyCatalog()?"Reload the latest app files. Your preferences and shopping list are kept.":"Reload the latest app files. Saved recipes, preferences, shopping lists, and your Drive sign-in are kept. Save any settings changes first."}</p>
            <button type="button" class="button button-ghost" id="dev-refresh">Dev: Refresh app</button>
            <p class="dev-refresh-status" id="dev-refresh-status" role="status" aria-live="polite" hidden></p>
          </section>
        </section>
      </div>
      ${renderContributorSettings()}
    </main>`);
    bindShell();
    bindContributorSettings();
    bindDevRefresh();
    if(openedSubmission) applyTheme(settings);
    const fields=document.getElementById("settings-fields");
    const markEdited=()=>{fields.dataset.edited="true";};
    fields.addEventListener("input",markEdited);
    fields.addEventListener("change",markEdited);
    const readCookbookDraft=cookbook?bindCookbookSettings(cookbook,markEdited):null;
    const readPermanentIngredients=bindPermanentIngredients(permanentIngredients,markEdited);
    const backgroundDraft={backgroundFile:normalizeBackgroundFile(settings.backgroundFile),backgroundSaturation:backgroundPercent(settings.backgroundSaturation,150),backgroundOpacity:backgroundPercent(settings.backgroundOpacity,100)};
    const cookingColors={...settings.cookingTextColors};
    const colorInputs=Object.entries(cookingColorProperties).map(([key,property])=>({key,property,input:document.getElementById(`cook-color-${key}`)}));
    const themeInput=document.getElementById("theme");
    const opacitySlider=document.getElementById("background-opacity");
    const saturationSlider=document.getElementById("background-saturation");
    function showCookingColorValues() {
      const styles=getComputedStyle(document.documentElement);
      for(const {property,input} of colorInputs) input.value=styles.getPropertyValue(property).trim();
    }
    function previewAppearance() {
      const draft={...settings,...backgroundDraft,cookingTextColors:cookingColors,theme:themeInput.value};
      const appearance=backgroundAppearance(draft);
      applyTheme(draft);
      showCookingColorValues();
      document.querySelectorAll('[name="background-file"]').forEach(input=>{input.checked=input.value===selectedBackgroundFile(draft);});
      for(const [name,value] of [["opacity",appearance.opacity],["saturation",appearance.saturation]]) {
        document.getElementById(`background-${name}`).value=value;
        document.getElementById(`background-${name}-value`).value=`${value}%`;
        document.getElementById(`background-${name}`).setAttribute("aria-valuetext",`${value}% ${name==="opacity"?"visibility":"saturation"}`);
      }
    }
    document.querySelectorAll('[name="background-file"]').forEach(input=>input.addEventListener("change",()=>{
      backgroundDraft.backgroundFile=input.value;
      previewAppearance();
      void refreshBackgroundImage({...settings,...backgroundDraft});
    }));
    opacitySlider.addEventListener("input",()=>{backgroundDraft.backgroundOpacity=Number(opacitySlider.value);previewAppearance();});
    saturationSlider.addEventListener("input",()=>{backgroundDraft.backgroundSaturation=Number(saturationSlider.value);previewAppearance();});
    themeInput.addEventListener("change",previewAppearance);
    document.getElementById("reset-background").addEventListener("click",()=>{
      markEdited();
      backgroundDraft.backgroundFile=null;backgroundDraft.backgroundSaturation=null;backgroundDraft.backgroundOpacity=null;
      previewAppearance();
      void refreshBackgroundImage({...settings,...backgroundDraft});
    });
    for(const {key,input} of colorInputs) input.addEventListener("input",()=>{
      const mode=document.documentElement.dataset.theme;
      cookingColors[mode]={...cookingColors[mode],[key]:input.value};
      applyCookingTextColors(cookingColors[mode]);
    });
    document.getElementById("reset-cooking-text").addEventListener("click",()=>{
      markEdited();
      delete cookingColors[document.documentElement.dataset.theme];
      applyCookingTextColors();
      showCookingColorValues();
    });
    showCookingColorValues();
    document.getElementById("save-settings").addEventListener("click",async event=>{
      const button=event.currentTarget;
      if(button.disabled||savingSettings) return;
      if(connectingDrive) { toast("Wait for Google Drive to finish connecting, then save settings."); return; }
      if(pendingRecipeChange!==null) { toast("Wait for the recipe change to finish, then save settings."); return; }
      if(openedSubmission) {
        if(openedSubmission.cookbookSaved) cookbookBaseline=openedSubmission.cookbook;
        if(openedSubmission.personalSaved) personalBaseline=openedSubmission.personal;
        openedSubmission=null;
      }
      const servingInput=document.getElementById("default-target-servings");
      if(!servingInput.reportValidity()) return;
      if(servingInput.value&&!RecipeUnits.servingCount(servingInput.value)) { toast("Enter a whole number above zero for default servings."); return; }
      const permanentDraft=readPermanentIngredients();
      if(!permanentDraft) return;
      const personal={
        ...backgroundDraft,
        cookingTextColors:{...cookingColors},
        permanentIngredients:permanentDraft,
        theme:themeInput.value,
        defaultUnitSystem:document.getElementById("default-unit-system").value,
        defaultServings:RecipeUnits.servingCount(servingInput.value)
      };
      const same=(first,second)=>JSON.stringify(first)===JSON.stringify(second);
      const shared=readCookbookDraft&&RecipeService.canManageCookbook()?RecipeService.getCookbookSettings():null;
      let cookbookDraft=null;
      let cookbookChanged=false;
      if(shared) {
        try { cookbookDraft=readCookbookDraft(cookbookBaseline); }
        catch(error) { toast(error.message); return; }
        if(!cookbookDraft) return;
        if(!same(cookbookDraft.categories,cookbookBaseline.categories)) {
          shared.categories=cookbookDraft.categories;
          cookbookChanged=true;
        }
        for(const name of new Set([...Object.keys(cookbookDraft.originColors),...Object.keys(cookbookBaseline.originColors)])) {
          const color=cookbookDraft.originColors[name];
          if(color===cookbookBaseline.originColors[name]) continue;
          if(color===undefined) delete shared.originColors[name];
          else shared.originColors[name]=color;
          cookbookChanged=true;
        }
      }
      if(cookbookChanged&&driveSessionExpired()) { toast(sessionExpiredMessage()); return; }
      const personalChanges=Object.entries(personal).filter(([key,value])=>!same(value,personalBaseline[key]));
      const submission={cookbook:cookbookDraft,personal,cookbookSaved:false,personalSaved:false};
      pendingSettingsDraft=submission;
      delete fields.dataset.edited;
      savingSettings=true;updateDriveButton();
      button.disabled=true;button.textContent="Saving…";button.setAttribute("aria-busy","true");
      try {
        if(cookbookChanged) {
          await RecipeService.saveCookbookSettings(shared);
          cookbookBaseline=cookbookDraft;
        }
        submission.cookbookSaved=true;
        const updated=Inventory.getSettings();
        const previousUnitSystem=RecipeUnits.defaultSystem(updated);
        for(const [key,value] of personalChanges) {
          if(value===null||key==="cookingTextColors"&&!Object.keys(value).length) delete updated[key];
          else updated[key]=value;
        }
        if(personalChanges.length) Inventory.saveSettings(updated);
        personalBaseline=personal;
        submission.personalSaved=true;
        let unitsSaved=true;
        if(previousUnitSystem!==RecipeUnits.defaultSystem(updated)) {
          try { ShoppingList.resetUnitsToDefault(); } catch { unitsSaved=false; }
        }
        const message=unitsSaved?(cookbookChanged?"Cookbook settings saved to Google Drive. Preferences saved on this device.":"Preferences saved on this device."):"Settings saved. Could not save the shopping-list unit change.";
        const newerEdits=location.hash==="#/settings"&&document.getElementById("settings-fields")?.dataset.edited;
        toast(newerEdits?`${message} Newer edits are still unsaved.`:message);
      } catch(error) {
        if(error?.reason==="cookbookOwnerRequired") document.getElementById("cookbook-settings")?.setAttribute("hidden","");
        toast(!cookbookChanged?"Could not save your preferences in this browser.":submission.cookbookSaved?"Cookbook settings saved, but personal preferences could not be saved in this browser.":`Could not save cookbook settings. ${driveErrorMessage(error)}`);
        if(cookbookChanged) void reconcileContributorError(error);
      } finally {
        pendingSettingsDraft=null;
        savingSettings=false;updateDriveButton();
        const activeSave=document.getElementById("save-settings");
        const activeFields=document.getElementById("settings-fields");
        if(location.hash==="#/settings"&&activeSave) {
          if(submission.personalSaved&&!activeFields.dataset.edited&&!activeFields.contains(document.activeElement)) {
            applyTheme();
            renderSettings();
          } else {
            activeSave.disabled=false;
            activeSave.textContent="Save Settings";
            activeSave.removeAttribute("aria-busy");
          }
        } else if(submission.personalSaved) applyTheme();
      }
    });
  }
  function bindDevRefresh() {
    const button=document.getElementById("dev-refresh");
    const status=document.getElementById("dev-refresh-status");
    button.addEventListener("click",async()=>{
      if(refreshingApp||button.disabled) return;
      if(savingSettings||pendingRecipeChange!==null||pendingRatings.size||connectingDrive) {
        toast("Wait for the current save or Drive connection to finish, then refresh the app.");
        return;
      }
      const startHash=location.hash;
      refreshingApp=true;
      button.disabled=true;
      button.setAttribute("aria-busy","true");
      button.textContent="Refreshing app…";
      status.setAttribute("role","status");
      status.textContent="Loading the latest app files…";
      status.hidden=false;
      app.inert=true;
      try {
        await DevRefresh.refresh({navigate:url=>{
          if(button.isConnected&&location.hash===startHash) location.replace(url);
        }});
      } catch(error) {
        if(status.isConnected) {
          status.setAttribute("role","alert");
          status.textContent=`Could not refresh the app. ${error?.message||"Check your connection and try again."}`;
        } else toast("Could not refresh the app. Check your connection and try again.");
      } finally {
        refreshingApp=false;
        app.inert=false;
        if(button.isConnected) {
          button.disabled=false;
          button.removeAttribute("aria-busy");
          button.textContent="Dev: Refresh app";
        }
      }
    });
  }
  function managedCatalogNotice() {
    if(managedCatalogStatus==="loading") return "Loading shared recipes…";
    if(managedCatalogStatus==="private") return "Sign in with Google to open the shared cookbook.";
    if(managedCatalogStatus==="error") return "Could not load shared recipes.";
    return "";
  }
  function renderManagedCatalogNotice() {
    const notice=managedCatalogNotice();
    return notice?`<div class="card recipe-save-status"><p role="status">${notice}</p>
      ${managedCatalogStatus==="error"?'<button type="button" class="button button-ghost" id="retry-catalog">Retry</button>':""}
    </div>`:"";
  }
  function renderMissingRecipe() {
    if(!managedCatalogNotice()) { renderDashboard(); return; }
    app.innerHTML=shell(`<main class="main">${renderManagedCatalogNotice()}</main>`);
    bindShell();
  }
  function renderCook(id) {
    if(manualRecipeDrafts.has(id)) {
      history.replaceState({recipeRouteIndex:routeIndex},"",`#/recipe/${encodeURIComponent(id)}`);
      route();
      return;
    }
    const r=recipes.find(x=>x.id===id);
    const goHome=()=>{
      history.replaceState({recipeRouteIndex:routeIndex},"","#/");
      route();
    };
    if(!r){if(managedCatalogNotice()) renderMissingRecipe(); else goHome(); return;}
    const leaveCooking=()=>{
      if(history.state?.fromRecipeDetail===id) history.back();
      else {
        history.replaceState({recipeRouteIndex:routeIndex},"",`#/recipe/${encodeURIComponent(id)}`);
        route();
      }
    };
    app.replaceChildren();
    CookMode.open(r,leaveCooking);
  }
  async function persistRecipe(recipe) {
    const names=cuisineOptions(Inventory.originColors(recipes));
    const cuisine=Inventory.originName(recipe.origin,names)||"Unspecified";
    const saved=await RecipeService.save({...recipe,origin:cuisine});
    try { Inventory.registerOrigin(cuisine); }
    catch(error) { console.warn("Could not save the color for this cuisine.",error); }
    return saved;
  }
  function rememberSavedRecipe(saved) {
    if (recipes.some(item=>item.id===saved.id)) recipes=recipes.map(item=>item.id===saved.id?saved:item);
    else recipes=[saved,...recipes];
  }
  function refreshDashboardIfVisible() {
    if(renderedHash!=="#/"||(location.hash&&location.hash!=="#/")) return;
    const focusedSearch=document.activeElement?.id==="search"?document.activeElement:null;
    renderDashboard();
    if(focusedSearch) {
      const search=document.getElementById("search");
      search.focus();
      search.setSelectionRange(focusedSearch.selectionStart,focusedSearch.selectionEnd,focusedSearch.selectionDirection);
    }
  }
  function refreshManualSaveView(hash) {
    if(renderedHash===hash&&location.hash===hash) route();
    else refreshDashboardIfVisible();
  }
  async function saveAndOpen(recipe,message,form,{isCurrent=()=>true,editingId,manual=false,recoveryId}={}) {
    if(connectingDrive) throw new Error("Wait for Google Drive to finish connecting, then save again.");
    if(driveSessionExpired()) throw new Error(sessionExpiredMessage());
    if(pendingRecipeChange!==null||savingSettings) throw new Error("Wait for the current save to finish, then try again.");
    const conflict=recipeConflict(recipe,editingId);
    if(!approveRecipeOverwrite(conflict,recipe.title)) return false;
    const shared=driveConnected;
    const saveId=conflict?.id || recipe.id || Forms.recipeId(recipe.title);
    if(pendingRatings.has(saveId)) throw new Error("Wait for this recipe’s rating to finish saving, then try again.");
    const previousDraft=formRecipeDrafts.get(form);
    const recovery=manualRecipeDrafts.get(saveId);
    if(recovery&&recovery!==previousDraft&&recoveryId!==saveId) throw new Error("Open this recipe’s submitted draft from Home to finish its save first.");
    const startHash=location.hash;
    const onStartingPage=()=>form.isConnected&&location.hash===startHash;
    const submitted={...recipe,id:saveId};
    const current=recipes.find(item=>item.id===saveId);
    if(current&&!canModifyRecipe(current)) throw new Error(editPermissionMessage());
    if(manual&&current) submitted.rating=current.rating;
    const showPreview=manual&&onStartingPage()&&isCurrent();
    const detailHash=`#/recipe/${encodeURIComponent(saveId)}`;
    const draft=manual?{recipe:submitted,editingId,error:""}:null;
    pendingRecipeChange=saveId;
    if(draft) {
      const previousId=previousDraft?.recipe.id;
      if(previousId&&manualRecipeDrafts.get(previousId)===previousDraft) manualRecipeDrafts.delete(previousId);
      if(recoveryId!==undefined) manualRecipeDrafts.delete(recoveryId);
      manualRecipeDrafts.set(saveId,draft);
      formRecipeDrafts.set(form,draft);
      if(showPreview) {
        form.inert=true;
        watchDraft();
        location.hash=detailHash;
      } else syncDraftWarning();
    }
    let saved;
    try { saved=await persistRecipe(submitted); }
    catch(error) {
      let explanation;
      if(error?.recipeSaved) {
        if(error.savedRecipe) rememberSavedRecipe(error.savedRecipe);
        explanation=driveErrorMessage(error);
      } else {
        const details=shared ? driveErrorMessage(error) : localSaveErrorMessage(error);
        const summary=error?.reason==="driveRequestTimeout" ? "Could not confirm the save." : "Could not save the recipe.";
        explanation=`${summary} ${details}`;
      }
      if(draft) draft.error=explanation;
      if(!onStartingPage()&&(!draft||location.hash!==detailHash)) {
        toast(`“${recipe.title}” — ${explanation}${draft?" Open its draft from Home to retry.":""}`);
      }
      void reconcileContributorError(error);
      throw new Error(explanation+(!error?.recipeSaved&&form.isConnected?" Your changes are still here.":""));
    } finally {
      pendingRecipeChange=null;
      if(draft?.error) refreshManualSaveView(detailHash);
    }
    rememberSavedRecipe(saved);
    if(draft) {
      manualRecipeDrafts.delete(saveId);
      syncDraftWarning();
    }
    toast(appsScriptDrive()&&saved.pending ? "Recipe submitted for review." : shared ? `${message} to Google Drive.` : `${message} on this device. ${managedDrive()?"Sign in with Google":"Connect Drive"} and save it again to share it.`);
    if (onStartingPage()&&isCurrent()) {
      watchDraft();
      location.hash=`#/recipe/${encodeURIComponent(saved.id)}`;
    } else if(draft) refreshManualSaveView(detailHash);
    else refreshDashboardIfVisible();
    return saved;
  }
  function saveManualRecipe(recipe,form,options) {
    return saveAndOpen(recipe,"Recipe saved",form,{...options,manual:true});
  }
  function localSaveErrorMessage(error) {
    if(error?.name==="QuotaExceededError") return "This browser is out of storage. Free up some space and try again.";
    if(error?.name==="SecurityError") return "This browser is blocking site storage. Allow storage for this site and try again.";
    return error?.message || "Try again.";
  }
  function driveErrorStatus(error) {
    return Number(error?.status??error?.result?.error?.code);
  }
  function driveErrorMessage(error) {
    const status=driveErrorStatus(error);
    if(managedDrive()) {
      if(status===401&&managedAuthorization) { void expireManagedConnection(); return sessionExpiredMessage(); }
      return error?.message||"The cookbook could not complete the request. Try again.";
    }
    if(status===401&&driveAuthorization) {
      DriveOAuthCache.clear(driveAuthorization.access_token);
      driveAuthorization.expires_at=0;
      clearTimeout(driveExpiryTimer);
      updateDriveButton();
    }
    if(error?.recipeSaved && error.reason==="recipeCacheWriteFailed") return "The recipe was saved to Google Drive, but this browser could not update its local copy. Check that site storage is allowed and has free space, then reload.";
    if(error?.recipeSaved) return "The recipe was saved, but its folder could not be moved to the category. It is still available in its previous folder. Save again to finish organizing it.";
    const reason=error?.reason??error?.result?.error?.errors?.[0]?.reason;
    if(reason==="driveRequestTimeout") return "Google Drive did not respond in time. Check your connection and whether the recipe was saved before trying again.";
    if(status===401) return driveExpiredMessage;
    if(reason==="recipeOwnedByAnotherAuthor") return "Sign in as the recipe author or cookbook owner to save changes.";
    if(reason==="cookbookOwnerRequired") return "Sign in as the owner of the configured Google Drive folder.";
    if(reason==="appNotAuthorizedToFile") return "This app hasn’t been granted access to the shared recipe folder.";
    if(reason==="storageQuotaExceeded") return "Google Drive is out of storage. Free up space and try again.";
    if(status===429||reason==="rateLimitExceeded"||reason==="userRateLimitExceeded") return "Google Drive is busy. Wait a moment and try again.";
    if(status>=500) return "Google Drive is temporarily unavailable. Try again in a moment.";
    if(status===403||status===404) return "Check that the signed-in Google account can edit the shared recipe folder and that the app has access to it.";
    if(error?.name==="TypeError"&&/fetch|network|load/i.test(error.message||"")) return "Could not reach Google Drive. Check your internet connection and try again.";
    return error instanceof Error ? error.message : "Google Drive could not complete the request. Try again.";
  }
  function consumeDriveRedirect() {
    const fragment=new URLSearchParams(location.hash.slice(1));
    if(!fragment.has("access_token")&&!fragment.has("error")) return null;
    const expectedState=sessionStorage.getItem(DRIVE_OAUTH_STATE_KEY);
    const returnRoute=sessionStorage.getItem(DRIVE_OAUTH_RETURN_KEY)||"#/";
    sessionStorage.removeItem(DRIVE_OAUTH_STATE_KEY);
    sessionStorage.removeItem(DRIVE_OAUTH_RETURN_KEY);
    history.replaceState(history.state,"",`${location.pathname}${location.search}${returnRoute}`);
    if(!expectedState||fragment.get("state")!==expectedState) {
      return {error:"Google Drive sign-in could not be verified. Try again."};
    }
    if(fragment.has("error")) return {error:"Google Drive sign-in did not complete. Try again."};
    return {
      access_token:fragment.get("access_token"),
      expires_in:Number(fragment.get("expires_in"))||3600
    };
  }
  function redirectDriveAuthorization(clientId,scope,prompt) {
    const redirectUri=window.LECOOOKBOOOK_CONFIG?.googleOAuthRedirectUri;
    if(!redirectUri||`${location.origin}${location.pathname}`!==redirectUri) return false;
    const state=crypto.randomUUID();
    sessionStorage.setItem(DRIVE_OAUTH_STATE_KEY,state);
    sessionStorage.setItem(DRIVE_OAUTH_RETURN_KEY,location.hash||"#/");
    const params=new URLSearchParams({
      client_id:clientId,
      redirect_uri:redirectUri,
      response_type:"token",
      scope:`${scope} openid email profile`,
      include_granted_scopes:"true",
      state
    });
    if(prompt) params.set("prompt",prompt);
    location.assign(`https://accounts.google.com/o/oauth2/v2/auth?${params}`);
    return true;
  }
  function refreshViewAfterDriveConnection() {
    const cookbookPanel=document.getElementById("cookbook-settings");
    if(cookbookPanel) cookbookPanel.hidden=!RecipeService.canManageCookbook();
    const contributorPanel=document.getElementById("contributor-settings");
    if(contributorPanel) contributorPanel.hidden=!driveConnected||appsScriptReader();
    const settingsEdited=document.getElementById("settings-fields")?.dataset?.edited==="true";
    if(location.hash===renderedHash&&(settingsEdited||draftCheck?.())) return;
    if(managedDrive()&&location.hash===renderedHash&&document.getElementById("cooking-overlay")) {
      const id=decodeURIComponent(renderedHash.split("/")[2]);
      if(managedCatalogStatus==="loading"||recipes.some(recipe=>recipe.id===id)) return;
    }
    route();
  }
  async function completeDriveConnection(response,{silent=false}={}) {
    const authorization={access_token:response.access_token,expires_at:DriveOAuthCache.expiresAt(response)};
    connectingDrive=true;
    clearTimeout(driveExpiryTimer);
    updateDriveButton();
    try {
      recipes=await RecipeService.initDrive(authorization.access_token);
      driveConnected=true;
      driveAuthorization=authorization;
      if(!DriveOAuthCache.save(authorization)&&!silent) toast("Connected, but this browser could not remember the Drive session.");
      const remaining=authorization.expires_at-Date.now();
      if(remaining>0) driveExpiryTimer=setTimeout(updateDriveButton,remaining);
      await refreshBackgroundImage();
      if(!silent) toast("Connected to Google Drive");
      return true;
    } catch(error) {
      if(driveErrorStatus(error)===401) DriveOAuthCache.clear(authorization.access_token);
      clearTimeout(driveExpiryTimer);
      driveAuthorization=null;
      RecipeService.disconnectDrive();
      driveConnected=false;
      applyBackgroundImage("");
      if(!silent) toast(`Could not connect to Google Drive. ${driveErrorMessage(error)}`);
      return false;
    } finally {
      connectingDrive=false;
      updateDriveButton();
      refreshViewAfterDriveConnection();
    }
  }
  async function restoreDriveConnection() {
    const cached=DriveOAuthCache.load();
    if(DriveOAuthCache.usable(cached)) await completeDriveConnection(cached,{silent:true});
  }
  function loadLegacyGoogle() {
    const script=document.createElement("script");
    script.src="https://accounts.google.com/gsi/client";
    script.async=true;
    script.onerror=()=>{ script.remove(); };
    document.head.appendChild(script);
  }
  async function connectManagedOnLoad(handoff,{verified=false}={}) {
    if(readOnlyCatalog()) return loadManagedGuest();
    if(handoff?.error) {
      toast(handoff.error);
      return loadManagedGuest();
    }
    const cached=handoff?null:(managedAuthorization||CookbookConnection.load());
    if(!handoff&&!cached) return loadManagedGuest();
    if(cached?.expiresAt<=Date.now()) return expireManagedConnection(cached.token);
    connectingDrive=true;
    updateDriveButton();
    let guestFallback=false, writeUnavailable=false, reader=false;
    try {
      let authorization=cached||await CookbookConnection.exchange(handoff);
      managedAuthorization=authorization;
      if(appsScriptDrive()&&cached&&cached.actor.role!=="reader"&&!verified) {
        authorization=await CookbookConnection.contributorIdentity("session",cached);
        managedAuthorization=authorization;
      }
      reader=appsScriptReader();
      if(reader) {
        driveConnected=false;
        RecipeService.disconnectDrive();
        recipes=RecipeService.getCache();
        applyBackgroundImage("");
      } else {
        recipes=await RecipeService.initManaged(authorization);
        driveConnected=true;
        managedCatalogStatus="available";
        void refreshBackgroundImage();
      }
      managedExpired=false;
      managedWriteUnavailable=false;
      clearTimeout(driveExpiryTimer);
      driveExpiryTimer=setTimeout(expireManagedConnection,Math.max(0,authorization.expiresAt-Date.now()));
      if(handoff) toast("Signed in to the cookbook.");
    } catch(error) {
      guestFallback=!managedAuthorization||driveErrorStatus(error)===401;
      if(!guestFallback&&appsScriptDrive()) {
        writeUnavailable=true;
        managedWriteUnavailable=true;
        driveConnected=false;
        RecipeService.disconnectDrive();
        recipes=RecipeService.getCache();
        applyBackgroundImage("");
        toast(`Could not connect to recipe editing. ${error.message}`);
      } else if(!guestFallback) {
        managedCatalogStatus="error";
        toast(`Could not open the shared cookbook. ${error.message}`);
      } else if(!managedAuthorization) toast(error.message);
    } finally {
      connectingDrive=false;
      updateDriveButton();
      if(!guestFallback&&!writeUnavailable&&!reader) refreshViewAfterDriveConnection();
    }
    if(guestFallback) {
      if(managedAuthorization) await expireManagedConnection();
      else await loadManagedGuest();
    } else if(writeUnavailable||reader) await loadManagedGuest();
  }
  async function loadManagedGuest() {
    managedCatalogStatus="loading";
    refreshViewAfterDriveConnection();
    try {
      recipes=await RecipeService.initManaged();
      managedCatalogStatus="available";
    } catch(error) {
      if(error.reason==="driveSessionChanged") return;
      managedCatalogStatus=driveErrorStatus(error)===401?"private":"error";
    }
    updateDriveButton();
    refreshViewAfterDriveConnection();
  }
  async function reconcileContributorError(error,authorization=managedAuthorization) {
    if(!appsScriptDrive()||!authorization||managedAuthorization?.token!==authorization.token) return;
    if(driveErrorStatus(error)===401) await expireManagedConnection(authorization.token);
    else if(driveErrorStatus(error)===403&&["contributorRequired","cookbookAdminRequired"].includes(error.reason)) {
      await connectManagedOnLoad(null);
    }
  }
  function resetManagedConnection() {
    clearTimeout(driveExpiryTimer);
    managedAuthorization=null;
    managedWriteUnavailable=false;
    driveConnected=false;
    RecipeService.disconnectDrive();
    recipes=RecipeService.getCache();
    applyBackgroundImage("");
  }
  function expireManagedConnection(token=managedAuthorization?.token) {
    CookbookConnection.clear(token);
    managedExpired=true;
    resetManagedConnection();
    return loadManagedGuest();
  }
  async function connectManaged() {
    if((driveConnected||appsScriptReader())&&!driveSessionExpired()) {
      if(!canLeaveDraft()||(manualRecipeDrafts.size&&!confirm("Discard your unsaved recipe drafts and sign out?"))) return;
      manualRecipeDrafts.clear();
      watchDraft();
      const token=managedAuthorization.token;
      resetManagedConnection();
      const browsing=loadManagedGuest();
      try { await CookbookConnection.logout(token); toast("Signed out of the cookbook."); }
      catch { toast("Signed out in this tab. The server session will expire automatically."); }
      await browsing;
      return;
    }
    if(managedAuthorization&&!driveSessionExpired()) { await connectManagedOnLoad(null); return; }
    if(!canLeaveDraft()||(manualRecipeDrafts.size&&!confirm("Signing in leaves this page and discards unsaved recipe drafts. Continue?"))) return;
    connectingDrive=true;
    leavingForGoogle=true;
    updateDriveButton();
    try { await CookbookConnection.start(); }
    catch(error) { leavingForGoogle=false; connectingDrive=false; updateDriveButton(); toast(error.message); }
  }
  function connectDrive() {
    if(readOnlyCatalog()) return;
    if(connectingDrive||managedCatalogStatus==="loading") return;
    if(pendingRatings.size||savingSettings||pendingRecipeChange!==null) {
      toast("Wait for the current save to finish, then connect to Google Drive.");
      return;
    }
    if(location.protocol!=="http:"&&location.protocol!=="https:") {
      toast("Google Drive sign-in requires an http(s) app URL. Open the hosted app URL (for example GitHub Pages) instead of file://.");
      return;
    }
    if(managedDrive()) { void connectManaged(); return; }
    const clientId=window.LECOOOKBOOOK_CONFIG?.googleOAuthClientId;
    if(!clientId){
      toast("Configure googleOAuthClientId in config.js.");
      navigate("#/settings");
      return;
    }
    if(!window.google?.accounts?.oauth2){
      if(!document.querySelector('script[src="https://accounts.google.com/gsi/client"]')) loadLegacyGoogle();
      toast("Google sign-in is still loading. Try again.");
      return;
    }
    const prompt=driveConnected&&!driveSessionExpired()?"select_account":"";
    connectingDrive=true;
    updateDriveButton();
    const signInFailed=()=>{
      connectingDrive=false;
      updateDriveButton();
      toast("Google Drive sign-in didn’t complete. Try again.");
    };
    const driveScope=window.LECOOOKBOOOK_CONFIG?.googleDriveScope||"https://www.googleapis.com/auth/drive";
    try {
      const tokenClient=google.accounts.oauth2.initTokenClient({
        client_id:clientId,
        scope:`${driveScope} openid email profile`,
        error_callback:error=>{
          if(error?.type==="popup_failed_to_open"&&redirectDriveAuthorization(clientId,driveScope,prompt)) return;
          signInFailed();
        },
        callback:async response=>{
          if(response.error||!response.access_token){signInFailed();return;}
          await completeDriveConnection(response);
        }
      });
      tokenClient.requestAccessToken({prompt});
    } catch { signInFailed(); }
  }
  function toast(message) {
    const region=document.getElementById("toast-region");
    const el=document.createElement("div");el.className="toast";el.textContent=message;region.appendChild(el);
    setTimeout(()=>el.remove(),3500);
  }
  return {init,toast};
})();

window.addEventListener("DOMContentLoaded",()=>App.init());
