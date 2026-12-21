const assert = require("node:assert/strict");
const {createHash} = require("node:crypto");
const {readFileSync} = require("node:fs");
const path = require("node:path");
const test = require("node:test");
const vm = require("node:vm");

const script = readFileSync(path.join(__dirname, "../apps-script/Drive.gs"), "utf8");
const config = {driveFolderId:"cookbook", draftsFolderId:"drafts"};
const admin = {role:"admin", sub:"admin-id", email:"admin@example.test"};
const writer = {role:"writer", sub:"writer-id", email:"writer@example.test"};
const other = {role:"writer", sub:"other-id", email:"other@example.test"};
const reader = {role:"reader", sub:"reader-id", email:"reader@example.test"};
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAAAAgABSK+kcQAAAABJRU5ErkJggg==", "base64");
const dataPhoto = `data:image/png;base64,${png.toString("base64")}`;
const plain = value => JSON.parse(JSON.stringify(value));

function fixture() {
  let counter = 0;
  let clock = 0;
  let now = Date.UTC(2026, 11, 21);
  let propertySweeps = 0;
  let locked = false;
  let failWrite = () => false;
  const items = new Map();
  const cached = new Map();
  const properties = new Map();

  function iterator(items) {
    let count = 0;
    return {hasNext:() => count < items.length, next:() => items[count++]};
  }

  function blob(contents, type = "application/octet-stream", name = "") {
    const bytes = typeof contents === "string" ? Buffer.from(contents, "utf8") : Buffer.from(contents);
    return {bytes, type, name, getBytes:() => [...bytes], getDataAsString:() => bytes.toString("utf8")};
  }

  function add(id, name, parent, data) {
    const item = {
      id, name, parent, data, trashed:false, updated:++clock, access:"PRIVATE", editors:[], viewers:[],
      getId() { return this.id; },
      getName() { return this.name; },
      getParents() { return iterator(this.parent ? [items.get(this.parent)] : []); },
      isTrashed() { return this.trashed; },
      setTrashed(value) { this.trashed = value; return this; },
      getOwner() { return {getEmail:() => "operator@example.test"}; },
      getEditors() { return this.editors.map(email => ({getEmail:() => email})); },
      getViewers() { return this.viewers; },
      getSharingAccess() { return this.access; },
      getLastUpdated() { return new Date(this.updated); },
      getMimeType() { return this.data?.type || "application/vnd.google-apps.folder"; },
      getSize() { return this.data?.bytes.length || 0; },
      getBlob() { return this.data; },
      setContent(content) {
        if (failWrite(this, content)) throw new Error("Unsuccessful Drive write");
        this.data = blob(content, this.data.type, this.name);
        this.updated = ++clock;
        return this;
      },
      makeCopy(copyName, destination) {
        return add(`item-${++counter}`, copyName, destination.id, blob(this.data.bytes, this.data.type, copyName));
      },
      getFiles() { return iterator([...items.values()].filter(item => item.parent === this.id && item.data)); },
      getFolders() { return iterator([...items.values()].filter(item => item.parent === this.id && !item.data)); },
      getFilesByName(name) { return iterator([...items.values()].filter(item => item.parent === this.id && item.data && item.name === name)); },
      getFoldersByName(name) { return iterator([...items.values()].filter(item => item.parent === this.id && !item.data && item.name === name)); },
      createFolder(name) { return add(`item-${++counter}`, name, this.id); },
      createFile(contents) { return add(`item-${++counter}`, contents.name, this.id, contents); }
    };
    items.set(id, item);
    return item;
  }

  function lookup(id, file) {
    const item = items.get(id);
    if (!item || Boolean(item.data) !== file) throw new Error("Drive item unavailable");
    return item;
  }

  const context = {
    Date:class extends Date { static now() { return now; } },
    DriveApp:{Access:{PRIVATE:"PRIVATE"}, getFileById:id => lookup(id, true), getFolderById:id => lookup(id, false)},
    Utilities:{
      DigestAlgorithm:{SHA_256:"sha256"}, Charset:{UTF_8:"utf8"}, newBlob:blob,
      base64Encode:bytes => Buffer.from(bytes).toString("base64"),
      base64EncodeWebSafe:bytes => Buffer.from(bytes).toString("base64url"),
      base64Decode:encoded => [...Buffer.from(encoded, "base64")],
      computeDigest:(algorithm, contents) => [...createHash(algorithm).update(contents, "utf8").digest()]
    },
    CacheService:{getScriptCache:() => ({
      putAll(values) { for (const [key, value] of Object.entries(values)) cached.set(key, value); },
      get:key => cached.get(key) || null
    })},
    PropertiesService:{getScriptProperties:() => ({
      getProperty:key => properties.get(key) || null,
      getKeys() { propertySweeps++; return [...properties.keys()]; },
      deleteProperty:key => properties.delete(key),
      setProperty:(key, value) => properties.set(key, value)
    })},
    LockService:{getScriptLock:() => ({
      tryLock() { if (locked) return false; locked = true; return true; },
      releaseLock() { locked = false; }
    })}
  };
  vm.runInNewContext(`${script}\nglobalThis.storage = AppsScriptDrive;`, context);
  add("root", "My Drive");
  add("cookbook", "Original cookbook", "root");
  add("drafts", "Private contributions", "root");
  add("outside", "Unrelated Drive folder", "root");
  return {
    items, storage:context.storage, folder:(id, parent, name = id) => add(id, name, parent),
    put:(id, parent, name, contents, type = "application/json") => add(id, name, parent,
      blob(type === "application/json" ? JSON.stringify(contents) : contents, type, name)),
    fail:predicate => { failWrite = predicate; },
    properties, propertySweeps:() => propertySweeps,
    advanceDay:() => { now += 86400000; return Math.floor(now / 86400000); }
  };
}

