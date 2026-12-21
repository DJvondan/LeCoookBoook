import assert from 'node:assert/strict';
import {mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {publishCookbook} from '../scripts/publish-cookbook.mjs';

const scriptURL = 'https://script.google.com/macros/s/test-script/exec';
const publicURL = 'https://example.github.io/cookbook/';
const exportKey = 'a'.repeat(43);
const key = 'b'.repeat(43);
const recipe = {
  id:'stew', title:'Tomato stew', canModify:false,
  steps:[
    {action:'Mix the sauce', produces:{id:'sauce', name:'Tomato sauce'}},
    {action:'Add the sauce', prepared_ids:['sauce']}
  ],
  image_paths:['stew.png', 'https://example.test/other.jpg', 'missing.png']
};
const catalog = {recipes:[recipe], settings:{categories:['Dinner']}, assets:[{key, recipeId:'stew', name:'stew.png', mimeType:'image/png'}]};
const photo = Buffer.from('public recipe photo');

async function outputFolder(t) {
  const output = await mkdtemp(join(tmpdir(), 'cookbook-publish-test-'));
  t.after(() => rm(output, {recursive:true, force:true}));
  return output;
}

test('publishes the recipes and photos without sending the export key to a ContentService redirect', async t => {
  const output = await outputFolder(t);
  const actions = [];
  let redirects = 0;
  const result = await publishCookbook({output, scriptURL, exportKey, publicURL,
    compress:async (bytes, destination) => {
      assert.deepEqual(bytes, photo);
      await writeFile(destination, 'compressed photo');
    }, fetchImpl:async (target, options) => {
    const url = new URL(target);
    assert.equal(url.searchParams.has('exportKey'), false);
    if (url.origin === 'https://example.github.io') return new Response(null, {status:404});
    if (url.origin === 'https://script.googleusercontent.com') {
      redirects++;
      assert.equal(options.body, undefined);
      assert.equal(options.headers, undefined);
      return Response.json({ok:true, data:catalog});
    }
    assert.equal(url.href, scriptURL);
    assert.equal(options.redirect, 'manual');
    const {action, exportKey:sentKey, ...fields} = JSON.parse(options.body);
    assert.equal(sentKey, exportKey);
    actions.push(action);
    if (action === 'exportCatalog') return Response.redirect('https://script.googleusercontent.com/macros/echo?user_content_key=opaque', 302);
    assert.deepEqual(fields, {recipeId:'stew', name:'stew.png', key});
    return Response.json({ok:true, data:{mimeType:'image/png', base64:photo.toString('base64')}});
  }});
  assert.deepEqual(result, {recipes:1, photos:1});
  assert.deepEqual(actions, ['exportCatalog', 'exportPhoto']);
  assert.equal(redirects, 1);
  const published = await readFile(join(output, 'public-cookbook', 'catalog.json'), 'utf8');
  assert.deepEqual(JSON.parse(published), {recipes:[{...recipe, image_paths:[`photos/v1-${key}.webp`, 'https://example.test/other.jpg']}],
    settings:catalog.settings, photos:[{recipeId:'stew', name:'stew.png', path:`photos/v1-${key}.webp`}]});
  assert.equal(published.includes(exportKey), false);
  assert.equal(await readFile(join(output, 'public-cookbook', 'photos', `v1-${key}.webp`), 'utf8'), 'compressed photo');
});

test('reuses unchanged photos from the current public site and never reads them from Drive during guest visits', async t => {
  const output = await outputFolder(t);
  const result = await publishCookbook({output, scriptURL, exportKey, publicURL, fetchImpl:async (url, options) => {
    if (url === scriptURL) {
      assert.equal(JSON.parse(options.body).action, 'exportCatalog');
      return Response.json({ok:true, data:catalog});
    }
    assert.equal(String(url), `${publicURL}public-cookbook/photos/v1-${key}.webp`);
    assert.equal(options.headers, undefined);
    return new Response(photo, {headers:{'Content-Type':'image/webp'}});
  }});
  assert.equal(result.photos, 1);
  assert.deepEqual(await readFile(join(output, 'public-cookbook', 'photos', `v1-${key}.webp`)), photo);
});

test('a failed export leaves the site without a partial catalog', async t => {
  const output = await outputFolder(t);
  const publish = fetchImpl => publishCookbook({output, scriptURL, exportKey, fetchImpl});
  await assert.rejects(publish(async () => Response.redirect('https://example.test/redirect', 302)), /outside Google Content Service/);
  await assert.rejects(publish(async () => Response.json({ok:true, data:{...catalog, recipes:[{...recipe, author:'person@example.test'}]}})), /non-public recipe/);
  await assert.rejects(publish(async (_, options) => JSON.parse(options.body).action === 'exportCatalog'
    ? Response.json({ok:true, data:catalog}) : Response.json({ok:false, reason:'stalePhoto'})), /stalePhoto/);
  assert.deepEqual(await readdir(output), []);
});
