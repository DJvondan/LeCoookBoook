import { createHash } from 'node:crypto';
import CookbookSettings from '../cookbookSettings.js';
import { folderMimeType, imageTypes, maxImageBytes, StorageError } from './drive-store.mjs';

const settingsName = 'cookbook-settings.json';
const creatorKey = 'lecoookboookCreatorSub';
const recipeFolderKey = 'lecoookboookRecipeFolder';
const categoryKey = 'lecoookboookCategory';
const photoKey = 'lecoookboookRecipePhoto';
const jsonMime = 'application/json';
const jsonTypes = new Set([jsonMime, 'application/octet-stream', 'text/plain']);
const textFields = ['origin', 'meat_type', 'imageEmoji', 'advance_prep_note'];
const assetPattern = /^[^/:\\\x00-\x1f\x7f]+\.(?:png|webp|jpe?g|gif|avif)$/i;
const digest = value => createHash('sha256').update(value).digest('hex');
const object = value => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const text = value => typeof value === 'string';
const textList = value => Array.isArray(value) && value.every(text);
const number = value => Number.isFinite(value) || (text(value) && value.trim() !== '' && Number.isFinite(Number(value)));
const nameOrder = (a,b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
const slug = value => value.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0,100) || 'recipe';

function badRecipe(message) { return new StorageError(400, 'invalidRecipe', message); }
function notFound() { return new StorageError(404, 'recipeNotFound', 'This recipe is no longer in the shared cookbook. Reload the cookbook and try again.'); }
function missingAsset() { return new StorageError(404, 'assetNotFound', 'This image is unavailable in the shared cookbook.'); }

function requireActor(actor) {
  if (!actor?.sub || !actor.email || !['reader', 'writer', 'admin'].includes(actor.role)) {
    throw new StorageError(401, 'sessionRequired', 'Sign in to open the shared cookbook.');
  }
}

function requireWriter(actor) {
  requireActor(actor);
  if (actor.role === 'reader') throw new StorageError(403, 'readerOnly', 'This account has read-only cookbook access.');
}

function requireAdmin(actor) {
  requireActor(actor);
  if (actor.role !== 'admin') throw new StorageError(403, 'cookbookAdminRequired', 'Only a cookbook admin can change shared cookbook settings.');
}

function validId(id) { return typeof id === 'string' && id.isWellFormed() && id.trim() && !/[\x00-\x1f\x7f]/.test(id); }
function isRecipe(recipe) { return object(recipe) && validId(recipe.id) && typeof recipe.title === 'string'; }
function isPreparedComponent(value) {
  return object(value) && validId(value.id) && value.id.length <= 512 && text(value.name) && Boolean(value.name.trim());
}
function hasJson(file) { return jsonTypes.has(file.mimeType) && (file.mimeType === jsonMime || /\.json$/i.test(file.name)); }
function isAsset(file) { return Object.hasOwn(imageTypes, file.mimeType); }

function mayModify(actor, matches) {
  return actor.role === 'admin' || (actor.role === 'writer' && matches.length === 1 && matches[0].file.appProperties?.[creatorKey] === actor.sub);
}

function requireOwned(actor, matches) {
  if (!mayModify(actor, matches)) {
    throw new StorageError(403, 'recipeOwnedByAnotherAuthor', 'Only this recipe’s verified creator or a cookbook admin can change it.');
  }
}

function responseRecipe(location, actor, matches = [location]) {
  const {recipe} = location;
  return {ingredients:[], steps:[], ...recipe, canModify:mayModify(actor, matches)};
}

function displayFields(value, strings, numbers = [], flags = []) {
  const fields = {};
  for (const key of strings) if (text(value[key])) fields[key] = value[key];
  for (const key of numbers) if (number(value[key])) fields[key] = value[key];
  for (const key of flags) if (typeof value[key] === 'boolean') fields[key] = value[key];
  return fields;
}