function denied(operation, status, reason) {
  assert.throws(operation, error => error.status === status && error.reason === reason);
}

test("exports the existing flat and nested cookbook with only linked photos and public recipe fields", () => {
  const f = fixture();
  f.folder("recipe-index", "cookbook", "recipes");
  f.folder("dinner", "recipe-index");
  f.folder("soup-folder", "dinner");
  f.folder("old-folder", "cookbook", "flat-recipe");
  f.folder("backgrounds", "cookbook");
  f.put("old-doc", "old-folder", "recipe.json", {id:"old", title:"Old recipe", author:"past-owner@example.test", cook_time:20});
  f.put("root-doc", "cookbook", "old-root.json", {id:"root-recipe", title:"Root recipe"});
  f.put("nested-doc", "soup-folder", "soup.json", {
    id:"soup", title:"Soup", category:"Dinner", author:writer.email, driveId:"private1", pending:true,
    ingredients:[{id:"oil", name:"Olive oil", quantity:"2 tsp", notesOwner:writer.email}],
    steps:[
      {action:"Heat oil", ingredient_ids:["oil"], duration_seconds:25, notesOwner:writer.email,
        produces:{id:"oil-mixture", name:"Seasoned oil", notesOwner:writer.email}},
      {action:"Stir in the seasoned oil", prepared_ids:["oil-mixture"]}
    ],
    image_paths:["soup.png", "missing.jpg", "https://photos.example.test/soup.jpg", "../outside.png", "https://me:password@photos.example.test/no.jpg"]
  });
  const image = f.put("private-drive-photo-id", "soup-folder", "soup.png", png, "image/png");
  f.put("unlinked", "soup-folder", "unlinked.png", png, "image/png");
  f.put("settings", "cookbook", "cookbook-settings.json", {categories:["Dinner"], originColors:{France:"#123456"}, owner:admin.email});
  f.put("external", "outside", "recipe.json", {id:"outside", title:"Not a cookbook recipe"});
  f.put("background-decoy", "backgrounds", "decoy.json", {id:"background", title:"Not a recipe"});
  f.put("private-draft-decoy", "drafts", "recipe.json", {id:"private", title:"Private draft"});
  const exportConfig = {driveFolderId:config.driveFolderId};
  const result = plain(f.storage.exportCatalog(exportConfig));
  assert.deepEqual(result.recipes.map(recipe => recipe.id).sort(), ["old", "root-recipe", "soup"]);
  const soup = result.recipes.find(recipe => recipe.id === "soup");
  assert.deepEqual(soup, {
    id:"soup", title:"Soup", category:"Dinner",
    ingredients:[{id:"oil", name:"Olive oil", quantity:"2 tsp"}],
    steps:[
      {action:"Heat oil", ingredient_ids:["oil"], duration_seconds:25, produces:{id:"oil-mixture", name:"Seasoned oil"}},
      {action:"Stir in the seasoned oil", prepared_ids:["oil-mixture"]}
    ],
    image_paths:["soup.png", "missing.jpg", "https://photos.example.test/soup.jpg"], canModify:false
  });
  assert.deepEqual(result.settings, {schema_version:1, categories:["Dinner"], originColors:{France:"#123456"}});
  assert.equal(result.assets.length, 1);
  const [{key, name, recipeId, mimeType}] = result.assets;
  assert.match(key, /^[\w-]{43}$/);
  assert.equal(JSON.stringify(result).includes(image.id), false);
  assert.equal(name, "soup.png");
  assert.equal(recipeId, "soup");
  assert.equal(mimeType, "image/png");
  assert.deepEqual(plain(f.storage.exportPhoto(exportConfig, recipeId, name, key)), {mimeType, base64:png.toString("base64")});
  denied(() => f.storage.exportPhoto(config, recipeId, "unlinked.png", key), 404, "assetNotFound");
  image.updated++;
  denied(() => f.storage.exportPhoto(config, recipeId, name, key), 409, "photoChanged");
  const refreshed = f.storage.exportCatalog(config).assets[0];
  assert.notEqual(refreshed.key, key);
  image.parent = "outside";
  denied(() => f.storage.exportPhoto(config, recipeId, name, refreshed.key), 409, "photoChanged");
});

