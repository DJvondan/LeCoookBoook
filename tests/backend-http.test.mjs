import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import test from "node:test";
import { createAuth } from "../backend/auth.mjs";
import { createHandler } from "../backend/server.mjs";

const frontendOrigin = "https://example.github.io";
const frontendURL = `${frontendOrigin}/LeCoookBoook/`;
const backendOrigin = "https://cookbook-api.example.test";

async function listen(t, options) {
  const server = createServer(createHandler({ frontendOrigin, ...options }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

test("the top-level sign-in routes work without popup, Origin, cookie or client script dependencies", async t => {
  const auth = createAuth({ googleClientId: "client.apps.googleusercontent.com", googleClientSecret: "secret",
    backendOrigin, frontendURL });
  const url = await listen(t, { auth });
  const headers = { "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document" };
  const challenge = createHash("sha256").update("browser verifier").digest("base64url");
  const start = await fetch(`${url}/auth/start?challenge=${challenge}`, { redirect: "manual", headers });
  assert.equal(start.status, 303);
  assert.equal(start.headers.get("set-cookie"), null);
  assert.equal(start.headers.get("cache-control"), "no-store");
  assert.equal(start.headers.get("referrer-policy"), "no-referrer");
  const google = new URL(start.headers.get("location"));
  assert.equal(google.origin, "https://accounts.google.com");
  assert.equal(google.searchParams.get("redirect_uri"), `${backendOrigin}/auth/callback`);

  const params = new URLSearchParams({ error: "access_denied", state: google.searchParams.get("state"), return_to: "https://other.example.test/" });
  const callback = await fetch(`${url}/auth/callback?${params}`, { redirect: "manual", headers });
  assert.equal(callback.status, 303);
  assert.equal(callback.headers.get("location"), `${frontendURL}#auth_error=denied`);
  assert.equal(callback.headers.get("set-cookie"), null);
  assert.equal(callback.headers.get("cache-control"), "no-store");
});

test("only the configured Pages origin can use browser requests, and cookbook routes require a live session", async t => {
  const auth = createAuth({ googleClientId: "client.apps.googleusercontent.com", googleClientSecret: "secret",
    backendOrigin, frontendURL });
  const url = await listen(t, { auth });

  const browserHeaders = { Origin: frontendOrigin, "Content-Type": "application/json" };
  const rejectedOrigin = await fetch(`${url}/auth/exchange`, {
    method: "POST", headers: { ...browserHeaders, Origin: "https://other.example.test" }, body: "{}"
  });
  assert.equal(rejectedOrigin.status, 403);
  assert.equal(rejectedOrigin.headers.get("access-control-allow-origin"), null);
  const preflight = await fetch(`${url}/api/cookbook`, { method: "OPTIONS", headers: {
    Origin: frontendOrigin, "Access-Control-Request-Method": "GET", "Access-Control-Request-Headers": "authorization"
  } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get("access-control-allow-origin"), frontendOrigin);
  assert.match(preflight.headers.get("access-control-allow-headers"), /Authorization/i);
  assert.equal(preflight.headers.get("access-control-allow-credentials"), null);
  const invalidHandoff = await fetch(`${url}/auth/exchange`, { method: "POST", headers: browserHeaders, body: "{}" });
  assert.equal(invalidHandoff.status, 400);
  assert.equal(invalidHandoff.headers.get("access-control-allow-origin"), frontendOrigin);
  assert.equal((await invalidHandoff.json()).reason, "invalidSignIn");
  const missingSession = await fetch(`${url}/api/cookbook`, { headers: { Origin: frontendOrigin } });
  assert.equal(missingSession.status, 401);
  assert.equal((await missingSession.json()).reason, "sessionExpired");
});
