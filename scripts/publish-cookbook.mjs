import {execFile} from 'node:child_process';
import {mkdir, mkdtemp, readdir, rename, rm, stat, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {promisify} from 'node:util';

const scriptURLPattern = /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/;
const tokenPattern = /^[A-Za-z0-9_-]{43}$/;
const photoKeyPattern = /^[A-Za-z0-9_-]{16,96}$/;
const photoNamePattern = /^[^/:\\\x00-\x1f\x7f]+\.(?:png|webp|jpe?g|gif|avif)$/i;
const photoTypes = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif']);
const photoLimit = 8 * 1024 * 1024;
const catalogLimit = 32 * 1024 * 1024;
const pagesLimit = 1024 ** 3;
const run = promisify(execFile);
const optimizer = fileURLToPath(new URL('./optimize-cookbook-photo.py', import.meta.url));

function httpsURL(value) {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password) return url;
  } catch { /* An unsupported image address is omitted from the public copy. */ }
  return null;
}

async function boundedBody(response, limit) {
  if (Number(response.headers.get('content-length')) > limit) throw new Error('Cookbook response exceeds its size limit.');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > limit) throw new Error('Cookbook response exceeds its size limit.');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

async function appsScriptRequest(scriptURL, exportKey, fetchImpl, action, fields, limit) {
  const signal = AbortSignal.timeout(390_000);
  let response = await fetchImpl(scriptURL, {
    method:'POST', headers:{'Content-Type':'text/plain;charset=UTF-8'}, redirect:'manual', signal,
    body:JSON.stringify({action, ...fields, exportKey})
  });
  if ([302, 303].includes(response.status)) {
    await response.body?.cancel();
    const result = httpsURL(response.headers.get('location'));
    if (!result || result.origin !== 'https://script.googleusercontent.com') {
      throw new Error('Apps Script redirected outside Google Content Service. Check deployment access.');
    }
    response = await fetchImpl(result, {redirect:'error', signal});
  }
  if (!response.ok) throw new Error(`Apps Script export returned HTTP ${response.status}.`);
  let result;
  try { result = JSON.parse((await boundedBody(response, limit)).toString('utf8')); }
  catch { throw new Error('Apps Script returned an unreadable cookbook export. Check its URL and deployment access.'); }
  if (result?.ok !== true || !result.data) {
    const reason = typeof result?.reason === 'string' && /^[A-Za-z0-9_]{1,60}$/.test(result.reason) ? ` (${result.reason})` : '';
    throw new Error(`Apps Script could not export the cookbook${reason}.`);
  }
  return result.data;
}

function photoReference(recipeId, name) { return JSON.stringify([recipeId, name]); }

function prepareCatalog(data) {
  const {recipes, settings, assets} = data;
  if (!Array.isArray(recipes) || !Array.isArray(assets) || !settings || !Array.isArray(settings.categories)) {
    throw new Error('The Apps Script catalog has an invalid shape.');
  }
  const ids = new Set();
  for (const recipe of recipes) {
    if (typeof recipe?.id !== 'string' || typeof recipe.title !== 'string' || ids.has(recipe.id) ||
        !Array.isArray(recipe.image_paths) || recipe.canModify !== false || Object.hasOwn(recipe, 'author') || recipe.pending) {
      throw new Error('The Apps Script catalog contains a duplicate or non-public recipe.');
    }
    ids.add(recipe.id);
  }
  const references = new Map();
  for (const {key, recipeId, name, mimeType} of assets) {
    if (!photoKeyPattern.test(key) || !ids.has(recipeId) || !photoNamePattern.test(name) || !photoTypes.has(mimeType)) {
      throw new Error('The Apps Script catalog contains an invalid photo reference.');
    }
    const gif = mimeType === 'image/gif';
    // Revision prefix changes if the compression settings change.
    const path = gif ? `photos/${key}.gif` : `photos/v1-${key}.webp`;
    references.set(photoReference(recipeId, name), {key, recipeId, name, mimeType, path, outputType:gif ? 'image/gif' : 'image/webp'});
  }
  const photos = new Map();
  const photoLinks = new Map();
  const publicRecipes = recipes.map(recipe => {
    const image_paths = recipe.image_paths.flatMap(name => {
      if (typeof name !== 'string') return [];
      const photo = references.get(photoReference(recipe.id, name));
      if (photo) {
        photos.set(photo.path, photo);
        photoLinks.set(photoReference(recipe.id, name), {recipeId:recipe.id, name, path:photo.path});
        return [photo.path];
      }
      const external = httpsURL(name);
      return external ? [external.href] : [];
    });
    return {...recipe, image_paths};
  });
  return {catalog:{recipes:publicRecipes, settings, photos:[...photoLinks.values()]}, photos:[...photos.values()]};
}