function listEntries(value) {
  return Array.isArray(value) ? value.filter(object) : [];
}

function publicRecipe(recipe) {
  const display = displayFields(recipe, ['id', 'title', 'category', 'cuisine', ...textFields],
    ['schema_version', 'rating', 'cook_time', 'servings', 'pot_count'], ['advance_prep', 'spicy', 'human']);
  const ingredients = listEntries(recipe.ingredients).map(ingredient => {
    const row = displayFields(ingredient, ['id', 'name', 'prep', 'section']);
    const tags = ingredient.tags ?? ingredient.ingredient?.tags;
    if (text(ingredient.quantity) || number(ingredient.quantity)) row.quantity = ingredient.quantity;
    if (text(tags) || textList(tags)) row.tags = tags;
    return row;
  });
  const steps = listEntries(recipe.steps).map(step => {
    const row = displayFields(step, ['action', 'stage', 'heat', 'section'], ['duration', 'duration_seconds']);
    if (textList(step.ingredient_ids)) row.ingredient_ids = step.ingredient_ids;
    if (textList(step.prepared_ids)) row.prepared_ids = step.prepared_ids;
    if (isPreparedComponent(step.produces)) row.produces = {id:step.produces.id, name:step.produces.name};
    return row;
  });
  const image_paths = Array.isArray(recipe.image_paths)
    ? recipe.image_paths.filter(path => text(path) && (assetPattern.test(path) || externalPhotoURL(path))) : [];
  return {...display, ingredients, steps, image_paths, canModify:false};
}

function publicSettings({schema_version, categories, originColors}) {
  return {schema_version, categories, originColors};
}

function safeRecipeFields(input) {
  function check(entry, fields, allowed, expected) {
    for (const field of fields) {
      if (entry[field] != null && !allowed(entry[field])) throw badRecipe(`${field} must be ${expected}.`);
    }
  }
  check(input, textFields, text, 'text');
  check(input, ['rating', 'cook_time', 'servings', 'pot_count'], number, 'a number');
  check(input, ['ingredients', 'steps'], value => Array.isArray(value) && value.every(object), 'a list of entries');
  for (const ingredient of input.ingredients ?? []) {
    if (!text(ingredient.name)) throw badRecipe('An ingredient name must be text.');
    check(ingredient, ['id', 'prep', 'section'], text, 'text');
    check(ingredient, ['quantity'], value => text(value) || number(value), 'text or a number');
    check(ingredient, ['tags'], value => text(value) || textList(value), 'text or a list of names');
  }
  const prepared = new Set();
  for (const step of input.steps ?? []) {
    check(step, ['action', 'stage', 'heat', 'section'], text, 'text');
    check(step, ['duration', 'duration_seconds'], number, 'a number');
    check(step, ['ingredient_ids'], textList, 'a list of ingredient IDs');
    check(step, ['prepared_ids'], textList, 'a list of prepared component IDs');
    if (step.prepared_ids?.some(id => !prepared.has(id))) {
      throw badRecipe('A step can only use prepared components from earlier steps.');
    }
    if (step.produces != null) {
      if (!isPreparedComponent(step.produces)) throw badRecipe('A prepared component needs an ID and a name.');
      if (prepared.has(step.produces.id)) throw badRecipe('Each prepared component needs a unique ID.');
      prepared.add(step.produces.id);
    }
  }
}

