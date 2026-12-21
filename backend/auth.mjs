import { createHash, createPublicKey, randomBytes, timingSafeEqual, verify } from "node:crypto";

const oauthURL = "https://accounts.google.com/o/oauth2/v2/auth";
const tokenURL = "https://oauth2.googleapis.com/token";
const certsURL = "https://www.googleapis.com/oauth2/v3/certs";
const stateLifetime = 15 * 60_000;
const handoffLifetime = 2 * 60_000;
const sessionLifetime = 60 * 60_000;
const secretPattern = /^[A-Za-z0-9_-]{43}$/;
const verifierPattern = /^[A-Za-z0-9._~-]{43,128}$/;
const issuers = new Set(["https://accounts.google.com", "accounts.google.com"]);

function authError(status, reason, message) {
  return Object.assign(new Error(message), { status, reason });
}

function unverifiedIdentity() {
  return authError(401, "identityUnverified", "Google did not provide a verified identity. Choose a verified Google account and try again.");
}

function secret() {
  return randomBytes(32).toString("base64url");
}

function challengeFor(verifier) {
  return createHash("sha256").update(verifier).digest("base64url");
}

function expiringRecords(now, capacity) {
  const records = new Map();
  return {
    set(key, value, expiresAt) {
      for (const [id, record] of records) {
        if (record.expiresAt <= now()) records.delete(id);
      }
      if (records.size >= capacity) {
        throw authError(503, "signInBusy", "Sign-in is busy. Wait a moment and try again.");
      }
      records.set(key, { value, expiresAt });
    },
    get(key) {
      const record = records.get(key);
      if (!record) return undefined;
      if (record.expiresAt > now()) return record.value;
      records.delete(key);
      return undefined;
    },
    delete(key) { records.delete(key); }
  };
}

function configuredURL(value, label) {
  const url = new URL(value);
  const loopback = url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
  if ((url.protocol !== "https:" && !loopback) || url.username || url.password || url.search || url.hash) {
    throw new TypeError(`${label} must be a fixed HTTPS URL (HTTP is allowed for localhost).`);
  }
  return url;
}

function remoteGoogleKeys(fetchImpl, now) {
  let expiresAt = 0;
  let keys = new Map();
  let pending;

  async function refresh() {
    const response = await fetchImpl(certsURL, { signal: AbortSignal.timeout(10_000), redirect: "error" });
    if (!response.ok) throw new Error("Could not load Google signing keys.");
    const data = await response.json();
    const next = new Map();
    for (const jwk of data.keys) {
      if (jwk.kty === "RSA" && jwk.alg === "RS256" && jwk.use === "sig" && typeof jwk.kid === "string") {
        next.set(jwk.kid, createPublicKey({ key: jwk, format: "jwk" }));
      }
    }
    if (!next.size) throw new Error("Google did not return any signing keys.");
    const maxAge = response.headers.get("cache-control")?.match(/\bmax-age=(\d+)\b/i);
    const advertisedAge = maxAge ? Number(maxAge[1]) : 300;
    keys = next;
    expiresAt = now() + Math.min(advertisedAge, 3600) * 1000;
  }

  return async function keyFor(id) {
    if (expiresAt > now() && keys.has(id)) return keys.get(id);
    pending ??= refresh().finally(() => { pending = undefined; });
    try { await pending; }
    catch { throw authError(502, "googleUnavailable", "Google sign-in is temporarily unavailable. Try again in a moment."); }
    return keys.get(id);
  };
}

async function verifyIdentity(token, attempt, clientId, keyFor, now) {
  if (typeof token !== "string" || token.length > 16_384 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) {
    throw unverifiedIdentity();
  }
  const [headerPart, claimsPart, signature] = token.split(".");
  let header, claims;
  try {
    header = JSON.parse(Buffer.from(headerPart, "base64url").toString("utf8"));
    claims = JSON.parse(Buffer.from(claimsPart, "base64url").toString("utf8"));
  } catch { throw unverifiedIdentity(); }
  const nowSeconds = Math.floor(now() / 1000);
  if (header?.alg !== "RS256" || typeof header.kid !== "string" || header.crit !== undefined ||
    !issuers.has(claims?.iss) || claims.aud !== clientId || (claims.azp !== undefined && claims.azp !== clientId) ||
    !Number.isInteger(claims.exp) || claims.exp <= nowSeconds || !Number.isInteger(claims.iat) ||
    claims.iat > nowSeconds + 30 || claims.exp <= claims.iat || claims.nonce !== attempt.nonce ||
    typeof claims.sub !== "string" || !/^[\x21-\x7e]{1,255}$/.test(claims.sub) ||
    claims.email_verified !== true || typeof claims.email !== "string" || !/^[^@\s]+@[^@\s]+$/.test(claims.email)) {
    throw unverifiedIdentity();
  }
  const key = await keyFor(header.kid);
  if (!key || !verify("RSA-SHA256", Buffer.from(`${headerPart}.${claimsPart}`, "ascii"), key, Buffer.from(signature, "base64url"))) {
    throw unverifiedIdentity();
  }
  return claims;
}

function authorizationToken(header) {
  return typeof header === "string" ? /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(header)?.[1] : undefined;
}