test("contributors submit private drafts and only the admin-approved revision reaches the original cookbook", () => {
  const f = fixture();
  const input = {
    id:"salad", title:"Chopped salad", category:"Starter", image_paths:[dataPhoto],
    author:other.email, creatorSub:other.sub, ingredients:[{id:"pepper", name:"Pepper", quantity:"1 tsp"}],
    steps:[
      {action:"Mix the dressing", ingredient_ids:["pepper"], produces:{id:"dressing", name:"Dressing"}},
      {action:"Toss with the dressing", prepared_ids:["dressing"], duration_seconds:10}
    ]
  };
  denied(() => f.storage.create(null, input, config), 401, "sessionRequired");
  denied(() => f.storage.create(reader, input, config), 403, "readerOnly");
  const first = f.storage.create(writer, input, config);
  assert.equal(first.pending, true);
  assert.equal(first.canModify, true);
  assert.equal(first.author, undefined);
  assert.deepEqual(plain(first.steps), input.steps);
  const [name] = first.image_paths;
  assert.match(name, /^image-[\w-]{43}\.png$/);
  assert.equal(f.storage.exportCatalog(config).recipes.length, 0);
  assert.equal(f.storage.list(reader, config).recipes.length, 0);
  assert.equal(f.storage.list(other, config).recipes.length, 0);
  assert.equal(f.storage.list(admin, config).recipes[0].pendingRevision, first.pendingRevision);
  denied(() => f.storage.image(other, input.id, name, config), 404, "assetNotFound");
  assert.equal(f.storage.image(writer, input.id, name, config).base64, png.toString("base64"));
  denied(() => f.storage.create(other, input, config), 409, "recipeAlreadyExists");
  denied(() => f.storage.update(other, input.id, input, config), 404, "recipeNotFound");
  denied(() => f.storage.publish(writer, input.id, config, first.pendingRevision), 403, "cookbookAdminRequired");
  const second = f.storage.update(writer, input.id, {...input, title:"Chopped garden salad", image_paths:[name]}, config);
  assert.notEqual(second.pendingRevision, first.pendingRevision);
  denied(() => f.storage.publish(admin, input.id, config, first.pendingRevision), 409, "recipeConflict");
  assert.equal(f.storage.exportCatalog(config).recipes.length, 0);
  const published = f.storage.publish(admin, input.id, config, second.pendingRevision);
  assert.equal(published.pending, undefined);
  assert.equal(published.title, "Chopped garden salad");
  const viewed = f.storage.exportCatalog(config);
  assert.equal(viewed.recipes[0].title, published.title);
  assert.deepEqual(plain(viewed.recipes[0].steps), input.steps);
  assert.equal(viewed.assets[0].name, name);
  assert.equal(f.storage.list(writer, config).recipes[0].canModify, true);
  assert.equal(f.storage.list(other, config).recipes[0].canModify, false);
  const original = [...f.items.values()].find(item => item.name === "chopped-garden-salad.json");
  assert.equal(JSON.parse(original.getBlob().getDataAsString()).author, writer.email);
  const update = f.storage.update(writer, input.id, {...published, title:"Tomato salad"}, config);
  assert.equal(update.pending, true);
  assert.equal(f.storage.list(writer, config).recipes[0].title, "Tomato salad");
  assert.equal(f.storage.list(other, config).recipes[0].title, published.title);
  assert.equal(f.storage.exportCatalog(config).recipes[0].title, published.title);
  const approved = f.storage.publish(admin, input.id, config, update.pendingRevision);
  assert.equal(approved.id, input.id);
  assert.equal(f.storage.exportCatalog(config).recipes[0].title, "Tomato salad");
  assert.equal(JSON.parse(original.getBlob().getDataAsString()).title, "Tomato salad");
});

