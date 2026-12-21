const AppsScriptDrive = (() => {
  const maxDocument = 2 * 1024 * 1024;
  const maxPhoto = 8 * 1024 * 1024;
  const settingsName = "cookbook-settings.json";
  const recordName = "contribution.json";
  const folderId = /^[a-zA-Z0-9_-]+$/;
  const assetName = /^[^/:\\\x00-\x1f\x7f]+\.(?:png|webp|jpe?g|gif|avif)$/i;
  const formats = Object.freeze({"image/png":"png", "image/jpeg":"jpg", "image/gif":"gif", "image/webp":"webp", "image/avif":"avif"});
  const recipeText = ["title", "category", "origin", "cuisine", "meat_type", "imageEmoji", "advance_prep_note"];
  const recipeNumbers = ["schema_version", "rating", "cook_time", "servings", "pot_count"];
  const recipeFlags = ["advance_prep", "spicy", "human"];
  const ingredientText = ["id", "name", "prep", "section"];
  const stepText = ["action", "stage", "heat", "section"];
  const stepNumbers = ["duration", "duration_seconds"];
  const defaultCategories = ["Dinner", "Breakfast", "Starter", "Dessert", "Drink", "Sauce", "Bread"];
  const defaultColors = {India:"#FF9933", France:"#0055A4", Italy:"#009246"};
  const text = value => typeof value === "string";
  const number = value => Number.isFinite(value) || (text(value) && value.trim() !== "" && Number.isFinite(Number(value)));
  const flag = value => typeof value === "boolean";
  const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
  const textList = value => Array.isArray(value) && value.every(text);
  const tagList = value => text(value) || textList(value);
  const has = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
  const validId = id => text(id) && Boolean(id.trim()) && !/[\x00-\x1f\x7f]/.test(id) && id.length <= 512;
  const isRecipe = value => object(value) && validId(value.id) && text(value.title);
  const isPreparedComponent = value => object(value) && validId(value.id) && text(value.name) && Boolean(value.name.trim());
  const externalPhoto = path => !/[\\\x00-\x1f\x7f]/.test(path) && /^https?:\/\/[^\s/@:]+(?::\d+)?(?:[/?#][^\s]*)?$/i.test(path);
  const slug = value => value.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 100) || "recipe";

  function failure(status, reason, message) {
    return Object.assign(new Error(message), {status, reason});
  }

  function invalid(message) { return failure(400, "invalidRecipe", message); }
  function missing() { return failure(404, "recipeNotFound", "This recipe is no longer available."); }
  function missingPhoto() { return failure(404, "assetNotFound", "This photo is no longer available."); }
  function conflict(message) { return failure(409, "recipeConflict", message); }

  function requireActor(actor) {
    if (!text(actor?.sub) || !actor.sub || !text(actor.email) || !actor.email || !["reader", "writer", "admin"].includes(actor.role)) {
      throw failure(401, "sessionRequired", "Sign in to open contributor tools.");
    }
  }

  function requireWriter(actor) {
    requireActor(actor);
    if (actor.role === "reader") throw failure(403, "readerOnly", "Only approved contributors can save recipe changes.");
  }

  function requireAdmin(actor) {
    requireActor(actor);
    if (actor.role !== "admin") throw failure(403, "cookbookAdminRequired", "Only a cookbook admin can complete this action.");
  }

  function locked(operation) {
    const lock = LockService.getScriptLock();
    if (!lock.tryLock(5000)) throw failure(503, "busy", "Another cookbook save is running. Please retry.");
    try { return operation(); }
    finally { lock.releaseLock(); }
  }

  function all(iterator) {
    const results = [];
    while (iterator.hasNext()) results.push(iterator.next());
    return results;
  }

  function live(iterator) { return all(iterator).filter(item => !item.isTrashed()); }

  function under(item, rootId, visited = new Set()) {
    const id = item.getId();
    if (id === rootId) return !item.isTrashed();
    if (item.isTrashed() || visited.has(id)) return false;
    visited.add(id);
    return all(item.getParents()).some(parent => under(parent, rootId, visited));
  }

  function openFolder(id) {
    try {
      const folder = DriveApp.getFolderById(id);
      if (folder.isTrashed()) throw new Error("Missing folder");
      return folder;
    } catch { throw failure(503, "driveUnavailable", "The cookbook's Drive folder is unavailable."); }
  }

  function cookbookFolder(config) {
    const id = config?.driveFolderId;
    if (!folderId.test(id || "") || id === "root") {
      throw failure(503, "storageNotConfigured", "Configure the cookbook's Drive folder.");
    }
    return openFolder(id);
  }

  function targets(config) {
    const id = config?.draftsFolderId;
    if (!folderId.test(id || "") || id === "root") {
      throw failure(503, "storageNotConfigured", "Configure the private contribution folder.");
    }
    const root = cookbookFolder(config);
    const drafts = openFolder(id);
    if (under(drafts, root.getId()) || under(root, drafts.getId())) {
      throw failure(503, "storageNotConfigured", "Use a separate private folder outside the cookbook for contributions.");
    }
    const ownerEmail = drafts.getOwner()?.getEmail();
    if (!ownerEmail || drafts.getSharingAccess() !== DriveApp.Access.PRIVATE ||
        drafts.getViewers().length || drafts.getEditors().some(editor => editor.getEmail() !== ownerEmail)) {
      throw failure(503, "draftsNotPrivate", "Remove sharing from the private contributions folder.");
    }
    return {root, drafts};
  }

  function keyed(text) {
    const bytes = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, text, Utilities.Charset.UTF_8);
    return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, "");
  }

  function jsonFile(file) {
    const mime = file.getMimeType();
    return mime === "application/json" || (["text/plain", "application/octet-stream"].includes(mime) && /\.json$/i.test(file.getName()));
  }

  function readJson(file) {
    if (file.getSize() > maxDocument) return null;
    try { return JSON.parse(file.getBlob().getDataAsString("UTF-8")); }
    catch (error) {
      if (error instanceof SyntaxError) return null;
      throw error;
    }
  }

  function writeJson(folder, file, name, value) {
    const contents = JSON.stringify(value);
    const blob = Utilities.newBlob(contents, "application/json", name);
    if (blob.getBytes().length > maxDocument) throw failure(413, "recipeTooLarge", "This cookbook document is too large to save.");
    return file ? file.setContent(contents) : folder.createFile(blob);
  }

  function unique(iterator, message) {
    const items = live(iterator);
    if (items.length > 1) throw conflict(message);
    return items[0] || null;
  }

  function scan(root, privateFolderId) {
    const records = new Map();
    const seen = new Set();
    function visit(folder) {
      if (folder.getId() === privateFolderId) {
        throw failure(503, "storageNotConfigured", "Move the private contributions folder outside the cookbook.");
      }
      if (seen.has(folder.getId())) return;
      seen.add(folder.getId());
      const files = live(folder.getFiles()).filter(jsonFile);
      files.sort((a, b) => Number(b.getName() === "recipe.json") - Number(a.getName() === "recipe.json")
        || a.getName().localeCompare(b.getName()) || a.getId().localeCompare(b.getId()));
      for (const file of files) {
        if (folder.getId() === root.getId() && file.getName() === settingsName) continue;
        const recipe = readJson(file);
        if (!isRecipe(recipe)) continue;
        const locations = records.get(recipe.id) || [];
        locations.push({recipe, folder, file});
        records.set(recipe.id, locations);
      }
      const subfolders = live(folder.getFolders());
      subfolders.sort((a, b) => a.getName().localeCompare(b.getName()) || a.getId().localeCompare(b.getId()));
      for (const child of subfolders) {
        if (folder.getId() !== root.getId() || child.getName() !== "backgrounds") visit(child);
      }
    }
    visit(root);
    return records;
  }

  function select(entry, strings, numbers = [], flags = [], strict = false) {
    const result = {};
    for (const [fields, check] of [[strings, text], [numbers, number], [flags, flag]]) {
      for (const key of fields) {
        if (check(entry[key])) result[key] = entry[key];
        else if (strict && entry[key] != null) throw invalid(`The recipe has an invalid ${key} field.`);
      }
    }
    return result;
  }

  function rows(value, mapper, strict) {
    if (strict && (!Array.isArray(value) || !value.every(object))) throw invalid("Use a list of ingredient or step rows.");
    return Array.isArray(value) ? value.filter(object).map(mapper) : [];
  }

  function recipeFields(input, strict = false) {
    const fields = select(input, recipeText, recipeNumbers, recipeFlags, strict);
    if (!strict || input.ingredients !== undefined) fields.ingredients = rows(input.ingredients, ingredient => {
      const row = select(ingredient, ingredientText, [], [], strict);
      const tags = ingredient.tags ?? ingredient.ingredient?.tags;
      if (text(ingredient.quantity) || number(ingredient.quantity)) row.quantity = ingredient.quantity;
      else if (strict && ingredient.quantity != null) throw invalid("An ingredient quantity must be text or a number.");
      if (tagList(tags)) row.tags = tags;
      else if (strict && tags != null) throw invalid("Ingredient tags must be names.");
      if (strict && !row.name?.trim()) throw invalid("Give each ingredient a name.");
      return row;
    }, strict);
    if (!strict || input.steps !== undefined) {
      const prepared = new Set();
      fields.steps = rows(input.steps, step => {
        const row = select(step, stepText, stepNumbers, [], strict);
        if (textList(step.ingredient_ids)) row.ingredient_ids = step.ingredient_ids;
        else if (strict && step.ingredient_ids != null) throw invalid("Step ingredient links must be ingredient IDs.");
        if (textList(step.prepared_ids)) {
          if (strict && step.prepared_ids.some(id => !prepared.has(id))) {
            throw invalid("A step can only use prepared components from earlier steps.");
          }
          row.prepared_ids = step.prepared_ids;
        } else if (strict && step.prepared_ids != null) throw invalid("Prepared component links must be prepared component IDs.");
        if (isPreparedComponent(step.produces)) {
          if (strict && prepared.has(step.produces.id)) throw invalid("Each prepared component needs a unique ID.");
          prepared.add(step.produces.id);
          row.produces = {id:step.produces.id, name:step.produces.name};
        } else if (strict && step.produces != null) throw invalid("A prepared component needs an ID and a name.");
        return row;
      }, strict);
    }
    return fields;
  }

  function visible(recipe, canModify = false, pendingRevision = null) {
    const image_paths = Array.isArray(recipe.image_paths)
      ? recipe.image_paths.filter(path => text(path) && (assetName.test(path) || externalPhoto(path))) : [];
    return {id:recipe.id, ...recipeFields(recipe), image_paths, canModify, ...(pendingRevision && {pending:true, pendingRevision})};
  }

  function pendingView(pending) {
    return visible(pending.recipe, true, keyed(JSON.stringify(pending)));
  }

  function settingShape(value, strict = false) {
    const invalidSettings = () => failure(strict ? 400 : 502, "invalidCookbookSettings", "Use valid category names and cuisine colors.");
    if (!object(value) || (value.schema_version !== undefined && value.schema_version !== 1)) throw invalidSettings();
    const categories = value.categories === undefined ? defaultCategories : value.categories;
    const originColors = value.originColors === undefined ? defaultColors : value.originColors;
    if (!textList(categories) || !object(originColors)) throw invalidSettings();
    const names = new Map();
    for (const item of categories) {
      const label = item.normalize("NFKC").trim().replace(/\s+/g, " ");
      if (!label || label.length > 80 || /[\/\\\x00-\x1f\x7f]/.test(label)) throw invalidSettings();
      const key = label.toLowerCase();
      if (key !== "uncategorized" && !names.has(key)) names.set(key, label);
    }
    const colors = Object.entries(originColors).map(([name, color]) => {
      if (!name.trim() || !text(color) || !/^#[a-f0-9]{6}$/i.test(color)) throw invalidSettings();
      return [name, color.toUpperCase()];
    });
    return {schema_version:1, categories:[...names.values()], originColors:Object.fromEntries(colors)};
  }

  function readSettings(root) {
    const file = unique(root.getFilesByName(settingsName), "The cookbook has duplicate settings files.");
    const raw = file ? readJson(file) : {};
    return {file, raw, value:settingShape(raw)};
  }

  function recordFor(drafts, id, create = false) {
    const name = `recipe-${keyed(id)}`;
    let folder = unique(drafts.getFoldersByName(name), "There are duplicate private contributions for this recipe.");
    if (!folder && create) folder = drafts.createFolder(name);
    if (!folder) return null;
    const file = unique(folder.getFilesByName(recordName), "There are duplicate private contribution records.");
    const record = file && readJson(file);
    if (file && (record?.id !== id || !text(record.owner))) {
      throw failure(502, "invalidDraft", "A private contribution record is invalid. Ask the cookbook administrator to review it.");
    }
    return {folder, file, record};
  }

  function privateRecords(drafts) {
    const records = new Map();
    for (const folder of live(drafts.getFolders()).filter(item => /^recipe-[\w-]{43}$/.test(item.getName()))) {
      const file = unique(folder.getFilesByName(recordName), "There are duplicate private contribution records.");
      if (!file) continue;
      const record = readJson(file);
      if (!validId(record?.id) || !text(record.owner) || folder.getName() !== `recipe-${keyed(record.id)}` || records.has(record.id)) {
        throw failure(502, "invalidDraft", "A private contribution record is invalid. Ask the cookbook administrator to review it.");
      }
      records.set(record.id, {record, file, folder});
    }
    return records;
  }

  function editable(actor, current, entry) {
    return actor.role === "admin" || (actor.role === "writer" && entry?.record?.owner === actor.sub &&
      (!current || entry.record.publishedFileId === current.file.getId()));
  }

  function seesPending(actor, entry) {
    return entry?.record?.pending && (actor.role === "admin" || (actor.role === "writer" && actor.sub === entry.record.owner));
  }

  function list(actor, config) {
    requireActor(actor);
    const {root, drafts} = targets(config);
    const files = scan(root);
    const records = actor.role === "reader" ? new Map() : privateRecords(drafts);
    const recipes = [];
    for (const id of new Set([...files.keys(), ...records.keys()])) {
      const matches = files.get(id) || [];
      const current = matches[0];
      const entry = records.get(id);
      if (seesPending(actor, entry)) recipes.push(pendingView(entry.record.pending));
      else if (current) recipes.push(visible(current.recipe, matches.length === 1 && editable(actor, current, entry)));
    }
    return {recipes, settings:readSettings(root).value};
  }

  function rateLimit(actor) {
    if (actor.role !== "writer") return;
    const props = PropertiesService.getScriptProperties();
    const key = `contribution-limit-${keyed(actor.sub)}`;
    const now = Date.now();
    const hour = Math.floor(now / 3600000);
    const day = Math.floor(now / 86400000);
    sweepContributionLimits(props, day);
    const saved = readContributionLimit(props, key) || {};
    const hourly = saved.hour === hour ? saved.hourly : 0;
    const daily = saved.day === day ? saved.daily : 0;
    if (hourly >= 20 || daily >= 50) throw failure(429, "contributionRateLimited", "You have reached the contribution limit. Try again later.");
    props.setProperty(key, JSON.stringify({hour, day, hourly:hourly + 1, daily:daily + 1}));
  }

  function readContributionLimit(props, key) {
    try { return JSON.parse(props.getProperty(key) || "{}"); }
    catch (error) {
      if (error instanceof SyntaxError) return {};
      throw error;
    }
  }

  function sweepContributionLimits(props, day) {
    const sweepKey = "contribution-limit-cleanup-day";
    if (props.getProperty(sweepKey) === String(day)) return;
    // The writer mutation already holds the script lock for the sweep and counter update.
    for (const key of props.getKeys()) {
      if (!/^contribution-limit-[\w-]{43}$/.test(key)) continue;
      const {day:storedDay} = readContributionLimit(props, key) || {};
      if (!Number.isInteger(storedDay) || storedDay < day) props.deleteProperty(key);
    }
    props.setProperty(sweepKey, String(day));
  }

  function photoFromData(path) {
    const match = /^data:(image\/(?:png|jpeg|gif|webp|avif));base64,([A-Za-z0-9+/]+={0,2})$/i.exec(path);
    if (!match || match[2].length % 4) throw invalid("Use a valid PNG, JPEG, GIF, WebP or AVIF photo.");
    if (match[2].length > Math.ceil(maxPhoto / 3) * 4) throw failure(413, "photoTooLarge", "A recipe photo is larger than 8 MB.");
    const bytes = Utilities.base64Decode(match[2]);
    if (bytes.length > maxPhoto) throw failure(413, "photoTooLarge", "A recipe photo is larger than 8 MB.");
    const mime = match[1].toLowerCase();
    return {bytes, mime, name:`image-${keyed(match[2])}.${formats[mime]}`};
  }

  function imagesFor(input, previous) {
    if (input === undefined) return {paths:previous || [], uploads:[]};
    if (!Array.isArray(input)) throw invalid("Recipe photos must be a list.");
    const uploads = [];
    const paths = input.map(path => {
      if (!text(path)) throw invalid("A recipe photo has an invalid address.");
      if (path.startsWith("data:")) {
        const image = photoFromData(path);
        uploads.push(image);
        return image.name;
      }
      if (!path || externalPhoto(path) || (assetName.test(path) && previous?.includes(path))) return path;
      throw invalid("Upload a photo or provide an HTTP or HTTPS image URL.");
    });
    return {paths, uploads};
  }

  function namedImage(folder, name) {
    if (!folder || !text(name) || !assetName.test(name)) return null;
    const files = live(folder.getFilesByName(name)).filter(file => has(formats, file.getMimeType()) && file.getSize() <= maxPhoto);
    return files.length === 1 ? files[0] : null;
  }

  function draftRecipe(actor, id, input, previous) {
    if (!isRecipe(input) || input.id !== id || !input.title.trim()) throw invalid("A recipe needs its original ID and a title.");
    const fields = recipeFields(input, true);
    if (actor.role !== "admin" && typeof input.human === "boolean" && input.human !== (previous?.human === true)) {
      throw failure(403, "humanMarkerOwnerRequired", "Only a cookbook admin can change the Human marker.");
    }
    const recipe = {...previous, ...fields, id, title:fields.title.trim()};
    recipe.ingredients = recipe.ingredients ?? [];
    recipe.steps = recipe.steps ?? [];
    if (!recipe.category?.trim()) recipe.category = "Uncategorized";
    if (!previous) recipe.author = actor.email;
    if (actor.role !== "admin") {
      if (previous && has(previous, "human")) recipe.human = previous.human;
      else delete recipe.human;
    }
    if (!recipe.advance_prep || !recipe.advance_prep_note?.trim()) delete recipe.advance_prep_note;
    delete recipe.canModify;
    delete recipe.pending;
    return recipe;
  }

  function writeDraft(actor, id, input, location, entry) {
    const original = entry.record?.pending?.recipe || location?.recipe;
    const recipe = draftRecipe(actor, id, input, original);
    const {paths, uploads} = imagesFor(input.image_paths, original?.image_paths);
    recipe.image_paths = paths;
    const pending = entry.record?.pending;
    const record = {
      id, owner:entry.record?.owner || actor.sub,
      publishedFileId:entry.record?.publishedFileId,
      pending:{base:pending ? pending.base : location ? keyed(JSON.stringify(location.recipe)) : null, recipe}
    };
    for (const {name, bytes, mime} of uploads) {
      if (!namedImage(entry.folder, name)) entry.folder.createFile(Utilities.newBlob(bytes, mime, name));
    }
    const file = writeJson(entry.folder, entry.file, recordName, record);
    return {record, file, folder:entry.folder};
  }

  function updatedLocation(root, recipe, entry) {
    const recipes = unique(root.getFoldersByName("recipes"), "The cookbook has duplicate recipes folders.") || root.createFolder("recipes");
    const categoryName = slug(recipe.category);
    const category = unique(recipes.getFoldersByName(categoryName), "The cookbook has duplicate category folders.") || recipes.createFolder(categoryName);
    // Use a recipe-specific folder so a retry can find uploads left behind by a failed save.
    const name = `recipe-${keyed(entry.record.id).slice(0, 22)}`;
    return unique(category.getFoldersByName(name), "The cookbook has duplicate folders for this recipe.") || category.createFolder(name);
  }

  function publishEntry(root, entry, current) {
    const {pending, owner, id} = entry.record;
    if (!pending) throw missing();
    const {recipe, base} = pending;
    const targetVersion = keyed(JSON.stringify(recipe));
    const currentVersion = current && keyed(JSON.stringify(current.recipe));
    if (currentVersion !== targetVersion && ((current && currentVersion !== base) || (!current && base !== null))) {
      throw conflict("The published recipe changed after submission. Withdraw this draft and submit it again.");
    }
    const folder = current?.folder || updatedLocation(root, recipe, entry);
    for (const name of new Set(recipe.image_paths || [])) {
      if (!assetName.test(name) || namedImage(folder, name)) continue;
      const photo = namedImage(entry.folder, name);
      if (photo) photo.makeCopy(name, folder);
      else if (!current?.recipe.image_paths?.includes(name)) throw missingPhoto();
    }
    const file = currentVersion === targetVersion ? current.file :
      writeJson(folder, current?.file, `${slug(recipe.title)}.json`, recipe);
    writeJson(entry.folder, entry.file, recordName, {id, owner, publishedFileId:file.getId()});
    return visible(recipe, true);
  }

  function save(actor, id, input, config, creating) {
    requireWriter(actor);
    if (!validId(id)) throw invalid("A recipe needs a valid ID.");
    return locked(() => {
      const {root, drafts} = targets(config);
      const matches = scan(root).get(id) || [];
      if (matches.length > 1) throw conflict("Resolve duplicate recipes before editing this ID.");
      const location = matches[0];
      const prior = recordFor(drafts, id);
      if (creating && (location || prior?.record?.pending)) throw failure(409, "recipeAlreadyExists", "A recipe with this ID already exists.");
      if (!creating && !location && !seesPending(actor, prior)) throw missing();
      if (!creating && !editable(actor, location, prior)) {
        throw failure(403, "recipeOwnedByAnotherAuthor", "Only this recipe's verified creator or a cookbook admin can edit it.");
      }
      rateLimit(actor);
      const entry = prior || recordFor(drafts, id, true);
      const saved = writeDraft(actor, id, input, location, entry);
      if (actor.role === "admin" && !prior?.record?.pending) return publishEntry(root, saved, location);
      return pendingView(saved.record.pending);
    });
  }

  function publish(actor, id, config, revision) {
    requireAdmin(actor);
    if (!validId(id)) throw missing();
    return locked(() => {
      const {root, drafts} = targets(config);
      const entry = recordFor(drafts, id);
      const matches = scan(root).get(id) || [];
      if (!entry?.record?.pending) throw missing();
      if (matches.length > 1) throw conflict("Resolve duplicate recipes before publishing this ID.");
      if (revision !== keyed(JSON.stringify(entry.record.pending))) {
        throw conflict("This draft changed after you opened it. Reload and review it again.");
      }
      return publishEntry(root, entry, matches[0]);
    });
  }

  function rate(actor, id, rating, config) {
    requireWriter(actor);
    if (!validId(id) || !Number.isInteger(rating) || rating < 1 || rating > 5) throw invalid("Choose a whole number from 1 to 5 stars.");
    return locked(() => {
      const {root, drafts} = targets(config);
      const matches = scan(root).get(id) || [];
      if (matches.length > 1) throw conflict("Resolve duplicate recipes before rating this ID.");
      const location = matches[0];
      const prior = recordFor(drafts, id);
      if (!location && !seesPending(actor, prior)) throw missing();
      if (!editable(actor, location, prior)) throw failure(403, "recipeOwnedByAnotherAuthor", "You can only rate your own recipes.");
      rateLimit(actor);
      const original = prior?.record?.pending?.recipe || location.recipe;
      const entry = prior || recordFor(drafts, id, true);
      const saved = writeDraft(actor, id, {...original, rating}, location, entry);
      if (actor.role === "admin" && !prior?.record?.pending) return publishEntry(root, saved, location);
      return pendingView(saved.record.pending);
    });
  }

  function remove(actor, id, config) {
    requireWriter(actor);
    if (!validId(id)) throw missing();
    return locked(() => {
      const {root, drafts} = targets(config);
      const entry = recordFor(drafts, id);
      const matches = scan(root).get(id) || [];
      if (seesPending(actor, entry)) {
        rateLimit(actor);
        const [current] = matches;
        const pending = entry.record.pending;
        const revision = current && keyed(JSON.stringify(current.recipe));
        if (revision !== pending.base && revision === keyed(JSON.stringify(pending.recipe))) {
          throw conflict("This draft has already been written to the cookbook. Finish its approval before discarding it.");
        }
        if (!entry.record.publishedFileId) entry.folder.setTrashed(true);
        else writeJson(entry.folder, entry.file, recordName, {id, owner:entry.record.owner, publishedFileId:entry.record.publishedFileId});
        return {publishedChanged:false, recipe:current ? visible(current.recipe, matches.length === 1 && editable(actor, current, entry)) : null};
      }
      requireAdmin(actor);
      if (!matches.length) throw missing();
      if (matches.length > 1) throw conflict("Resolve duplicate recipes before deleting this ID.");
      matches[0].file.setTrashed(true);
      if (entry) entry.folder.setTrashed(true);
      return {publishedChanged:true, recipe:null};
    });
  }

  function readPhoto(file) {
    if (!file) throw missingPhoto();
    const bytes = file.getBlob().getBytes();
    if (bytes.length > maxPhoto) throw missingPhoto();
    return {mimeType:file.getMimeType(), base64:Utilities.base64Encode(bytes)};
  }

  function image(actor, id, name, config) {
    requireActor(actor);
    if (!validId(id) || !text(name) || !assetName.test(name)) throw missingPhoto();
    const {root, drafts} = targets(config);
    const entry = actor.role === "reader" ? null : recordFor(drafts, id);
    const current = scan(root).get(id)?.[0];
    const pending = seesPending(actor, entry);
    const recipe = pending ? entry.record.pending.recipe : current?.recipe;
    if (!Array.isArray(recipe?.image_paths) || !recipe.image_paths.includes(name)) throw missingPhoto();
    return readPhoto((pending ? namedImage(entry.folder, name) : null) || namedImage(current?.folder, name));
  }

  function background(actor, name, config) {
    requireActor(actor);
    const {root} = targets(config);
    const folder = unique(root.getFoldersByName("backgrounds"), "The cookbook has duplicate backgrounds folders.");
    return readPhoto(namedImage(folder, name));
  }

  function getSettings(actor, config) {
    requireActor(actor);
    return readSettings(targets(config).root).value;
  }

  function settings(actor, draft, baseline, config) {
    requireAdmin(actor);
    const next = settingShape(draft, true);
    const before = settingShape(baseline, true);
    return locked(() => {
      const {root} = targets(config);
      const {file, raw, value} = readSettings(root);
      if (JSON.stringify(value) !== JSON.stringify(before)) {
        throw failure(409, "cookbookSettingsConflict", "The cookbook settings changed. Reload them before saving.");
      }
      writeJson(root, file, settingsName, {...raw, ...next});
      return next;
    });
  }

  function assetKey(file) {
    return keyed(`${file.getId()}:${file.getLastUpdated().getTime()}:${file.getSize()}`);
  }

  function photoCacheKey(id, name, key) { return `export-${keyed(JSON.stringify([id, name, key]))}`; }

  function exportCatalog(config) {
    const root = cookbookFolder(config);
    const assets = [];
    const index = {};
    const recipes = [...scan(root, config.draftsFolderId).values()].map(([{recipe, file, folder}]) => {
      const publicCopy = visible(recipe);
      for (const name of new Set(publicCopy.image_paths.filter(path => assetName.test(path)))) {
        const photo = namedImage(folder, name);
        if (!photo) continue;
        const key = assetKey(photo);
        assets.push({key, recipeId:recipe.id, name, mimeType:photo.getMimeType()});
        index[photoCacheKey(recipe.id, name, key)] = JSON.stringify({fileId:photo.getId(), recipeFileId:file.getId(), folderId:folder.getId()});
      }
      return publicCopy;
    });
    try { CacheService.getScriptCache().putAll(index, 600); }
    catch { /* Asset lookup can fall back to the cookbook scan. */ }
    return {recipes, settings:readSettings(root).value, assets};
  }

  function cachedExportPhoto(root, recipeId, name, key, privateFolderId) {
    try {
      const index = JSON.parse(CacheService.getScriptCache().get(photoCacheKey(recipeId, name, key)) || "null");
      if (!index) return null;
      const folder = DriveApp.getFolderById(index.folderId);
      if (!under(folder, root.getId()) || (privateFolderId && under(folder, privateFolderId))) return null;
      const recipeFile = DriveApp.getFileById(index.recipeFileId);
      if (recipeFile.isTrashed() || !all(recipeFile.getParents()).some(parent => parent.getId() === folder.getId()) || !jsonFile(recipeFile)) return null;
      const recipe = readJson(recipeFile);
      if (recipe?.id !== recipeId || !Array.isArray(recipe.image_paths) || !recipe.image_paths.includes(name)) return null;
      const photo = namedImage(folder, name);
      return photo?.getId() === index.fileId && assetKey(photo) === key ? photo : null;
    } catch { return null; }
  }

  function exportPhoto(config, recipeId, name, key) {
    if (!validId(recipeId) || !text(name) || !assetName.test(name) || !/^[\w-]{43}$/.test(key || "")) throw missingPhoto();
    const root = cookbookFolder(config);
    const privateFolderId = config.draftsFolderId;
    let photo = cachedExportPhoto(root, recipeId, name, key, privateFolderId);
    if (!photo) {
      const location = scan(root, privateFolderId).get(recipeId)?.[0];
      if (!Array.isArray(location?.recipe.image_paths) || !location.recipe.image_paths.includes(name)) throw missingPhoto();
      photo = namedImage(location.folder, name);
    }
    const changed = () => failure(409, "photoChanged", "A recipe photo changed during export. Start the export again.");
    if (!photo || assetKey(photo) !== key) throw changed();
    const result = readPhoto(photo);
    const latest = DriveApp.getFileById(photo.getId());
    if (latest.isTrashed() || assetKey(latest) !== key || !under(latest, root.getId()) ||
        (privateFolderId && under(latest, privateFolderId))) throw changed();
    return result;
  }

  return {
    list, create:(actor, recipe, config) => save(actor, recipe?.id, recipe, config, true),
    update:(actor, id, recipe, config) => save(actor, id, recipe, config, false), rate, remove,
    image, background, getSettings, settings, publish, exportCatalog, exportPhoto
  };
})();