function recipeDraft(input, id, actor, existing, settings) {
  if (!isRecipe(input) || input.id !== id || !input.title.trim()) {
    throw badRecipe('A recipe needs its original ID and a title.');
  }
  safeRecipeFields(input);
  if (Object.hasOwn(input, 'human') && typeof input.human !== 'boolean') throw badRecipe('The Human marker must be on or off.');
  if (actor.role !== 'admin' && typeof input.human === 'boolean' && input.human !== (existing?.human === true)) {
    throw new StorageError(403, 'humanMarkerOwnerRequired', 'Only a cookbook admin can change the Human marker.');
  }

  const recipe = {...existing, ...input, id};
  recipe.ingredients ??= [];
  recipe.steps ??= [];
  // The account identity comes exclusively from authentication and private Drive metadata.
  delete recipe.canModify;
  delete recipe.creatorSub;
  delete recipe.creator;
  delete recipe.owner;
  if (existing) {
    if (typeof existing.author === 'string') recipe.author = existing.author;
    else delete recipe.author;
  } else {
    recipe.author = actor.email;
  }
  if (actor.role !== 'admin' || !Object.hasOwn(input, 'human')) {
    if (Object.hasOwn(existing ?? {}, 'human')) recipe.human = existing.human;
    else delete recipe.human;
  }
  if (typeof input.advance_prep === 'boolean' && (!input.advance_prep || typeof input.advance_prep_note !== 'string' || !input.advance_prep_note.trim())) {
    delete recipe.advance_prep_note;
  }
  try { return CookbookSettings.normalizeRecipe(recipe, settings); }
  catch (error) { throw badRecipe(error.message); }
}

function dataImage(path) {
  const match = /^data:(image\/(?:png|jpeg|gif|webp|avif));base64,([A-Za-z0-9+/]+={0,2})$/i.exec(path);
  if (!match || match[2].length % 4) throw badRecipe('Use a PNG, JPEG, GIF, WebP, or AVIF recipe photo.');
  const mimeType = match[1].toLowerCase();
  const bytes = Buffer.from(match[2], 'base64');
  if (bytes.length > maxImageBytes) throw new StorageError(413, 'photoTooLarge', 'A recipe photo is larger than 8 MB. Choose a smaller image.');
  return {bytes, mimeType, name:`image-${digest(bytes).slice(0,32)}.${imageTypes[mimeType]}`};
}

function externalPhotoURL(path) {
  try {
    const url = new URL(path);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* The path is not a supported absolute URL. */ }
}

function photosFor(recipe, existing) {
  if (recipe.image_paths === undefined) return {paths:[], uploads:[]};
  if (!Array.isArray(recipe.image_paths)) throw badRecipe('Recipe photos must be a list.');
  const oldPaths = Array.isArray(existing?.image_paths) ? existing.image_paths : [];
  const uploads = [];
  const paths = recipe.image_paths.map(path => {
    if (typeof path !== 'string') throw badRecipe('A recipe photo has an invalid address.');
    if (path.startsWith('data:')) {
      const upload = dataImage(path);
      uploads.push(upload);
      return upload.name;
    }
    if (path === '' || (assetPattern.test(path) && oldPaths.includes(path))) return path;
    const url = externalPhotoURL(path);
    if (url) return url;
    throw badRecipe('Upload a photo or provide an image URL that starts with https:// or http://.');
  });
  return {paths, uploads};
}

function jsonFile(store, parentId, name, value, options = {}) {
  const bytes = Buffer.from(JSON.stringify(value, null, 2));
  if (bytes.length > 2 * 1024 * 1024) throw new StorageError(413, 'recipeTooLarge', 'This cookbook document is too large to save.');
  return store.writeFile({parentId, name, mimeType:jsonMime, bytes, ...options});
}

function normalizeSettings(value, writable = false) {
  try { return CookbookSettings.normalize(value); }
  catch (error) {
    throw new StorageError(writable ? 400 : 502, 'invalidCookbookSettings', error.message);
  }
}