test("rejects malformed, duplicate and forward prepared component links", () => {
  const f = fixture();
  const make = {action:"Mix the sauce", produces:{id:"sauce", name:"Sauce"}};
  const use = {action:"Add the sauce", prepared_ids:["sauce"]};
  const invalidSteps = [
    [use, make],
    [make, make],
    [{...make, ...use}],
    [use],
    [{...make, produces:{id:"", name:"Sauce"}}],
    [{...use, prepared_ids:"sauce"}]
  ];
  for (const steps of invalidSteps) {
    denied(() => f.storage.create(writer, {id:"salad", title:"Salad", steps}, config), 400, "invalidRecipe");
  }
});

test("rejects stale approvals, prevents claiming legacy authorship, and leaves original metadata intact", () => {
  const f = fixture();
  f.folder("legacy", "cookbook");
  const legacy = f.put("legacy-file", "legacy", "recipe.json", {
    id:"legacy", title:"Legacy soup", author:writer.email, externalMetadata:{origin:"paper"}
  });
  denied(() => f.storage.update(writer, "legacy", {id:"legacy", title:"Claimed soup"}, config), 403, "recipeOwnedByAnotherAuthor");
  f.storage.update(admin, "legacy", {id:"legacy", title:"Better soup"}, config);
  assert.deepEqual(JSON.parse(legacy.getBlob().getDataAsString()).externalMetadata, {origin:"paper"});
  assert.equal(JSON.parse(legacy.getBlob().getDataAsString()).author, writer.email);
  const draft = f.storage.create(writer, {id:"new", title:"New recipe"}, config);
  f.storage.publish(admin, draft.id, config, draft.pendingRevision);
  const revised = f.storage.update(writer, draft.id, {id:draft.id, title:"Revised"}, config);
  const current = [...f.items.values()].find(file => file.name === "new-recipe.json");
  current.setContent(JSON.stringify({...JSON.parse(current.getBlob().getDataAsString()), title:"External save"}));
  denied(() => f.storage.publish(admin, draft.id, config, revised.pendingRevision), 409, "recipeConflict");
  const withdrawn = f.storage.remove(writer, draft.id, config);
  assert.equal(withdrawn.publishedChanged, false);
  assert.equal(withdrawn.recipe.title, "External save");
  assert.equal(f.storage.list(writer, config).recipes.find(recipe => recipe.id === draft.id).title, "External save");
  denied(() => f.storage.remove(writer, draft.id, config), 403, "cookbookAdminRequired");
  assert.deepEqual(plain(f.storage.remove(admin, draft.id, config)), {publishedChanged:true, recipe:null});
  assert.deepEqual(plain(f.storage.exportCatalog(config).recipes.map(recipe => recipe.id)), ["legacy"]);
});

