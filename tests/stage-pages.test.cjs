const assert = require("node:assert/strict");
const { spawnSync } = require("node:child_process");
const { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } = require("node:fs");
const { tmpdir } = require("node:os");
const { dirname, join, resolve } = require("node:path");
const { test } = require("node:test");
const { runInNewContext } = require("node:vm");
const { stagePages } = require("../scripts/stage-pages.cjs");

const root = resolve(__dirname, "..");

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "lecoookboook-pages-"));
  t.after(() => {
    assert.equal(dirname(resolve(dir)), resolve(tmpdir()));
    rmSync(dir, {recursive:true, force:true});
  });
  return dir;
}

function config(root) {
  const context = {window:{}};
  runInNewContext(readFileSync(join(root, "config.js"), "utf8"), context);
  return context.window.LECOOOKBOOOK_CONFIG;
}

test("the Pages CLI includes local entry points and copies the production config byte for byte", t => {
  const output = join(fixture(t), "site");
  const result = spawnSync(process.execPath, [join(root, "scripts", "stage-pages.cjs"), output], {encoding:"utf8"});
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(readFileSync(join(output, "config.js")), readFileSync(join(root, "config.js")));
  const html = readFileSync(join(output, "index.html"), "utf8");
  const assets = [...html.matchAll(/(?:src|href)="([^"?:]+\.(?:js|css))(?:\?[^"\s]*)?"/g)];
  assert.ok(assets.length > 10);
  for (const [, file] of assets) assert.ok(existsSync(join(output, file)), `missing ${file}`);
  assert.ok(existsSync(join(output, "vendor", "emoji-picker-element-data-1.9.0", "en.json")));
  for (const file of ["apps-script", "backend", ".env", ".github", "docs", "tests"]) assert.equal(existsSync(join(output, file)), false);
});

test("preview changes only the staged config and excludes extra files from asset directories", t => {
  const folder = fixture(t);
  const source = stagePages({output:join(folder, "source")});
  const original = readFileSync(join(source, "config.js"), "utf8").replace(/\r?\n/g, "\r\n");
  writeFileSync(join(source, "config.js"), original);
  writeFileSync(join(source, "assets", "secret.json"), "do not publish");
  const output = stagePages({root:source, output:join(folder, "preview"), backendOrigin:"https://preview.example.com:8443/",
    privacyPolicyURL:"https://preview.example.com/privacy.html?a=b"});
  const settings = config(output);
  assert.equal(settings.googleAuthBackendUrl, "https://preview.example.com:8443");
  assert.equal(settings.privacyPolicyUrl, "https://preview.example.com/privacy.html?a=b");
  assert.equal(readFileSync(join(source, "config.js"), "utf8"), original);
  assert.doesNotMatch(readFileSync(join(output, "config.js"), "utf8"), /(?<!\r)\n/);
  assert.equal(existsSync(join(output, "assets", "secret.json")), false);
});

test("loopback is supported and invalid configuration and reused outputs are rejected", t => {
  const folder = fixture(t);
  const output = stagePages({output:join(folder, "local"), backendOrigin:"http://127.0.0.1:8080"});
  assert.equal(config(output).googleAuthBackendUrl, "http://127.0.0.1:8080");
  assert.throws(() => stagePages({output}), {code:"EEXIST"});
  for (const backendOrigin of ["http://api.example.com", "https://api.example.com/path", "https://api.example.com/#", "https://user:pass@api.example.com", "api.example.com"]) {
    const invalid = join(folder, "invalid-backend");
    assert.throws(() => stagePages({output:invalid, backendOrigin}), /backend origin/);
    assert.equal(existsSync(invalid), false);
  }
  const invalid = join(folder, "invalid-privacy");
  assert.throws(() => stagePages({output:invalid, privacyPolicyURL:"javascript:alert(1)"}), /privacy policy URL.*HTTPS/);
  assert.equal(existsSync(invalid), false);
});

test("the Apps Script build exposes only the public contributor URL and excludes legacy Drive configuration", t => {
  const folder = fixture(t);
  const appsScriptURL = "https://script.google.com/macros/s/test-deployment/exec";
  const output = stagePages({output:join(folder, "site"), appsScriptURL});
  const settings = config(output);
  assert.equal(settings.appsScriptUrl, appsScriptURL);
  assert.equal(settings.appsScriptCatalogMode, "");
  for (const field of ["googleAuthBackendUrl", "googleDriveFolderId", "googleOAuthClientId", "googleOAuthRedirectUri"]) {
    assert.equal(settings[field], "");
  }
  assert.throws(() => stagePages({output:join(folder, "developer"), appsScriptURL:appsScriptURL.replace("/exec", "/dev")}), /ending in \/exec/);
  assert.throws(() => stagePages({output:join(folder, "mixed"), appsScriptURL, backendOrigin:"https://api.example.com"}), /one cookbook service/);
  const guestSite = stagePages({output:join(folder, "guest-site"), appsScriptURL, readOnly:true});
  assert.equal(config(guestSite).appsScriptCatalogMode, "read-only");
  assert.throws(() => stagePages({output:join(folder, "missing-script"), readOnly:true}), /Apps Script URL/);
});