async function fromExistingSite(baseURL, photo, fetchImpl) {
  if (!baseURL) return null;
  try {
    const response = await fetchImpl(new URL(`public-cookbook/${photo.path}`, baseURL), {
      redirect:'error', signal:AbortSignal.timeout(10_000)
    });
    if (response.ok && response.headers.get('content-type')?.split(';')[0] === photo.outputType) {
      const bytes = await boundedBody(response, photoLimit);
      if (bytes.length) return bytes;
    } else await response.body?.cancel();
  } catch { /* A missing published photo can be retrieved from the cookbook. */ }
  return null;
}

async function retrievePhoto(photo, fetchPhoto) {
  const {key, recipeId, name, mimeType} = photo;
  const data = await fetchPhoto({recipeId, name, key});
  if (data.mimeType !== mimeType || typeof data.base64 !== 'string' ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(data.base64) || data.base64.length % 4) {
    throw new Error('Apps Script returned an invalid recipe photo.');
  }
  const bytes = Buffer.from(data.base64, 'base64');
  if (!bytes.length || bytes.length > photoLimit) throw new Error('A recipe photo is larger than the supported size.');
  return bytes;
}

async function optimizePhoto(bytes, destination) {
  const source = `${destination}.original`;
  await writeFile(source, bytes, {flag:'wx'});
  try {
    await run('python3', [optimizer, source, destination], {timeout:30_000, maxBuffer:64_000});
  } catch {
    throw new Error('A recipe photo could not be compressed. Check the original file and the Pillow installation.');
  } finally {
    await rm(source, {force:true});
  }
}

async function directorySize(path) {
  let size = 0;
  for (const entry of await readdir(path, {withFileTypes:true})) {
    const file = join(path, entry.name);
    if (entry.isDirectory()) size += await directorySize(file);
    else if (entry.isFile()) size += (await stat(file)).size;
  }
  return size;
}

export async function publishCookbook({output, scriptURL, exportKey, publicURL, fetchImpl = fetch, compress = optimizePhoto}) {
  if (!output || !scriptURLPattern.test(scriptURL || '') || !tokenPattern.test(exportKey || '')) {
    throw new Error('Set the Apps Script /exec URL and a 32-byte cookbook export key before publishing.');
  }
  const baseURL = publicURL ? httpsURL(publicURL) : null;
  if (publicURL && (!baseURL || baseURL.search || baseURL.hash)) throw new Error('The existing public cookbook URL must use HTTPS.');
  if (baseURL && !baseURL.pathname.endsWith('/')) baseURL.pathname += '/';
  const {catalog, photos} = prepareCatalog(await appsScriptRequest(scriptURL, exportKey, fetchImpl, 'exportCatalog', {}, catalogLimit));
  const fetchPhoto = fields => appsScriptRequest(scriptURL, exportKey, fetchImpl, 'exportPhoto', fields, 12 * 1024 * 1024);
  const target = resolve(output);
  const temporary = await mkdtemp(join(target, '.cookbook-build-'));
  try {
    await mkdir(join(temporary, 'photos'));
    // Keep requests well below Apps Script's account concurrency limit.
    for (let index = 0; index < photos.length; index += 4) {
      const results = await Promise.allSettled(photos.slice(index, index + 4).map(async photo => {
        const destination = join(temporary, photo.path);
        const published = await fromExistingSite(baseURL, photo, fetchImpl);
        if (published) {
          await writeFile(destination, published, {flag:'wx'});
          return;
        }
        const bytes = await retrievePhoto(photo, fetchPhoto);
        if (photo.outputType === 'image/webp') await compress(bytes, destination);
        else await writeFile(destination, bytes, {flag:'wx'});
      }));
      const failed = results.find(result => result.status === 'rejected');
      if (failed) throw failed.reason;
    }
    await writeFile(join(temporary, 'catalog.json'), JSON.stringify(catalog));
    if (await directorySize(target) > pagesLimit) throw new Error('The cookbook exceeds the GitHub Pages size limit. Reduce the size of the photos.');
    await rename(temporary, join(target, 'public-cookbook'));
  } finally {
    await rm(temporary, {recursive:true, force:true});
  }
  return {recipes:catalog.recipes.length, photos:photos.length};
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const result = await publishCookbook({output:process.argv[2], scriptURL:process.env.COOKBOOK_APPS_SCRIPT_URL,
      exportKey:process.env.COOKBOOK_EXPORT_KEY, publicURL:process.env.COOKBOOK_PAGES_URL});
    console.log(`Staged ${result.recipes} recipes and ${result.photos} photos for public browsing.`);
  } catch (error) {
    console.error(`Cookbook export failed. ${error.message}`);
    process.exitCode = 1;
  }
}
