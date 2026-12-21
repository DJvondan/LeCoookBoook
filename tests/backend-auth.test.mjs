import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import test from "node:test";
import { createAuth } from "../backend/auth.mjs";

const googleClientId = "test.apps.googleusercontent.com";
const googleClientSecret = "test-secret";
const backendOrigin = "https://backend.example.test";
const frontendURL = "https://example.github.io/LeCoookBoook/";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "google-key", use: "sig", alg: "RS256" };

function encode(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function hash(value) {
  return createHash("sha256").update(value).digest("base64url");
}

function fragment(url) {
  return new URLSearchParams(new URL(url).hash.slice(1));
}

function fixture() {
  let instant = Date.parse("2026-01-01T00:00:00Z"), responseClaims = {}, responseHeader = {}, nonce, corrupt = false;
  let upstreamFailure;
  const calls = [];
  const auth = createAuth({
    googleClientId, googleClientSecret, backendOrigin, frontendURL,
    adminEmails: ["  owner@GMAIL.com  "], writerEmails: ["writer@gmail.com", "claimed@example.test", "editor@workspace.test"],
    adminSubjects: ["pinned-admin"], writerSubjects: ["pinned-writer"],
    now: () => instant,
    async fetchImpl(url, options) {
      calls.push({ url, options });
      if (upstreamFailure === "network") throw new TypeError("Network unavailable");
      if (url === "https://www.googleapis.com/oauth2/v3/certs") {
        return Response.json({ keys: [jwk] }, { headers: { "Cache-Control": "public, max-age=3600" } });
      }
      assert.equal(url, "https://oauth2.googleapis.com/token");
      if (upstreamFailure === "rejected") return Response.json({ error: "invalid_grant" }, { status: 400 });
      const time = Math.floor(instant / 1000);
      const payload = {
        sub: "google-account-190", aud: googleClientId, iss: "https://accounts.google.com", nonce,
        iat: time, exp: time + 3600, email: "family@gmail.com", email_verified: true, ...responseClaims
      };
      const input = `${encode({ alg: "RS256", kid: jwk.kid, ...responseHeader })}.${encode(payload)}`;
      const signature = sign("RSA-SHA256", Buffer.from(input), privateKey);
      if (corrupt) signature[0] ^= 1;
      return Response.json({ id_token: `${input}.${signature.toString("base64url")}`, access_token: "google-credential" });
    }
  });

  function begin() {
    const verifier = randomBytes(32).toString("base64url");
    const authorization = new URL(auth.start(hash(verifier)));
    nonce = authorization.searchParams.get("nonce");
    const params = new URLSearchParams({ state: authorization.searchParams.get("state"), code: "provider-code" });
    return { verifier, authorization, params };
  }

  async function complete(attempt) {
    const returnedURL = await auth.callback(attempt.params);
    const code = fragment(returnedURL).get("auth");
    return { code, returnedURL };
  }

  async function signIn(claims) {
    responseClaims = claims;
    const attempt = begin();
    const { code } = await complete(attempt);
    return auth.exchange({ code, verifier: attempt.verifier });
  }

  return {
    auth, calls, begin, complete, signIn,
    setClaims(claims) { responseClaims = claims; },
    setHeader(header) { responseHeader = header; },
    corruptSignature() { corrupt = true; },
    setUpstreamFailure(reason) { upstreamFailure = reason; },
    advance(ms) { instant += ms; }
  };
}

test("redirect-only Google sign-in gives any verified Gmail account a local reader session", async () => {
  const { auth, begin, complete, calls } = fixture();
  const attempt = begin();
  const authorization = attempt.authorization;
  assert.equal(authorization.origin + authorization.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
  assert.equal(authorization.searchParams.get("scope"), "openid email profile");
  assert.equal(authorization.searchParams.get("include_granted_scopes"), "false");
  assert.equal(authorization.searchParams.get("access_type"), "online");
  assert.equal(authorization.searchParams.get("response_type"), "code");
  assert.equal(authorization.searchParams.get("redirect_uri"), `${backendOrigin}/auth/callback`);
  assert.equal(authorization.searchParams.get("code_challenge_method"), "S256");
  assert.ok(!authorization.href.includes(googleClientSecret));

  const { code, returnedURL } = await complete(attempt);
  assert.ok(returnedURL.startsWith(`${frontendURL}#auth=`));
  assert.ok(!returnedURL.includes("google-credential"));
  const credentials = calls[0].options.body;
  assert.equal(credentials.get("client_secret"), googleClientSecret);
  assert.equal(credentials.get("code"), "provider-code");
  assert.equal(hash(credentials.get("code_verifier")), authorization.searchParams.get("code_challenge"));

  const session = auth.exchange({ code, verifier: attempt.verifier });
  assert.deepEqual(Object.keys(session).sort(), ["actor", "expiresAt", "token"]);
  assert.deepEqual(auth.authenticate(`Bearer ${session.token}`), {
    sub: "google-account-190", email: "family@gmail.com", role: "reader"
  });
  assert.throws(() => auth.authenticate("Bearer google-credential"), { status: 401 });
  assert.equal(calls.length, 2);
});

test("only trusted server whitelist entries grant a writer or administrator role", async () => {
  const { signIn, calls } = fixture();
  assert.equal((await signIn({ email: "Owner@Gmail.com" })).actor.role, "admin");
  assert.equal((await signIn({ email: "writer@gmail.com" })).actor.role, "writer");
  assert.equal((await signIn({ email: "editor@workspace.test", hd: "workspace.test" })).actor.role, "writer");
  assert.equal((await signIn({ email: "claimed@example.test", role: "admin" })).actor.role, "reader");
  assert.equal((await signIn({ email: "other@example.test", sub: "pinned-writer" })).actor.role, "writer");
  assert.equal((await signIn({ email: "other@example.test", sub: "pinned-admin" })).actor.role, "admin");
  assert.equal(calls.filter(({ url }) => url.endsWith("/certs")).length, 1);
});

test("handoff matches the originating browser and callback state and handoff are single use", async () => {
  const { auth, begin, complete, calls } = fixture();
  const attempt = begin();
  const { code } = await complete(attempt);
  assert.match(code, /^[\w-]{43}$/);
  assert.throws(() => auth.exchange({ code, verifier: "A".repeat(43) }), { status: 400 });
  assert.throws(() => auth.exchange({ code, verifier: 123 }), { reason: "invalidSignIn" });
  assert.ok(auth.exchange({ code, verifier: attempt.verifier }).token);
  assert.throws(() => auth.exchange({ code, verifier: attempt.verifier }), { status: 400 });
  assert.equal(fragment((await complete(attempt)).returnedURL).get("auth_error"), "invalid_state");
  assert.equal(calls.length, 2);
});

test("expires pending sign-ins, handoffs and sessions and immediately revokes on logout", async () => {
  const { auth, begin, complete, signIn, advance } = fixture();
  const abandoned = begin();
  advance(15 * 60_000);
  assert.equal(fragment((await complete(abandoned)).returnedURL).get("auth_error"), "invalid_state");
  const attempt = begin();
  const { code } = await complete(attempt);
  advance(2 * 60_000);
  assert.throws(() => auth.exchange({ code, verifier: attempt.verifier }), { status: 400 });

  const logoutSession = await signIn({});
  auth.logout(`Bearer ${logoutSession.token}`);
  assert.throws(() => auth.authenticate(`Bearer ${logoutSession.token}`), { status: 401 });
  const expiringSession = await signIn({});
  advance(60 * 60_000);
  assert.throws(() => auth.authenticate(`Bearer ${expiringSession.token}`), { reason: "sessionExpired" });
  assert.ok(auth.authenticate(`Bearer ${(await signIn({})).token}`));
});

test("handles denied consent, invalid state and malformed challenges without exchanging a Google code", async () => {
  const { auth, begin, calls } = fixture();
  assert.throws(() => auth.start("unknown"), { status: 400 });
  const invalidStateReturn = await auth.callback(new URLSearchParams({ state: "unknown", code: "untrusted" }));
  assert.equal(fragment(invalidStateReturn).get("auth_error"), "invalid_state");

  const { params } = begin();
  params.set("error", "access_denied");
  params.set("error_description", "provider data that should not be forwarded");
  assert.equal(await auth.callback(params), `${frontendURL}#auth_error=denied`);
  assert.equal(calls.length, 0);
});

test("redirects an upstream failure to the configured site with a safe error", async () => {
  const { begin, complete, setUpstreamFailure } = fixture();
  setUpstreamFailure("rejected");
  assert.equal((await complete(begin())).returnedURL, `${frontendURL}#auth_error=google_error`);
  setUpstreamFailure("network");
  assert.equal((await complete(begin())).returnedURL, `${frontendURL}#auth_error=google_unavailable`);
});

test("rejects forged or invalid Google identity tokens", async t => {
  const cases = [
    ["signature", ({ corruptSignature }) => corruptSignature()],
    ["algorithm", ({ setHeader }) => setHeader({ alg: "none" })],
    ["unknown Google signing key", ({ setHeader }) => setHeader({ kid: "another-key" })],
    ["issuer", ({ setClaims }) => setClaims({ iss: "https://accounts.example.test" })],
    ["audience", ({ setClaims }) => setClaims({ aud: "other-google-client" })],
    ["authorized party", ({ setClaims }) => setClaims({ azp: "other-google-client" })],
    ["expiry", ({ setClaims }) => setClaims({ exp: 0 })],
    ["nonce", ({ setClaims }) => setClaims({ nonce: "previous-attempt" })],
    ["subject", ({ setClaims }) => setClaims({ sub: "" })],
    ["unverified email", ({ setClaims }) => setClaims({ email_verified: false })]
  ];
  for (const [label, invalid] of cases) {
    await t.test(label, async () => {
      const fake = fixture();
      invalid(fake);
      const { returnedURL } = await fake.complete(fake.begin());
      assert.equal(fragment(returnedURL).get("auth_error"), "unverified_identity");
    });
  }
});