export function createAuth({googleClientId, googleClientSecret, backendOrigin, frontendURL,
  adminEmails = [], writerEmails = [], adminSubjects = [], writerSubjects = [], fetchImpl = fetch, now = Date.now}) {
  if (!googleClientId || !googleClientSecret) throw new TypeError("Google identity client ID and secret are required.");
  const backend = configuredURL(backendOrigin, "Backend origin");
  if (backend.pathname !== "/") throw new TypeError("Backend origin must not contain a path.");
  const frontend = configuredURL(frontendURL, "Frontend URL");
  const redirectURI = new URL("/auth/callback", backend).href;
  const adminEmailSet = new Set(adminEmails.map(email => email.trim().toLowerCase()));
  const writerEmailSet = new Set(writerEmails.map(email => email.trim().toLowerCase()));
  const adminSubjectSet = new Set(adminSubjects);
  const writerSubjectSet = new Set(writerSubjects);
  const states = expiringRecords(now, 1024);
  const handoffs = expiringRecords(now, 1024);
  const sessions = expiringRecords(now, 4096);
  const keyFor = remoteGoogleKeys(fetchImpl, now);

  function redirectToFrontend(key, value) {
    const url = new URL(frontend);
    url.hash = new URLSearchParams({ [key]: value }).toString();
    return url.href;
  }

  function start(challenge) {
    if (typeof challenge !== "string" || !secretPattern.test(challenge)) {
      throw authError(400, "invalidSignIn", "Start Google sign-in from the cookbook and try again.");
    }
    const state = secret(), nonce = secret(), pkceVerifier = secret();
    states.set(state, { challenge, nonce, pkceVerifier }, now() + stateLifetime);
    const url = new URL(oauthURL);
    url.search = new URLSearchParams({
      client_id: googleClientId,
      redirect_uri: redirectURI,
      response_type: "code",
      scope: "openid email profile",
      access_type: "online",
      include_granted_scopes: "false",
      prompt: "select_account",
      state,
      nonce,
      code_challenge_method: "S256",
      code_challenge: challengeFor(pkceVerifier)
    }).toString();
    return url.href;
  }

  async function callback(params) {
    const state = params.get("state");
    const attempt = states.get(state);
    if (!attempt) return redirectToFrontend("auth_error", "invalid_state");
    states.delete(state);
    if (params.get("error") === "access_denied") return redirectToFrontend("auth_error", "denied");
    const code = params.get("code");
    if (params.has("error") || !code || code.length > 2048) return redirectToFrontend("auth_error", "google_error");

    try {
      const response = await fetchImpl(tokenURL, {
        method: "POST",
        body: new URLSearchParams({
          grant_type: "authorization_code", client_id: googleClientId, client_secret: googleClientSecret,
          redirect_uri: redirectURI, code, code_verifier: attempt.pkceVerifier
        }),
        signal: AbortSignal.timeout(10_000),
        redirect: "error"
      });
      if (!response.ok) return redirectToFrontend("auth_error", "google_error");
      const { id_token: idToken } = await response.json();
      const identity = await verifyIdentity(idToken, attempt, googleClientId, keyFor, now);
      const email = identity.email.toLowerCase();
      // Google is authoritative for Gmail and Google Workspace addresses. An external
      // mailbox can be reassigned without re-verifying the associated Google Account.
      const authoritative = email.endsWith("@gmail.com") || (typeof identity.hd === "string" && Boolean(identity.hd));
      const admin = adminSubjectSet.has(identity.sub) || (authoritative && adminEmailSet.has(email));
      const writer = writerSubjectSet.has(identity.sub) || (authoritative && writerEmailSet.has(email));
      const actor = Object.freeze({ sub: identity.sub, email, role: admin ? "admin" : writer ? "writer" : "reader" });
      const handoff = secret();
      handoffs.set(handoff, { actor, challenge: attempt.challenge }, now() + handoffLifetime);
      return redirectToFrontend("auth", handoff);
    } catch (error) {
      return redirectToFrontend("auth_error", error?.reason === "identityUnverified" ? "unverified_identity" : "google_unavailable");
    }
  }

  function exchange(payload) {
    const { code, verifier } = payload ?? {};
    const handoff = typeof code === "string" && secretPattern.test(code) ? handoffs.get(code) : undefined;
    if (!handoff || typeof verifier !== "string" || !verifierPattern.test(verifier) ||
      !timingSafeEqual(Buffer.from(handoff.challenge), Buffer.from(challengeFor(verifier)))) {
      throw authError(400, "invalidSignIn", "Google sign-in expired or could not be verified. Start sign-in again from the cookbook.");
    }
    const token = secret();
    const expiresAt = now() + sessionLifetime;
    sessions.set(token, handoff.actor, expiresAt);
    handoffs.delete(code);
    return { token, expiresAt, actor: handoff.actor };
  }

  function authenticate(header) {
    const actor = sessions.get(authorizationToken(header));
    if (!actor) throw authError(401, "sessionExpired", "Sign in to the cookbook with Google to continue.");
    return actor;
  }

  function logout(header) {
    sessions.delete(authorizationToken(header));
  }

  return { start, callback, exchange, authenticate, logout };
}
