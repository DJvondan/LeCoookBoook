const RecipeService = (() => {
  const CACHE_KEY = "lecoookboook.recipes.v1";
  const LOCAL_RECIPES_KEY = "lecoookboook.local-recipes.v1";
  const MANAGED_LOCAL_KEY = "lecoookboook.managed-local-recipes.v1";
  const SETTINGS_FILE = "cookbook-settings.json";
  const FOLDER_TYPE = "application/vnd.google-apps.folder";
  const DRIVE_REQUEST_TIMEOUT = 60000;
  const photoExtensions = {
    "image/webp":"webp", "image/jpeg":"jpg", "image/png":"png", "image/gif":"gif", "image/avif":"avif"
  };
  let token = null;
  let rootFolderId = null;
  let currentAuthor = null;
  let ownsCookbook = false;
  let settingsFileId = null, settingsBaseline = null;
  const imageURLs = new Map();
  const backgroundImageURLs = new Map(), backgroundLoads = new Map();
  let driveSession = 0;
  let managedSession = null;
  let managedRecipes = [];
  let publishedPhotos = new Map();

  function readOnlyCatalog() { return window.LECOOOKBOOOK_CONFIG?.appsScriptCatalogMode==="read-only"; }
  function appsScriptMode() { return readOnlyCatalog()||Boolean(window.LECOOOKBOOOK_CONFIG?.appsScriptUrl); }
  function managedMode() { return appsScriptMode()||Boolean(window.LECOOOKBOOOK_CONFIG?.googleAuthBackendUrl); }

  const seed = [
    {id:"seed-chicken-curry",title:"Chicken Curry",origin:"India",cook_time:45,servings:4,rating:5,meat_type:"Poultry",pot_count:1,
      ingredients:[
        {name:"Chicken",quantity:"500 g",prep:"Cut into bite-sized pieces."},
        {name:"Onion",quantity:"1",prep:"Finely chop."},
        {name:"Garlic",quantity:"3 cloves",prep:"Mince."},
        {name:"Tomato",quantity:"2",prep:"Dice."}
      ],
      steps:[
        {action:"Cook",ingredient_ids:["chicken","onion","garlic"],heat:"high",duration:15},
        {action:"Simmer",ingredient_ids:["tomato"],heat:"medium",duration:25}
      ],
      image_paths:[""],imageEmoji:"🍛"},
    {id:"seed-pasta",title:"Creamy Tomato Pasta",origin:"Italy",cook_time:30,servings:4,rating:4,meat_type:"Vegetarian",pot_count:2,
      ingredients:[
        {name:"Pasta",quantity:"400 g"},
        {name:"Tomato",quantity:"4",prep:"Dice."},
        {name:"Cream",quantity:"200 ml"},
        {name:"Parmesan",quantity:"50 g",prep:"Finely grate."}
      ],
      steps:[
        {action:"Boil",ingredient_ids:["pasta"],heat:"high",duration:10},
        {action:"Cook",ingredient_ids:["tomato"],heat:"medium",duration:12},
        {action:"Add",ingredient_ids:["cream","parmesan"],heat:"low",duration:5}
      ],
      image_paths:[""],imageEmoji:"🍝"},
    {id:"seed-ratatouille",title:"Garden Ratatouille",origin:"France",cook_time:50,servings:4,rating:5,meat_type:"Vegan",pot_count:2,
      ingredients:[
        {name:"Bell Pepper",quantity:"2",prep:"Remove the seeds and dice."},
        {name:"Tomato",quantity:"5",prep:"Dice."},
        {name:"Onion",quantity:"1",prep:"Slice."},
        {name:"Garlic",quantity:"2 cloves",prep:"Mince."}
      ],
      steps:[
        {action:"Fry",ingredient_ids:["onion","garlic","bell-pepper"],heat:"medium",duration:15},
        {action:"Simmer",ingredient_ids:["tomato"],heat:"low",duration:25}
      ],image_paths:[""],imageEmoji:"🥘"}
  ];
  function readCache() {
    try {
      const cached=JSON.parse(localStorage.getItem(CACHE_KEY));
      return Array.isArray(cached)?cached:null;
    } catch { return null; }
  }
  function managedLocalRecipes() {
    try {
      const saved=JSON.parse(localStorage.getItem(MANAGED_LOCAL_KEY));
      if(Array.isArray(saved)) return saved;
    } catch { /* Known device-only recipes may still be in the legacy cache. */ }
    const local=localRecipeState();
    return (readCache()||[]).filter(recipe=>local.ids.has(recipe.id));
  }
  function getCache() {
    if(managedMode()) {
      const local=managedLocalRecipes();
      const sharedIds=new Set(managedRecipes.map(recipe=>recipe.id));
      const recipes=[...local.filter(recipe=>!sharedIds.has(recipe.id)),...managedRecipes];
      return recipes.map(recipe=>CookbookSettings.normalizeRecipe(recipe));
    }
    return (readCache()||seed).map(recipe=>CookbookSettings.normalizeRecipe(recipe));
  }
  function setCache(recipes) { localStorage.setItem(CACHE_KEY,JSON.stringify(recipes)); }
  function localRecipeState() {
    try {
      const state=JSON.parse(localStorage.getItem(LOCAL_RECIPES_KEY));
      return {ids:new Set(state?.ids||[]),reconciled:state?.reconciled===true};
    } catch { return {ids:new Set(),reconciled:false}; }
  }
  function saveLocalRecipeState(state) {
    localStorage.setItem(LOCAL_RECIPES_KEY,JSON.stringify({ids:[...state.ids],reconciled:state.reconciled}));
  }
  async function list() {
    if(managedMode()) return listManaged();
    if(!token) return getCache();
    const shared=await listFromDrive();
    const state=localRecipeState();
    if(!state.reconciled) {
      const sharedIds=new Set(shared.map(recipe=>recipe.id));
      const defaultSeeds=new Set(seed.map(recipe=>JSON.stringify(CookbookSettings.normalizeRecipe(recipe))));
      for(const recipe of readCache()||[]) {
        if(!sharedIds.has(recipe.id)&&!defaultSeeds.has(JSON.stringify(CookbookSettings.normalizeRecipe(recipe)))) state.ids.add(recipe.id);
      }
      state.reconciled=true;
    }
    const local=(readCache()||[]).filter(recipe=>state.ids.has(recipe.id)).map(recipe=>CookbookSettings.normalizeRecipe(recipe));
    const recipes=[...local,...shared.filter(recipe=>!state.ids.has(recipe.id))];
    setCache(recipes);
    saveLocalRecipeState(state);
    return recipes;
  }
  function mergeRecipe(existing,recipe,changes=recipe) {
    const merged={...existing,...recipe};
    // Keep an explicit note deletion intact through both cache and Drive merges.
    if(Object.hasOwn(changes,"advance_prep") && typeof changes.advance_prep==="boolean") {
      const note=changes.advance_prep===true && typeof changes.advance_prep_note==="string" ? changes.advance_prep_note.trim() : "";
      if(note) merged.advance_prep_note=note;
      else delete merged.advance_prep_note;
    }
    return merged;
  }
  function changesHumanMarker(requested,existing) {
    return typeof requested==="boolean"&&requested!==(existing?.human===true);
  }
  function preserveHumanMarker(recipe,existing) {
    if(existing&&Object.hasOwn(existing,"human")) recipe.human=existing.human;
    else delete recipe.human;
  }
  async function save(recipe) {
    if(managedMode()) return saveManaged(recipe);
    const shared=Boolean(token);
    const existing=getCache().find(item=>item.id===recipe.id);
    const requestedHuman=Object.hasOwn(recipe,"human")?recipe.human:undefined;
    if(requestedHuman!==undefined&&typeof requestedHuman!=="boolean") throw new TypeError("The Human marker must be a boolean when provided.");
    if(!shared&&changesHumanMarker(requestedHuman,existing)) throw humanMarkerPermissionError();
    const merged=mergeRecipe(existing,recipe);
    if(!shared) preserveHumanMarker(merged,existing);
    const normalized=CookbookSettings.normalizeRecipe(merged);
    const saved=shared ? await saveToDrive(normalized,recipe,requestedHuman) : normalized;
    const recipes=getCache();
    const index=recipes.findIndex(r=>r.id===saved.id);
    if(index>=0) recipes[index]=saved; else recipes.unshift(saved);
    try {
      setCache(recipes);
      const state=localRecipeState();
      if(shared) state.ids.delete(saved.id); else state.ids.add(saved.id);
      saveLocalRecipeState(state);
    } catch(cause) {
      if(!shared) throw cause;
      const error=new Error("The recipe was saved to Google Drive, but its browser copy could not be updated. Check browser storage and reload the cookbook.");
      error.recipeSaved=true;
      error.reason="recipeCacheWriteFailed";
      error.savedRecipe=saved;
      error.cause=cause;
      throw error;
    }
    return saved;
  }
  function recipeNotFoundError() {
    const error=new Error("Could not find this recipe. Reload the cookbook and try again.");
    error.reason="recipeNotFound";
    error.status=404;
    return error;
  }
  function readDriveRecipe(fileId) {
    return driveJson(`files/${encodeURIComponent(fileId)}?alt=media&supportsAllDrives=true`,{cache:"no-store"});
  }
  async function rate(id,rating) {
    if(typeof id!=="string"||!id.trim()) throw new TypeError("Choose a recipe to rate.");
    if(!Number.isInteger(rating)||rating<1||rating>5) throw new RangeError("Choose a whole number from 1 to 5 stars.");
    if(managedMode()) {
      const existing=getCache().find(recipe=>recipe.id===id);
      if(!existing) throw recipeNotFoundError();
      if(!canRateRecipe(existing)) throw recipePermissionError("rate");
      if(managedRecipes.some(recipe=>recipe.id===id)) {
        return updateManagedRecipe(await managedRequest(`${managedRecipePath(id)}/rating`,{method:"PATCH",body:{rating}}));
      }
      return saveManaged({...existing,rating},{local:true});
    }
    const session=driveSession,sessionToken=token,sessionRoot=rootFolderId;
    const shared=Boolean(sessionToken)&&!localRecipeState().ids.has(id);
    const assertSession=savedRecipe=>{
      if(session===driveSession&&sessionToken===token&&sessionRoot===rootFolderId) return;
      const error=new Error("The Google Drive connection changed before the rating finished. Reload the cookbook to check the saved rating.");
      error.reason="driveSessionChanged";
      if(savedRecipe) { error.recipeSaved=true;error.savedRecipe=savedRecipe; }
      throw error;
    };
    let updated;
    if(shared) {
      const location=(await recipeLocations()).find(location=>location.file.recipe.id===id);
      assertSession();
      if(!location) throw recipeNotFoundError();
      // Re-read the selected file after locating it; a cached recipe may be stale.
      const latest=await readDriveRecipe(location.file.id);
      assertSession();
      if(latest?.id!==id||typeof latest.title!=="string") throw recipeNotFoundError();
      updated={...latest,rating};
      if(latest.rating!==rating) {
        const blob=new Blob([JSON.stringify(updated,null,2)],{type:"application/json"});
        await uploadDriveFile({name:location.file.name,mimeType:"application/json"},blob,location.file.id);
        assertSession(updated);
      }
    } else {
      const existing=getCache().find(recipe=>recipe.id===id);
      if(!existing) throw recipeNotFoundError();
      updated={...existing,rating};
    }
    const recipes=[...getCache()];
    const index=recipes.findIndex(recipe=>recipe.id===id);
    if(index>=0) recipes[index]=updated; else recipes.unshift(updated);
    try {
      setCache(recipes);
      const state=localRecipeState();
      if(shared) state.ids.delete(id); else state.ids.add(id);
      saveLocalRecipeState(state);
    } catch(cause) {
      if(!shared) throw cause;
      const error=new Error("The rating was saved to Google Drive, but its browser copy could not be updated. Check browser storage and reload the cookbook.");
      error.recipeSaved=true;
      error.reason="recipeCacheWriteFailed";
      error.savedRecipe=updated;
      error.cause=cause;
      throw error;
    }
    return updated;
  }
  async function remove(id) {
    if(managedMode()) {
      const existing=getCache().find(recipe=>recipe.id===id);
      if(!existing) throw recipeNotFoundError();
      if(!canModifyRecipe(existing)) throw recipePermissionError("delete");
      let restored;
      if(managedRecipes.some(recipe=>recipe.id===id)) {
        const result=await managedRequest(managedRecipePath(id),{method:"DELETE"});
        managedRecipes=managedRecipes.filter(recipe=>recipe.id!==id);
        if(appsScriptMode()&&result?.recipe) restored=updateManagedRecipe(result.recipe);
      }
      const local=managedLocalRecipes();
      if(local.some(recipe=>recipe.id===id)) localStorage.setItem(MANAGED_LOCAL_KEY,JSON.stringify(local.filter(recipe=>recipe.id!==id)));
      releaseRecipeImages(id);
      if(restored) await loadManagedRecipeImages([restored]);
      return restored;
    }
    if(token) await deleteFromDrive(id);
    releaseRecipeImages(id);
    setCache(getCache().filter(r=>r.id!==id));
    const state=localRecipeState();
    state.ids.delete(id);
    saveLocalRecipeState(state);
  }

  async function initDrive(accessToken) {
    disconnectDrive();
    const folderId=window.LECOOOKBOOOK_CONFIG?.googleDriveFolderId;
    if(!folderId) throw new Error("The shared Google Drive folder is not configured.");
    token=accessToken;
    const session=driveSession;
    try {
      const fields=encodeURIComponent("id,mimeType,ownedByMe,capabilities(canAddChildren)");
      const folder=await driveJson(`files/${encodeURIComponent(folderId)}?fields=${fields}&supportsAllDrives=true`);
      assertDriveSession(session);
      if(folder?.mimeType!==FOLDER_TYPE) throw new Error("The configured Google Drive destination is not a folder.");
      if(!folder.capabilities?.canAddChildren) throw new Error("Your Google account needs edit access to the shared recipe folder.");
      rootFolderId=folderId;
      await loadDriveAuthor();
      await loadCookbookSettings();
      const recipes=await list();
      assertDriveSession(session);
      ownsCookbook=folder.ownedByMe===true;
      return recipes;
    } catch(error) {
      if(session===driveSession) disconnectDrive();
      throw error;
    }
  }
  function disconnectDrive() {
    driveSession++;
    token=null;
    rootFolderId=null;
    currentAuthor=null;
    ownsCookbook=false;
    settingsFileId=null;
    settingsBaseline=null;
    managedSession=null;
    managedRecipes=[];
    publishedPhotos.clear();
    for (const id of imageURLs.keys()) releaseRecipeImages(id);
    releaseBackgroundImage();
  }
  function publicPhoto(recipe,path) {
    return recipe&&!recipe.pending ? publishedPhotos.get(JSON.stringify([recipe.id,path])) : "";
  }
  function imageSource(recipeId, path) {
    const source=imageURLs.get(recipeId)?.get(path);
    if(source) return source;
    if(!managedSession) {
      const recipe=managedRecipes.find(item=>item.id===recipeId);
      if(recipe?.image_paths?.includes(path)) {
        if(appsScriptMode()) return CookbookConnection.catalogPhoto(path);
        if(managedImageName(path)) return CookbookConnection.endpoint(managedImagePath(recipeId,path));
      }
    }
    if(appsScriptMode()&&managedSession) return publicPhoto(managedRecipes.find(item=>item.id===recipeId),path)||"";
    return "";
  }
  function releaseRecipeImages(recipeId) {
    for (const url of imageURLs.get(recipeId)?.values() || []) URL.revokeObjectURL(url);
    imageURLs.delete(recipeId);
  }
  function releaseBackgroundImage() {
    for(const url of backgroundImageURLs.values()) URL.revokeObjectURL(url);
    backgroundImageURLs.clear();
    backgroundLoads.clear();
  }
  function backgroundFilename(file) {
    const name=file===undefined?(window.LECOOOKBOOOK_CONFIG?.appBackgroundFile||"default.png"):file;
    return typeof name==="string"&&name.trim()&&!/[\\/\u0000-\u001f]/.test(name)?name:"";
  }
  function appBackgroundImageSource(file) {
    return backgroundImageURLs.get(backgroundFilename(file))||"";
  }
  function queryValue(value) {
    return String(value).replace(/\\/g,"\\\\").replace(/'/g,"\\'");
  }
  function getCookbookSettings() { return CookbookSettings.get(); }
  async function loadCookbookSettings() {
    settingsFileId=await findDriveFileId(SETTINGS_FILE,rootFolderId);
    let settings;
    if(settingsFileId) settings=CookbookSettings.normalize(await driveJson(`files/${encodeURIComponent(settingsFileId)}?alt=media&supportsAllDrives=true`),{strict:true});
    else {
      // A new shared collection starts from defaults, never from an unrelated
      // browser's cached or unfinished settings edits.
      settings=CookbookSettings.normalize({});
      const saved=await uploadDriveFile({name:SETTINGS_FILE,mimeType:"application/json",parents:[rootFolderId]},new Blob([JSON.stringify(settings,null,2)],{type:"application/json"}));
      settingsFileId=saved.id;
    }
    CookbookSettings.set(settings);
    settingsBaseline=JSON.parse(JSON.stringify(settings));
    return getCookbookSettings();
  }
  function settingsConflict() {
    const error=new Error("The shared cookbook settings changed in Google Drive. Reconnect Drive and review the latest settings before saving again.");
    error.reason="cookbookSettingsConflict";
    error.status=409;
    return error;
  }
  async function readSharedCookbookSettings() {
    if(!settingsFileId||!settingsBaseline) await loadCookbookSettings();
    return CookbookSettings.normalize(await driveJson(`files/${encodeURIComponent(settingsFileId)}?alt=media&supportsAllDrives=true`),{strict:true});
  }
  async function publishCookbookSettings(settings) {
    const session=driveSession;
    await uploadDriveFile({name:SETTINGS_FILE,mimeType:"application/json"},new Blob([JSON.stringify(settings,null,2)],{type:"application/json"}),settingsFileId);
    assertDriveSession(session);
    CookbookSettings.set(settings);
    settingsBaseline=JSON.parse(JSON.stringify(settings));
    return getCookbookSettings();
  }
  async function saveCookbookSettings(draft) {
    if(managedMode()) {
      if(!canManageCookbook()) throw cookbookOwnerError("Only a cookbook administrator can change shared settings.");
      const settings=await managedRequest("/api/settings",{method:"PUT",body:{draft:CookbookSettings.normalize(draft,{strict:true}),baseline:settingsBaseline}});
      applyManagedSettings(settings);
      return getCookbookSettings();
    }
    const session=driveSession;
    if(!await verifyCookbookOwnership()) {
      throw cookbookOwnerError("Only the owner of the configured Google Drive folder can change shared cookbook settings.");
    }
    const proposed=CookbookSettings.normalize(draft,{strict:true});
    const remote=await readSharedCookbookSettings();
    assertDriveSession(session);
    const same=(first,second)=>JSON.stringify(first)===JSON.stringify(second);
    const merged={...remote,originColors:{...remote.originColors}};
    if(!same(proposed.categories,settingsBaseline.categories)) {
      if(!same(remote.categories,settingsBaseline.categories)&&!same(remote.categories,proposed.categories)) throw settingsConflict();
      merged.categories=proposed.categories;
    }
    for(const name of new Set([...Object.keys(settingsBaseline.originColors),...Object.keys(proposed.originColors)])) {
      const before=settingsBaseline.originColors[name],after=proposed.originColors[name];
      if(before===after) continue;
      if(remote.originColors[name]!==before&&remote.originColors[name]!==after) throw settingsConflict();
      if(after===undefined) delete merged.originColors[name]; else merged.originColors[name]=after;
    }
    return await publishCookbookSettings(CookbookSettings.normalize(merged,{strict:true}));
  }
  async function registerSharedCuisine(origin) {
    const colors=settingsBaseline?.originColors||{};
    const label=Inventory.originName(origin,Object.keys(colors));
    if(!label||Object.hasOwn(colors,label)) return;
    const session=driveSession;
    const remote=await readSharedCookbookSettings();
    assertDriveSession(session);
    const registered=CookbookSettings.withOrigin(remote,label);
    if(Object.keys(registered.originColors).length>Object.keys(remote.originColors).length) {
      await publishCookbookSettings(registered);
    } else {
      CookbookSettings.set(remote);
      settingsBaseline=JSON.parse(JSON.stringify(remote));
    }
  }
  function recipeStorageName(recipe={}) {
    const source=recipe.title || recipe.id || "recipe";
    const slug=String(source).trim().toLowerCase().replace(/[^a-z0-9]+/g,"-").replace(/^-|-$/g,"");
    return slug || "recipe";
  }
  function recipeStorageFileName(recipe={}) {
    return `${recipeStorageName(recipe)}.json`;
  }
  async function listFiles(q,fields) {
    const files=[];
    let pageToken;
    do {
      const params=new URLSearchParams({
        q,fields:`nextPageToken,files(${fields})`,supportsAllDrives:"true",includeItemsFromAllDrives:"true"
      });
      if(pageToken) params.set("pageToken",pageToken);
      const response=await driveJson(`files?${params}`);
      files.push(...(response.files||[]));
      pageToken=response.nextPageToken;
    } while(pageToken);
    return files;
  }
  function listFolders(parentId,name) {
    const nameFilter=name===undefined ? "" : ` and name='${queryValue(name)}'`;
    return listFiles(`mimeType='${FOLDER_TYPE}' and '${queryValue(parentId)}' in parents and trashed=false${nameFilter}`,"id,name,appProperties");
  }
  async function findOrCreateFolder(name,parentId) {
    const session=driveSession;
    const [existing]=await listFolders(parentId,name);
    assertDriveSession(session);
    if(existing) return existing.id;
    const created=await driveJson("files?supportsAllDrives=true&fields=id",{
      method:"POST",body:{name,mimeType:FOLDER_TYPE,parents:[parentId]}
    });
    return created.id;
  }
  async function createFolder(name,parentId,appProperties) {
    return (await driveJson("files?supportsAllDrives=true&fields=id",{
      method:"POST",body:{name,mimeType:FOLDER_TYPE,parents:[parentId],...(appProperties?{appProperties}:{})}
    })).id;
  }
  async function categoryFolder(recipe,recipesFolderId,locations) {
    const session=driveSession;
    const category=CookbookSettings.categoryName(recipe.category);
    const name=recipeStorageName({title:category});
    const digest=await crypto.subtle.digest("SHA-256",await new Blob([category]).arrayBuffer());
    const suffix=Array.from(new Uint8Array(digest).slice(0,8),byte=>byte.toString(16).padStart(2,"0")).join("");
    let collision=false;
    for(const candidate of [name,`${name}-${suffix}`]) {
      for(const folder of await listFolders(recipesFolderId,candidate)) {
        // An old recipe called Dinner is a recipe folder, not a category.
        if((await recipeFilesInFolder(folder.id)).length) continue;
        const marker=folder.appProperties?.cookbookCategory;
        const nested=locations.filter(location=>location.ancestorIds.includes(folder.id));
        if((marker&&marker!==category)||(!marker&&nested.some(location=>CookbookSettings.categoryName(location.file.recipe.category)!==category))) {
          collision=true;
          continue;
        }
        assertDriveSession(session);
        if(!marker) await driveJson(`files/${encodeURIComponent(folder.id)}?supportsAllDrives=true`,{method:"PATCH",body:{appProperties:{...folder.appProperties,cookbookCategory:category}}});
        return folder.id;
      }
    }
    assertDriveSession(session);
    return createFolder(collision?`${name}-${suffix}`:name,recipesFolderId,{cookbookCategory:category});
  }
  async function findDriveFileId(name, folderId) {
    const [file]=await listFiles(`name='${queryValue(name)}' and '${queryValue(folderId)}' in parents and trashed=false`,"id");
    return file?.id;
  }
  async function recipeFilesInFolder(folderId,files) {
    files=files||await listFiles(`'${queryValue(folderId)}' in parents and trashed=false`,"id,name,mimeType");
    const jsonFiles=files.filter(file=>
      file.mimeType==="application/json" || /\.json$/i.test(file.name||"")
    );
    const prioritized=jsonFiles.sort((a,b)=>{
      if(a.name==="recipe.json") return -1;
      if(b.name==="recipe.json") return 1;
      return String(a.name||"").localeCompare(String(b.name||""));
    });
    const recipes=[];
    for(const file of prioritized) {
      const recipe=await readDriveRecipe(file.id);
      if(typeof recipe?.id==="string"&&typeof recipe?.title==="string") recipes.push({id:file.id,name:file.name,recipe});
    }
    return recipes;
  }
  async function recipeLocations() {
    const locations=[],visited=new Set();
    async function visit(folder,parentId,ancestors=[]) {
      if(visited.has(folder.id)) return;
      visited.add(folder.id);
      const files=await listFiles(`'${queryValue(folder.id)}' in parents and trashed=false`,"id,name,mimeType");
      const ancestorIds=[...ancestors,folder.id];
      for(const file of await recipeFilesInFolder(folder.id,files)) locations.push({folder,parentId,file,ancestorIds});
      for(const child of files.filter(file=>file.mimeType===FOLDER_TYPE)) await visit(child,folder.id,ancestorIds);
    }
    for(const folder of await listFolders(rootFolderId)) {
      if(folder.name!=="backgrounds") await visit(folder,rootFolderId);
    }
    return locations;
  }
  async function driveRequest(url, options, readResponse) {
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),DRIVE_REQUEST_TIMEOUT);
    try {
      const response=await fetch(url,{...options,signal:controller.signal});
      return await readResponse(response);
    } catch(cause) {
      if(!controller.signal.aborted) throw cause;
      const error=new Error("Google Drive did not respond in time. Check your connection and whether the recipe was saved before trying again.");
      error.reason="driveRequestTimeout";
      error.cause=cause;
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }
  async function uploadDriveFile(metadata, media, fileId) {
    const metadataPart=new Blob([JSON.stringify(metadata)],{type:"application/json; charset=UTF-8"});
    const boundary=`lecoookboook-${crypto.randomUUID()}`;
    const contentType=`multipart/related; boundary=${boundary}`;
    const body=new Blob([
      `--${boundary}\r\nContent-Type: ${metadataPart.type}\r\n\r\n`,metadataPart,
      `\r\n--${boundary}\r\nContent-Type: ${media.type||"application/octet-stream"}\r\n\r\n`,media,
      `\r\n--${boundary}--\r\n`
    ],{type:contentType});
    const path=fileId?`/${encodeURIComponent(fileId)}`:"";
    return driveRequest(`https://www.googleapis.com/upload/drive/v3/files${path}?uploadType=multipart&supportsAllDrives=true`,{
      method:fileId?"PATCH":"POST",
      headers:{Authorization:`Bearer ${token}`,"Content-Type":contentType},
      body
    },async response=>{
      if(!response.ok) {
        let reason;
        try { reason=(await response.json()).error?.errors?.[0]?.reason; } catch {}
        const error=new Error(`Could not save ${metadata.name} to Google Drive (${response.status}${reason?`: ${reason}`:""}).`);
        error.status=response.status;
        error.reason=reason;
        throw error;
      }
      return await response.json();
    });
  }
  async function driveJson(path,{method="GET",body,cache}={}) {
    return driveRequest(`https://www.googleapis.com/drive/v3/${path}`,{
      method,
      headers:{
        Authorization:`Bearer ${token}`,
        ...(body?{"Content-Type":"application/json"}:{})
      },
      ...(body?{body:JSON.stringify(body)}:{}),
      ...(cache?{cache}:{})
    },async response=>{
      let result;
      const text=await response.text();
      if(text) {
        try { result=JSON.parse(text); } catch { result=null; }
      }
      if(!response.ok) {
        const detail=result?.error;
        const reason=detail?.errors?.[0]?.reason;
        const error=new Error(detail?.message||`Google Drive request failed (${response.status}).`);
        error.status=response.status;
        error.reason=reason;
        error.result=result;
        throw error;
      }
      return result||{};
    });
  }
  async function loadDriveAuthor() {
    const session=driveSession;
    const response=await fetch("https://www.googleapis.com/oauth2/v3/userinfo",{
      headers:{Authorization:`Bearer ${token}`}
    });
    if(!response.ok) return;
    let identity;
    try { identity=await response.json(); } catch { return; }
    assertDriveSession(session);
    currentAuthor=identity.email||identity.id||identity.name||null;
  }
  function assertDriveSession(session) {
    if(session===driveSession) return;
    const error=new Error("The Google Drive connection changed. Reconnect Drive and check the last change before retrying.");
    error.reason="driveSessionChanged";
    throw error;
  }
  function canManageCookbook() {
    if(managedMode()) return managedSession?.actor.role==="admin";
    return Boolean(token&&rootFolderId&&ownsCookbook);
  }
  async function verifyCookbookOwnership() {
    if(!canManageCookbook()) return false;
    const session=driveSession;
    const folder=await driveJson(`files/${encodeURIComponent(rootFolderId)}?fields=ownedByMe&supportsAllDrives=true`,{cache:"no-store"});
    assertDriveSession(session);
    ownsCookbook=folder.ownedByMe===true;
    return ownsCookbook;
  }
  function recipePermissionError(action) {
    const error=new Error(`Only the recipe author or cookbook owner can ${action} this recipe.`);
    error.status=403;
    error.reason="recipeOwnedByAnotherAuthor";
    return error;
  }
  function cookbookOwnerError(message) {
    const error=new Error(message);
    error.reason="cookbookOwnerRequired";
    error.status=403;
    return error;
  }
  function humanMarkerPermissionError() {
    return cookbookOwnerError("Only the owner of the configured Google Drive folder can change the Human marker.");
  }
  function isRecipeAuthor(recipe) {
    if(managedMode()) return managedSession?.actor.role==="writer"&&canModifyRecipe(recipe);
    if(!token) return true;
    if(!recipe?.author) return true;
    return Boolean(currentAuthor&&recipe.author===currentAuthor);
  }
  function canModifyRecipe(recipe) {
    if(readOnlyCatalog()) return false;
    if(managedMode()) {
      const shared=managedRecipes.find(item=>item.id===recipe?.id);
      if(shared) return canCreateRecipe()&&shared.canModify===true;
      return canCreateRecipe()||(!managedSession&&managedLocalRecipes().some(item=>item.id===recipe?.id));
    }
    return canManageCookbook()||isRecipeAuthor(recipe);
  }
  function canCreateRecipe() {
    return !readOnlyCatalog()&&(!managedMode()||["writer","admin"].includes(managedSession?.actor.role));
  }
  function canRateRecipe(recipe) { return !managedMode()||canModifyRecipe(recipe); }
  async function withRecipeAuthor(recipe,existing,verifiedOwner) {
    const author=existing?.author;
    const needsOwner=existing&&(!isRecipeAuthor(existing)||(recipe.author&&recipe.author!==currentAuthor&&recipe.author!==author));
    if(needsOwner&&!verifiedOwner&&!await verifyCookbookOwnership()) throw recipePermissionError("modify");
    if(!existing&&recipe.author&&recipe.author!==currentAuthor) throw recipePermissionError("modify");
    if(!currentAuthor&&!author) throw new Error("Could not verify the signed-in Google account.");
    return {...recipe,author:author||currentAuthor};
  }
  async function readSelectedDriveRecipe(fileId,id,session) {
    const latest=await readDriveRecipe(fileId);
    assertDriveSession(session);
    if(latest?.id!==id||typeof latest.title!=="string") throw recipeNotFoundError();
    return latest;
  }
  async function saveToDrive(recipe,changes,requestedHuman) {
    const session=driveSession;
    const locations=await recipeLocations();
    assertDriveSession(session);
    const existing=locations.find(location=>location.file.recipe.id===recipe.id);
    // Validate the actual shared document too, even when the browser cache has
    // stale author data or the caller omits its author field.
    const fileId=existing?.file.id;
    const remote=fileId&&typeof requestedHuman==="boolean"?await readSelectedDriveRecipe(fileId,recipe.id,session):existing?.file.recipe;
    const changeHuman=changesHumanMarker(requestedHuman,remote);
    if(changeHuman&&!await verifyCookbookOwnership()) throw humanMarkerPermissionError();
    const merged=mergeRecipe(remote,recipe,changes);
    if(!changeHuman) preserveHumanMarker(merged,remote);
    recipe=CookbookSettings.normalizeRecipe(await withRecipeAuthor(merged,remote,changeHuman));
    assertDriveSession(session);
    await registerSharedCuisine(recipe.origin);
    assertDriveSession(session);
    const recipesFolderId=await findOrCreateFolder("recipes",rootFolderId);
    assertDriveSession(session);
    const categoryFolderId=await categoryFolder(recipe,recipesFolderId,locations);
    assertDriveSession(session);
    let folderId=existing?.folder.id;
    if(!folderId) {
      const name=recipeStorageName(recipe);
      for(const folder of await listFolders(categoryFolderId,name)) {
        if(!(await recipeFilesInFolder(folder.id)).length) { folderId=folder.id; break; }
      }
      assertDriveSession(session);
      folderId=folderId||await createFolder(name,categoryFolderId);
    }
    const driveRecipe={...recipe,image_paths:[...(recipe.image_paths||[])]};
    for(let i=0;i<(recipe.image_paths||[]).length;i++){
      const image=recipe.image_paths[i];
      if(!image?.startsWith("data:image/")) continue;
      const blob=await (await fetch(image)).blob();
      const digest=await crypto.subtle.digest("SHA-256",await blob.arrayBuffer());
      const hash=Array.from(new Uint8Array(digest),byte=>byte.toString(16).padStart(2,"0")).join("");
      const filename=`image-${hash}.${photoExtensions[blob.type]||"webp"}`;
      const imageFileId=await findDriveFileId(filename,folderId);
      assertDriveSession(session);
      if(!imageFileId) await uploadDriveFile({name:filename,mimeType:blob.type||"image/webp",parents:[folderId]},blob);
      driveRecipe.image_paths[i]=filename;
    }
    assertDriveSession(session);
    if(changeHuman) {
      if(!await verifyCookbookOwnership()) throw humanMarkerPermissionError();
    } else if(fileId) {
      // The Human marker may change while this save prepares folders and photos.
      const latest=await readSelectedDriveRecipe(fileId,recipe.id,session);
      preserveHumanMarker(driveRecipe,latest);
    }
    const filename=recipeStorageFileName(recipe);
    const blob=new Blob([JSON.stringify(driveRecipe,null,2)],{type:"application/json"});
    assertDriveSession(session);
    await uploadDriveFile({name:filename,mimeType:"application/json",parents:fileId?undefined:[folderId]},blob,fileId);
    assertDriveSession(session);
    // The recipe and its photographs remain reachable at their old location
    // until the new JSON has been safely uploaded. Move the same folder last.
    const sharedLegacyFolder=existing&&locations.some(location=>location.file.recipe.id!==recipe.id&&location.ancestorIds.includes(existing.folder.id));
    if(existing&&!sharedLegacyFolder&&(existing.parentId!==categoryFolderId||existing.folder.name!==recipeStorageName(recipe))) {
      const params=new URLSearchParams({supportsAllDrives:"true"});
      if(existing.parentId!==categoryFolderId) {
        params.set("addParents",categoryFolderId);
        params.set("removeParents",existing.parentId);
      }
      try {
        await driveJson(`files/${encodeURIComponent(folderId)}?${params}`,{method:"PATCH",body:{name:recipeStorageName(recipe)}});
      } catch(error) {
        error.recipeSaved=true;
        error.savedRecipe=driveRecipe;
        error.message=`The recipe JSON was saved, but its folder could not be moved or renamed. It is still available at its previous location. Save again to finish organizing it. ${error.message}`;
        throw error;
      }
    }
    assertDriveSession(session);
    return driveRecipe;
  }
  async function loadRecipeImages(recipe, folderId) {
    const names=(recipe.image_paths||[]).filter(path=>
      typeof path==="string" && /^[^/:\\]+\.(?:webp|png|jpe?g|gif|avif)$/i.test(path)
    );
    if(!names.length) return;
    const files=await listFiles(`'${queryValue(folderId)}' in parents and trashed=false`,"id,name");
    const downloaded=new Map();
    const sessionToken=token;
    await Promise.allSettled([...new Set(names)].map(async name=>{
      const file=files.find(candidate=>candidate.name===name);
      if(!file) return;
      const response=await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(file.id)}?alt=media&supportsAllDrives=true`,{
        headers:{Authorization:`Bearer ${sessionToken}`}
      });
      if(!response.ok) return;
      const blob=await response.blob();
      if(blob.type.startsWith("image/") && blob.type!=="image/svg+xml") downloaded.set(name,URL.createObjectURL(blob));
    }));
    if(token!==sessionToken) {
      for(const src of downloaded.values()) URL.revokeObjectURL(src);
      return;
    }
    releaseRecipeImages(recipe.id);
    imageURLs.set(recipe.id,downloaded);
  }
  async function loadAppBackgroundImage(file) {
    const filename=backgroundFilename(file);
    if(managedSession) return managedImage(filename,`/api/background?${new URLSearchParams({name:filename})}`);
    if(!filename||!token||!rootFolderId) return "";
    if(backgroundImageURLs.has(filename)) return backgroundImageURLs.get(filename);
    if(backgroundLoads.has(filename)) return backgroundLoads.get(filename);
    const session=driveSession,sessionToken=token,sessionRoot=rootFolderId;
    const active=()=>driveSession===session&&token===sessionToken&&rootFolderId===sessionRoot;
    const request=(async()=>{
      const [backgroundsFolder]=await listFolders(sessionRoot,"backgrounds");
      if(!active()||!backgroundsFolder) return "";
      const [imageFile]=await listFiles(`name='${queryValue(filename)}' and '${queryValue(backgroundsFolder.id)}' in parents and trashed=false`,"id");
      if(!active()||!imageFile) return "";
      const response=await fetch(`https://www.googleapis.com/drive/v3/files/${encodeURIComponent(imageFile.id)}?alt=media&supportsAllDrives=true`,{
        headers:{Authorization:`Bearer ${sessionToken}`}
      });
      if(!active()||!response.ok) return "";
      const blob=await response.blob();
      if(!active()||!blob.size||!blob.type.startsWith("image/")||blob.type==="image/svg+xml") return "";
      const objectURL=URL.createObjectURL(blob);
      if(!active()) { URL.revokeObjectURL(objectURL); return ""; }
      backgroundImageURLs.set(filename,objectURL);
      return objectURL;
    })();
    backgroundLoads.set(filename,request);
    try { return await request; }
    finally { if(backgroundLoads.get(filename)===request) backgroundLoads.delete(filename); }
  }
  async function listFromDrive() {
    const recipes=[];
    const photos=[];
    const seen=new Set();
    for(const {folder,file} of await recipeLocations()) {
      const recipe=CookbookSettings.normalizeRecipe(file.recipe);
      if(seen.has(recipe.id)) continue;
      seen.add(recipe.id);
      recipes.push(recipe);
      photos.push(loadRecipeImages(recipe,folder.id));
    }
    await Promise.allSettled(photos);
    return recipes;
  }
  async function deleteFromDrive(id) {
    const session=driveSession;
    const locations=(await recipeLocations()).filter(location=>location.file.recipe.id===id);
    assertDriveSession(session);
    // Authorize every matching document before deleting any copy.
    if(locations.some(({file})=>!isRecipeAuthor(file.recipe))&&!await verifyCookbookOwnership()) {
      throw recipePermissionError("delete");
    }
    for(const {folder,file:recipeFile} of locations) {
      const otherRecipes=(await recipeFilesInFolder(folder.id)).filter(file=>file.id!==recipeFile.id&&file.recipe.id!==id);
      const folderFiles=await listFiles(`'${queryValue(folder.id)}' in parents and trashed=false`,"id,mimeType");
      if(otherRecipes.length||folderFiles.some(file=>file.mimeType===FOLDER_TYPE)) {
        await trashDriveFile(recipeFile.id,session);
        continue;
      }
      for(const file of folderFiles) {
        await trashDriveFile(file.id,session);
      }
      await trashDriveFile(folder.id,session);
    }
    assertDriveSession(session);
  }
  function trashDriveFile(id,session) {
    assertDriveSession(session);
    return driveJson(`files/${encodeURIComponent(id)}?supportsAllDrives=true`,{method:"PATCH",body:{trashed:true}});
  }
  function managedRecipePath(id) { return `/api/recipes/${encodeURIComponent(id)}`; }
  function managedImagePath(id,name) {
    return `${managedRecipePath(id)}/image?${new URLSearchParams({name})}`;
  }
  function managedImageName(path) {
    return typeof path==="string"&&/^[^/:\\]+\.(?:webp|png|jpe?g|gif|avif)$/i.test(path);
  }
  async function managedRequest(path,options) {
    const session=driveSession;
    const result=await CookbookConnection.request(path,{...options,token:managedSession?.token});
    assertDriveSession(session);
    return result;
  }
  function applyManagedSettings(settings) {
    const checked=CookbookSettings.normalize(settings,{strict:true});
    CookbookSettings.set(checked,{persist:Boolean(managedSession)});
    settingsBaseline=checked;
  }
  async function initManaged(session=null) {
    disconnectDrive();
    managedSession=readOnlyCatalog()?null:session;
    const connection=driveSession;
    try { return await listManaged(); }
    catch(error) {
      if(connection===driveSession) disconnectDrive();
      throw error;
    }
  }
  async function listManaged() {
    const session=driveSession;
    const publicCatalog=appsScriptMode()&&managedSession?CookbookConnection.loadPublicCatalog().catch(()=>null):null;
    const [{recipes,settings},snapshot]=await Promise.all([managedRequest("/api/cookbook"),publicCatalog]);
    assertDriveSession(session);
    if(Array.isArray(snapshot?.photos)) {
      publishedPhotos=new Map(snapshot.photos.flatMap(photo=>{
        const source=CookbookConnection.catalogPhoto(photo?.path);
        return source&&typeof photo.recipeId==="string"&&managedImageName(photo.name)
          ? [[JSON.stringify([photo.recipeId,photo.name]),source]] : [];
      }));
    }
    applyManagedSettings(settings);
    managedRecipes=recipes.map(recipe=>CookbookSettings.normalizeRecipe(recipe));
    if(managedSession) await loadManagedRecipeImages(managedRecipes);
    assertDriveSession(session);
    return getCache();
  }
  function updateManagedRecipe(recipe) {
    const updated=CookbookSettings.normalizeRecipe(recipe);
    managedRecipes=[updated,...managedRecipes.filter(item=>item.id!==updated.id)];
    return updated;
  }
  async function publishRecipe(recipe) {
    if(!appsScriptMode()||!canManageCookbook()||!recipe.pending||typeof recipe.pendingRevision!=="string") {
      throw recipePermissionError("publish");
    }
    const result=await managedRequest(`${managedRecipePath(recipe.id)}/publish`,{method:"POST",body:{revision:recipe.pendingRevision}});
    return updateManagedRecipe(result);
  }
  async function saveManaged(recipe,{local=false}={}) {
    const existing=getCache().find(item=>item.id===recipe.id);
    if(existing?!canModifyRecipe(existing):!canCreateRecipe()) throw recipePermissionError("save");
    const merged=mergeRecipe(existing,recipe);
    if(!managedSession||local) {
      if(changesHumanMarker(recipe.human,existing)) throw humanMarkerPermissionError();
      preserveHumanMarker(merged,existing);
      const updated=CookbookSettings.normalizeRecipe(merged);
      localStorage.setItem(MANAGED_LOCAL_KEY,JSON.stringify([updated,...managedLocalRecipes().filter(item=>item.id!==updated.id)]));
      return updated;
    }
    const creating=!managedRecipes.some(item=>item.id===recipe.id);
    const path=creating?"/api/recipes":managedRecipePath(recipe.id);
    const session=driveSession;
    let updated;
    try { updated=updateManagedRecipe(await managedRequest(path,{method:creating?"POST":"PUT",body:CookbookSettings.normalizeRecipe(merged)})); }
    catch(error) {
      if(session===driveSession&&error.savedRecipe) error.savedRecipe=updateManagedRecipe(error.savedRecipe);
      throw error;
    }
    const localRecipes=managedLocalRecipes();
    if(localRecipes.some(item=>item.id===updated.id)) {
      try { localStorage.setItem(MANAGED_LOCAL_KEY,JSON.stringify(localRecipes.filter(item=>item.id!==updated.id))); }
      catch(cause) { throw Object.assign(new Error("The recipe was saved, but its device-only copy could not be removed."),{recipeSaved:true,savedRecipe:updated,reason:"recipeCacheWriteFailed",cause}); }
    }
    await loadManagedRecipeImages([updated]);
    assertDriveSession(session,updated);
    return updated;
  }
  async function loadManagedRecipeImages(recipes) {
    const session=driveSession;
    const albums=recipes.map(recipe=>({recipe,images:new Map()}));
    const requests=albums.flatMap(({recipe,images})=>[...new Set(recipe.image_paths||[])]
      .filter(name=>managedImageName(name)&&!publicPhoto(recipe,name))
      .map(name=>({id:recipe.id,name,images})));
    const batchSize=appsScriptMode()?4:Math.max(1,requests.length);
    for(let start=0;start<requests.length&&session===driveSession;start+=batchSize) {
      await Promise.allSettled(requests.slice(start,start+batchSize).map(async ({id,name,images})=>{
        const blob=await managedRequest(managedImagePath(id,name),{binary:true});
        if(blob.type.startsWith("image/")&&blob.type!=="image/svg+xml") images.set(name,URL.createObjectURL(blob));
      }));
    }
    for(const {recipe,images} of albums) {
      if(session!==driveSession) {
        for(const url of images.values()) URL.revokeObjectURL(url);
      } else {
        releaseRecipeImages(recipe.id);
        imageURLs.set(recipe.id,images);
      }
    }
  }
  function managedImage(name,path) {
    if(!name) return "";
    if(backgroundImageURLs.has(name)) return backgroundImageURLs.get(name);
    if(backgroundLoads.has(name)) return backgroundLoads.get(name);
    const session=driveSession;
    const pending=managedRequest(path,{binary:true}).then(blob=>{
      if(session!==driveSession||!blob.size||!blob.type.startsWith("image/")||blob.type==="image/svg+xml") return "";
      const source=URL.createObjectURL(blob);
      backgroundImageURLs.set(name,source);
      return source;
    }).catch(error=>{ if(error.status===404) return ""; throw error; }).finally(()=>{
      if(backgroundLoads.get(name)===pending) backgroundLoads.delete(name);
    });
    backgroundLoads.set(name,pending);
    return pending;
  }
  return {
    list,save,rate,remove,publishRecipe,initDrive,initManaged,disconnectDrive,getCache,imageSource,
    isRecipeAuthor,canModifyRecipe,canCreateRecipe,canRateRecipe,canManageCookbook,getAuthor:()=>managedSession?.actor.email||currentAuthor,loadAppBackgroundImage,appBackgroundImageSource,
    getCookbookSettings,saveCookbookSettings
  };
})();