test("retries an approval after a metadata write failure without adding a duplicate", () => {
  const f = fixture();
  const draft = f.storage.create(writer, {id:"pie", title:"Apple pie", image_paths:[dataPhoto]}, config);
  f.fail(file => file.name === "contribution.json");
  assert.throws(() => f.storage.publish(admin, draft.id, config, draft.pendingRevision), /Unsuccessful Drive write/);
  assert.equal(f.storage.exportCatalog(config).recipes.length, 1);
  f.fail(() => false);
  f.storage.publish(admin, draft.id, config, draft.pendingRevision);
  assert.equal(f.storage.exportCatalog(config).recipes.length, 1);
  assert.equal(f.storage.exportCatalog(config).assets.length, 1);
  assert.equal(f.storage.list(writer, config).recipes[0].canModify, true);
});

test("refuses shared or overlapping draft folders and rate-limits a verified writer account", () => {
  const f = fixture();
  f.items.get("drafts").parent = "cookbook";
  denied(() => f.storage.exportCatalog(config), 503, "storageNotConfigured");
  f.items.get("drafts").parent = "root";
  f.items.get("drafts").editors.push("invited@example.test");
  denied(() => f.storage.create(writer, {id:"one", title:"First"}, config), 503, "draftsNotPrivate");
  f.items.get("drafts").editors.length = 0;
  const input = {id:"one", title:"First"};
  f.storage.create(writer, input, config);
  for (let count = 1; count < 20; count++) f.storage.update(writer, input.id, {...input, title:`Change ${count}`}, config);
  denied(() => f.storage.update(writer, input.id, input, config), 429, "contributionRateLimited");
  assert.equal(f.storage.create(other, {id:"two", title:"Second"}, config).pending, true);
});

test("prunes expired contribution limits once on the next active day and preserves other properties", () => {
  const f = fixture();
  const writerKey = actor => `contribution-limit-${createHash("sha256").update(actor.sub).digest("base64url")}`;
  f.storage.create(writer, {id:"one", title:"First"}, config);
  f.storage.create(other, {id:"two", title:"Second"}, config);
  assert.equal(f.propertySweeps(), 1);
  assert.ok(f.properties.has(writerKey(other)));
  const activeKey = writerKey({sub:"active-writer"});
  const day = f.advanceDay();
  f.properties.set(activeKey, JSON.stringify({day, daily:2}));
  f.properties.set("other-setting", "retain");
  f.storage.update(writer, "one", {id:"one", title:"Changed"}, config);
  assert.equal(f.properties.has(writerKey(other)), false);
  assert.equal(JSON.parse(f.properties.get(writerKey(writer))).daily, 1);
  assert.equal(JSON.parse(f.properties.get(activeKey)).daily, 2);
  assert.equal(f.properties.get("other-setting"), "retain");
  f.storage.update(writer, "one", {id:"one", title:"Changed again"}, config);
  assert.equal(f.propertySweeps(), 2);
});

test("only admins change settings, images and ratings stay scoped, and settings retain stored metadata", () => {
  const f = fixture();
  const settings = f.put("settings", "cookbook", "cookbook-settings.json", {
    categories:["Dinner"], originColors:{France:"#123456"}, privateLabel:"retain"
  });
  f.folder("backgrounds", "cookbook");
  f.put("background", "backgrounds", "default.png", png, "image/png");
  assert.equal(f.storage.background(reader, "default.png", config).base64, png.toString("base64"));
  const before = f.storage.getSettings(reader, config);
  const next = {...before, categories:["Dinner", "Dessert"]};
  denied(() => f.storage.settings(writer, next, before, config), 403, "cookbookAdminRequired");
  f.storage.settings(admin, next, before, config);
  assert.equal(JSON.parse(settings.getBlob().getDataAsString()).privateLabel, "retain");
  denied(() => f.storage.settings(admin, next, before, config), 409, "cookbookSettingsConflict");
  const item = f.storage.create(writer, {id:"cake", title:"Cake"}, config);
  const ratedDraft = f.storage.rate(writer, item.id, 4, config);
  const ready = f.storage.publish(admin, item.id, config, ratedDraft.pendingRevision);
  assert.equal(ready.rating, 4);
  denied(() => f.storage.rate(reader, item.id, 5, config), 403, "readerOnly");
  denied(() => f.storage.rate(other, item.id, 5, config), 403, "recipeOwnedByAnotherAuthor");
});
