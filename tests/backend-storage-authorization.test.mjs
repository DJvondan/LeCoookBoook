import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { createStorageAuthorization } from "../backend/authorize-storage.mjs";

const driveScope = "https://www.googleapis.com/auth/drive";
const callbackURL = "http://localhost:8765/oauth/callback";

function fixture(result) {
  const calls = [];
  const flow = createStorageAuthorization({
    clientId:"storage-client.apps.googleusercontent.com", clientSecret:"storage-secret",
    async fetchImpl(url, options) {
      calls.push({url, options});
      return Response.json(result);
    }
  });
  const google = new URL(flow.authorizationURL);
  const params = new URLSearchParams({state:google.searchParams.get("state"), code:"google-code"});
  return {flow, google, params, calls};
}

test("storage grant uses a loopback callback, offline access and PKCE with only the required Drive scope", async () => {
  const {flow, google, params, calls} = fixture({scope:driveScope, refresh_token:"fake-refresh", access_token:"discarded-access"});
  assert.equal(google.origin, "https://accounts.google.com");
  assert.equal(google.searchParams.get("redirect_uri"), callbackURL);
  assert.equal(google.searchParams.get("scope"), driveScope);
  assert.equal(google.searchParams.get("access_type"), "offline");
  assert.equal(google.searchParams.get("include_granted_scopes"), "false");
  assert.match(google.searchParams.get("prompt"), /\bconsent\b/);
  assert.equal(google.searchParams.get("code_challenge_method"), "S256");
  assert.ok(!google.href.includes("storage-secret"));

  const bogus = new URLSearchParams(params);
  bogus.set("state", "A".repeat(43));
  await assert.rejects(flow.exchange(bogus), /does not match/);
  assert.deepEqual(calls, []);
  const result = await flow.exchange(params);
  assert.equal(result.refreshToken, "fake-refresh");
  assert.ok(!Object.values(result).includes("discarded-access"));
  await assert.rejects(flow.exchange(params), /does not match/);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://oauth2.googleapis.com/token");
  const body = calls[0].options.body;
  assert.equal(body.get("client_secret"), "storage-secret");
  assert.equal(body.get("redirect_uri"), callbackURL);
  assert.equal(createHash("sha256").update(body.get("code_verifier")).digest("base64url"), google.searchParams.get("code_challenge"));
});

test("storage grant rejects denial, wrong scope and absent refresh credentials", async () => {
  const denied = fixture({});
  denied.params.set("error", "access_denied");
  await assert.rejects(denied.flow.exchange(denied.params), /declined/);
  assert.deepEqual(denied.calls, []);

  for (const scope of [undefined, `${driveScope}.file`, `${driveScope} openid`]) {
    const wrong = fixture({scope, refresh_token:"fake-refresh"});
    await assert.rejects(wrong.flow.exchange(wrong.params), /did not grant exactly/);
  }
  const offline = fixture({scope:driveScope, access_token:"short-lived-access"});
  await assert.rejects(offline.flow.exchange(offline.params), /did not issue a refresh token/);
});
