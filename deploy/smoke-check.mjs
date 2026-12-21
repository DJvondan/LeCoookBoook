import assert from "node:assert/strict";
import {randomBytes} from "node:crypto";
import {pathToFileURL} from "node:url";

function parseURL(value, {originOnly = false} = {}) {
  const url = new URL(value);
  const loopback = url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
  if ((url.protocol !== "https:" && !loopback) || url.username || url.password || url.search || url.hash ||
      (originOnly && url.pathname !== "/")) {
    throw new Error("Use an HTTPS backend origin and frontend URL. HTTP is allowed for local loopback tests.");
  }
  return url;
}

export async function checkDeployment(backendOrigin, frontendURL, {publicCookbook = false} = {}) {
  const backend = parseURL(backendOrigin, {originOnly:true});
  const frontend = parseURL(frontendURL);
  const request = (path, options) => fetch(new URL(path, backend), {
    redirect:"manual", signal:AbortSignal.timeout(10000), ...options
  });

  const health = await request("/health");
  assert.equal(health.status, 200, "Backend health endpoint should return HTTP 200.");
  assert.equal((await health.json()).ok, true, "Backend health endpoint should identify a running cookbook server.");

  const anonymous = await request("/api/cookbook", {headers:{Origin:frontend.origin}});
  if (publicCookbook) {
    assert.equal(anonymous.status, 200, "The shared cookbook must load without sign-in.");
    assert.equal(anonymous.headers.get("access-control-allow-origin"), frontend.origin);
    const {recipes} = await anonymous.json();
    assert.ok(Array.isArray(recipes), "The guest response should include the recipe list.");
    assert.ok(recipes.every(recipe => recipe.canModify === false && !Object.hasOwn(recipe, "author")), "Guest recipes must be read-only and omit author accounts.");
    const storedPhoto = name => typeof name === "string" && /^[^/:\\]+\.(?:png|webp|jpe?g|gif|avif)$/i.test(name);
    const withPhoto = recipes.find(recipe => recipe.image_paths?.some(storedPhoto));
    if (withPhoto) {
      const name = withPhoto.image_paths.find(storedPhoto);
      const path = `/api/recipes/${encodeURIComponent(withPhoto.id)}/image?${new URLSearchParams({name})}`;
      const photo = await request(path, {headers:{Origin:frontend.origin}});
      assert.equal(photo.status, 200, "Recipe photos must load without sign-in.");
      assert.match(photo.headers.get("content-type") || "", /^image\//);
      await photo.arrayBuffer();
    }
  } else {
    assert.equal(anonymous.status, 401, "The private cookbook must require a visitor session.");
  }

  const guestWrite = await request("/api/recipes", {method:"POST", headers:{Origin:frontend.origin}});
  assert.equal(guestWrite.status, 401, "Adding a recipe must require a visitor session.");

  const preflight = await request("/api/cookbook", {method:"OPTIONS", headers:{
    Origin:frontend.origin, "Access-Control-Request-Method":"GET", "Access-Control-Request-Headers":"authorization"
  }});
  assert.equal(preflight.status, 204, "The configured frontend should be able to preflight authenticated requests.");
  assert.equal(preflight.headers.get("access-control-allow-origin"), frontend.origin, "CORS should allow the exact frontend origin.");
  assert.match(preflight.headers.get("access-control-allow-headers") || "", /\bauthorization\b/i, "CORS should allow the app's authorization header.");
  assert.equal(preflight.headers.get("access-control-allow-credentials"), null, "The frontend should not require cross-site cookies.");

  const untrusted = await request("/api/cookbook", {method:"OPTIONS", headers:{Origin:"https://cookbook-origin-test.invalid"}});
  assert.equal(untrusted.status, 403, "The API should reject an unconfigured frontend origin.");
  assert.equal(untrusted.headers.get("access-control-allow-origin"), null, "An unconfigured origin should not receive CORS permission.");

  const challenge = randomBytes(32).toString("base64url");
  const start = await request(`/auth/start?${new URLSearchParams({challenge})}`);
  assert.equal(start.status, 303, "Sign-in should redirect to Google.");
  assert.equal(start.headers.get("referrer-policy"), "no-referrer", "The OAuth redirect should suppress referrers.");
  assert.equal(start.headers.get("set-cookie"), null, "Sign-in should not require a backend cookie.");
  const target = new URL(start.headers.get("location"));
  assert.equal(target.origin + target.pathname, "https://accounts.google.com/o/oauth2/v2/auth", "Sign-in should use the Google authorization endpoint.");
  assert.equal(target.searchParams.get("redirect_uri"), new URL("/auth/callback", backend).href, "Google should return to this backend's exact callback URL.");
  assert.equal(target.searchParams.get("response_type"), "code", "Sign-in should use an authorization code.");
  assert.equal(target.searchParams.get("code_challenge_method"), "S256", "Sign-in must use PKCE with SHA-256.");
  assert.deepEqual(target.searchParams.get("scope")?.split(/\s+/).sort(), ["email", "openid", "profile"], "Visitor sign-in should request identity scopes only.");

  const state = target.searchParams.get("state");
  assert.ok(state, "The Google authorization request should include an OAuth state value.");
  const cancelled = await request(`/auth/callback?${new URLSearchParams({state, error:"access_denied"})}`);
  assert.equal(cancelled.status, 303, "A cancelled sign-in should return to the frontend.");
  frontend.hash = "auth_error=denied";
  assert.equal(cancelled.headers.get("location"), frontend.href, "Sign-in should return to the exact frontend URL, including its path.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [backendOrigin, frontendURL, mode, ...extra] = process.argv.slice(2);
  if (!backendOrigin || !frontendURL || (mode !== undefined && mode !== "--public") || extra.length) {
    console.error("Usage: node deploy/smoke-check.mjs <backend-origin> <frontend-url> [--public]");
    process.exitCode = 1;
  } else {
    try {
      await checkDeployment(backendOrigin, frontendURL, {publicCookbook:mode === "--public"});
      console.log("Backend health, cookbook access, write protection, CORS and Google redirect verified.");
    } catch (error) {
      console.error(`Cookbook smoke check failed. ${error.message}`);
      process.exitCode = 1;
    }
  }
}