function mergeSettings(current, proposed, baseline) {
  const changed = (a,b) => JSON.stringify(a) !== JSON.stringify(b);
  const conflict = () => new StorageError(409, 'cookbookSettingsConflict', 'Shared cookbook settings changed. Reload and review them before saving again.');
  const result = {...current, originColors:{...current.originColors}};
  if (changed(baseline.categories, proposed.categories)) {
    if (changed(current.categories, baseline.categories) && changed(current.categories, proposed.categories)) throw conflict();
    result.categories = proposed.categories;
  }
  for (const name of new Set([...Object.keys(proposed.originColors), ...Object.keys(baseline.originColors)])) {
    const before = baseline.originColors[name];
    const after = proposed.originColors[name];
    if (before === after) continue;
    if (current.originColors[name] !== before && current.originColors[name] !== after) throw conflict();
    if (after === undefined) delete result.originColors[name];
    else result.originColors[name] = after;
  }
  return result;
}

export function createCatalog(store, {publicCookbook = false} = {}) {
  const root = store.rootFolderId;
  let writing = Promise.resolve();
  let imageLocations = new Map();

  function requireCatalogReader(actor) {
    if (publicCookbook && actor === null) return;
    requireActor(actor);
  }

  function usesPublicView(actor) {
    return publicCookbook && (actor === null || actor.role === 'reader');
  }

  function write(operation) {
    const result = writing.then(operation);
    writing = result.catch(() => {});
    return result;
  }

  async function snapshotSettings(rootFiles) {
    const files = rootFiles ?? await store.children(root);
    const candidates = files.filter(file => file.name === settingsName && hasJson(file));
    if (candidates.length > 1) throw new StorageError(409, 'cookbookSettingsConflict', 'The Drive folder contains duplicate cookbook settings files. Ask a cookbook admin to keep one.');
    const [file] = candidates;
    return {file, value:normalizeSettings(file ? await store.readJson(file) : {})};
  }

  async function scan() {
    await store.assertReady();
    const rootFiles = await store.children(root);
    const visited = new Set();
    const contents = new Map();

    async function visit(folder, ancestors, listed) {
      if (visited.has(folder.id)) return [];
      visited.add(folder.id);
      let files;
      try { files = listed ?? await store.children(folder.id); }
      catch (error) {
        if (error.reason === 'driveFileMissing') return [];
        throw error;
      }
      contents.set(folder.id, files);
      const recipeFiles = files.filter(file => hasJson(file) && (folder.id !== root || file.name !== settingsName));
      recipeFiles.sort((a,b) => Number(b.name === 'recipe.json') - Number(a.name === 'recipe.json') || nameOrder(a,b));
      const currentPath = [...ancestors, folder.id];
      const [local, nested] = await Promise.all([
        Promise.all(recipeFiles.map(async file => {
          try {
            const recipe = await store.readJson(file);
            return isRecipe(recipe) ? {recipe, file, folder, ancestors:currentPath} : null;
          } catch (error) {
            if (['driveFileMissing', 'invalidDriveJson', 'driveFileTooLarge'].includes(error.reason)) return null;
            throw error;
          }
        })),
        Promise.all(files.filter(file => file.mimeType === folderMimeType && (folder.id !== root || file.name !== 'backgrounds'))
          .sort(nameOrder).map(child => visit(child, currentPath)))
      ]);
      return [...local.filter(Boolean), ...nested.flat()];
    }

    const locations = await visit({id:root}, [], rootFiles);
    const byId = new Map();
    for (const location of locations) {
      const matches = byId.get(location.recipe.id) ?? [];
      matches.push(location);
      byId.set(location.recipe.id, matches);
    }
    imageLocations = new Map([...byId].map(([id, [location]]) => [id, location]));
    return {byId, locations, contents, rootFiles};
  }

  async function list(actor) {
    requireCatalogReader(actor);
    const {byId, rootFiles} = await scan();
    const {value:settings} = await snapshotSettings(rootFiles);
    if (usesPublicView(actor)) return {recipes:[...byId.values()].map(([{recipe}]) => publicRecipe(recipe)), settings:publicSettings(settings)};
    const recipes = [...byId.values()].map(matches => responseRecipe(matches[0], actor, matches));
    return {recipes, settings};
  }

  async function categoryFolder(state, category, settings) {
    const recipesFolder = state.rootFiles.filter(file => file.mimeType === folderMimeType && file.name === 'recipes').sort(nameOrder)[0]
      ?? await store.createFolder(root, 'recipes');
    const children = state.contents.get(recipesFolder.id) ?? [];
    const key = digest(category.normalize('NFKC').toLocaleLowerCase('en'));
    const short = slug(category);
    const alternate = `${short}-${key.slice(0,16)}`;
    for (const name of [short, alternate]) {
      const candidates = children.filter(file => file.mimeType === folderMimeType && file.name === name).sort(nameOrder);
      for (const child of candidates) {
        const marked = child.appProperties?.[categoryKey];
        const nested = state.locations.filter(location => location.ancestors.includes(child.id));
        if (nested.some(location => location.folder.id === child.id)) continue;
        if (marked === key || (!marked && nested.every(location => {
          try { return CookbookSettings.categoryName(location.recipe.category, settings) === category; }
          catch { return false; }
        }))) return child;
      }
      if (!candidates.length) return store.createFolder(recipesFolder.id, name, {[categoryKey]:key});
    }
    return store.createFolder(recipesFolder.id, alternate, {[categoryKey]:key});
  }

  function dedicatedFolder(state, location, marker) {
    const {folder, file, recipe} = location;
    if (folder.id === root || (folder.parents?.[0] === root && folder.name === 'recipes')) return false;
    const folderMark = folder.appProperties?.[recipeFolderKey];
    if (folderMark && folderMark !== marker) return false;
    const paths = Array.isArray(recipe.image_paths) ? recipe.image_paths : [];
    return state.contents.get(folder.id).every(child => child.id === file.id ||
      (isAsset(child) && (paths.includes(child.name) || child.appProperties?.[photoKey] === marker)));
  }

  async function save(actor, id, input, create) {
    requireWriter(actor);
    if (!validId(id)) throw badRecipe('A recipe needs a valid ID.');
    return write(async () => {
      const state = await scan();
      const matches = state.byId.get(id) ?? [];
      if (create && matches.length) throw new StorageError(409, 'recipeAlreadyExists', 'A recipe with this ID is already in the cookbook. Reload before retrying.');
      if (!create && !matches.length) throw notFound();
      if (!create) requireOwned(actor, matches);
      const [existing] = matches;
      const {file:settingsFile, value:settings} = await snapshotSettings(state.rootFiles);
      const recipe = recipeDraft(input, id, actor, existing?.recipe, settings);
      const {paths, uploads} = photosFor(recipe, existing?.recipe);
      if (Object.hasOwn(recipe, 'image_paths')) recipe.image_paths = paths;
      const name = slug(recipe.title);
      const marker = digest(id);
      const movable = existing && dedicatedFolder(state, existing, marker);
      const category = !existing || movable ? await categoryFolder(state, recipe.category, settings) : null;
      const folder = existing?.folder ?? state.contents.get(category.id)?.find(file =>
        file.mimeType === folderMimeType && file.appProperties?.[recipeFolderKey] === marker &&
        state.contents.get(file.id)?.every(child => isAsset(child) && child.appProperties?.[photoKey] === marker)
      ) ?? await store.createFolder(category.id, name, {[recipeFolderKey]:marker});

      const images = new Set((state.contents.get(folder.id) ?? []).filter(isAsset).map(file => file.name));
      for (const upload of uploads) {
        if (images.has(upload.name)) continue;
        await store.writeFile({parentId:folder.id, ...upload, appProperties:{[photoKey]:marker}});
        images.add(upload.name);
      }
      const next = CookbookSettings.withOrigin(settings, recipe.origin);
      if (Object.keys(next.originColors).length !== Object.keys(settings.originColors).length) {
        await jsonFile(store, root, settingsName, next, {file:settingsFile});
      }
      const file = await jsonFile(store, folder.id, `${name}.json`, recipe, {
        file:existing?.file, appProperties:{[creatorKey]:actor.sub}
      });
      let location = {file, folder, recipe};
      if (category && existing && (category.id !== folder.parents[0] || name !== folder.name)) {
        try { location = {...location, folder:await store.moveFolder(folder, category.id, name)}; }
        catch (error) {
          error.recipeSaved = true;
          error.savedRecipe = responseRecipe(location, actor);
          error.message = 'The recipe was saved, but its Drive folder could not be moved. It is still available at its previous location.';
          throw error;
        }
      }
      imageLocations.set(id, location);
      return responseRecipe(location, actor);
    });
  }

  async function rate(actor, id, rating) {
    requireWriter(actor);
    if (!Number.isInteger(rating) || rating < 1 || rating > 5) throw badRecipe('Choose a whole number from 1 to 5 stars.');
    return write(async () => {
      const {byId} = await scan();
      const matches = byId.get(id);
      if (!matches) throw notFound();
      requireOwned(actor, matches);
      const [location] = matches;
      const {file, folder} = location;
      const recipe = {...location.recipe, rating};
      if (location.recipe.rating !== rating) await jsonFile(store, folder.id, file.name, recipe, {file});
      return responseRecipe({...location, recipe}, actor, matches);
    });
  }

  async function remove(actor, id) {
    requireWriter(actor);
    return write(async () => {
      const state = await scan();
      const matches = state.byId.get(id);
      if (!matches) throw notFound();
      requireOwned(actor, matches);
      const marker = digest(id);
      // Trash a whole folder only when its files belong to this recipe and Drive allows it.
      const targets = matches.map(location => dedicatedFolder(state, location, marker) &&
        location.folder.capabilities?.canTrash !== false ? location.folder : location.file);
      await store.trash(targets);
      imageLocations.delete(id);
    });
  }

  async function recipeImage(actor, id, name) {
    requireCatalogReader(actor);
    if (!assetPattern.test(name)) throw missingAsset();
    let location = imageLocations.get(id);
    if (location) {
      try {
        const current = await store.readJson(location.file);
        location = current?.id === id ? {...location, recipe:current} : null;
      } catch (error) {
        if (error.reason !== 'driveFileMissing') throw error;
        location = null;
      }
    }
    location ??= (await scan()).byId.get(id)?.[0];
    if (!location || !Array.isArray(location.recipe.image_paths) || !location.recipe.image_paths.includes(name)) throw missingAsset();
    return readNamedImage(await store.children(location.folder.id), name);
  }

  async function readNamedImage(files, name) {
    const matches = files.filter(candidate => candidate.name === name && isAsset(candidate));
    if (matches.length !== 1) throw missingAsset();
    return store.readImage(matches[0]);
  }

  async function background(actor, name) {
    requireActor(actor);
    if (!assetPattern.test(name)) throw missingAsset();
    const folders = (await store.children(root)).filter(file => file.name === 'backgrounds' && file.mimeType === folderMimeType);
    if (folders.length !== 1) throw missingAsset();
    return readNamedImage(await store.children(folders[0].id), name);
  }

  async function getSettings(actor) {
    requireCatalogReader(actor);
    const {value} = await snapshotSettings();
    return usesPublicView(actor) ? publicSettings(value) : value;
  }

  async function settings(actor, draft, baseline) {
    requireAdmin(actor);
    const proposed = normalizeSettings(draft, true);
    const before = normalizeSettings(baseline, true);
    return write(async () => {
      const {value, file} = await snapshotSettings();
      const updated = mergeSettings(value, proposed, before);
      if (JSON.stringify(value) !== JSON.stringify(updated)) {
        await jsonFile(store, root, settingsName, updated, {file});
      }
      return updated;
    });
  }

  return {
    list, create:(actor, recipe) => save(actor, recipe?.id, recipe, true),
    update:(actor, id, recipe) => save(actor, id, recipe, false),
    rate, remove, recipeImage, background, settings, getSettings
  };
}
