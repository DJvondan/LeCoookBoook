const cookbookAuthAuthorizationURL = "https://accounts.google.com/o/oauth2/v2/auth";
const cookbookAuthTokenURL = "https://oauth2.googleapis.com/token";
const cookbookAuthOpaqueValue = /^[A-Za-z0-9_-]{43}$/;
const cookbookAuthVerifier = /^[A-Za-z0-9._~-]{43,128}$/;
const cookbookAuthStateSeconds = 15 * 60;
const cookbookAuthHandoffSeconds = 2 * 60;
const cookbookAuthSessionMilliseconds = 7 * 24 * 60 * 60 * 1000;
const cookbookSessionPrefix = "cookbook-session:v1:";
const cookbookSessionCapacity = 256;
const cookbookSessionsPerAccount = 8;

function cookbookAuthError_(status, reason, message) {
  return Object.assign(new Error(message), {status, reason});
}

function cookbookAuthEncode_(values) {
  return Object.entries(values).map(([name,value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`).join("&");
}

function cookbookAuthBase64_(bytes) {
  return Utilities.base64EncodeWebSafe(bytes).replace(/=+$/, "");
}

function cookbookAuthChallenge_(verifier) {
  return cookbookAuthBase64_(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, verifier, Utilities.Charset.UTF_8));
}

function cookbookAuthSecret_(purpose, key) {
  if (!cookbookAuthOpaqueValue.test(key || "")) throw cookbookAuthError_(503, "configuration", "The cookbook sign-in key is missing or invalid.");
  // The key provides the secret entropy. UUIDs provide distinct inputs across Apps Script executions.
  const input = `${purpose}:${Utilities.getUuid()}:${Utilities.getUuid()}`;
  return cookbookAuthBase64_(Utilities.computeHmacSha256Signature(input, key, Utilities.Charset.UTF_8));
}

function cookbookAuthStore_(type, value, record, seconds) {
  CacheService.getScriptCache().put(`cookbook-auth:v1:${type}:${value}`, JSON.stringify(record), seconds);
}

function cookbookAuthGet_(type, value) {
  const entry = CacheService.getScriptCache().get(`cookbook-auth:v1:${type}:${value}`);
  if (!entry) return null;
  const record = JSON.parse(entry);
  return record.expiresAt > Date.now() ? record : null;
}

function cookbookAuthDelete_(type, value) {
  CacheService.getScriptCache().remove(`cookbook-auth:v1:${type}:${value}`);
}

function cookbookAuthWithLock_(action) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) throw cookbookAuthError_(503, "signInBusy", "Sign-in is busy. Wait a moment and try again.");
  try { return action(); }
  finally { lock.releaseLock(); }
}

function cookbookAuthStart_(challenge, config) {
  if (typeof challenge !== "string" || !cookbookAuthOpaqueValue.test(challenge)) {
    throw cookbookAuthError_(400, "invalidSignIn", "Start Google sign-in from the cookbook and try again.");
  }
  const state = cookbookAuthSecret_("state", config.authKey);
  const nonce = cookbookAuthSecret_("nonce", config.authKey);
  const pkceVerifier = cookbookAuthSecret_("pkce", config.authKey);
  const startedAt = Date.now();
  cookbookAuthStore_("state", state, {challenge, nonce, pkceVerifier, startedAt, expiresAt:startedAt + cookbookAuthStateSeconds * 1000}, cookbookAuthStateSeconds);
  return `${cookbookAuthAuthorizationURL}?${cookbookAuthEncode_({
    client_id:config.googleClientId, redirect_uri:config.redirectUri, response_type:"code",
    scope:"openid email profile", access_type:"online", include_granted_scopes:"false", prompt:"select_account",
    state, nonce, code_challenge_method:"S256", code_challenge:cookbookAuthChallenge_(pkceVerifier)
  })}`;
}

function cookbookAuthIdentity_(identityToken, config, attempt) {
  // Only accept an ID token in the response to our POST to Google's fixed HTTPS token endpoint.
  // That trusted exchange supplies token authenticity. Still bind the claims to this login and client.
  if (typeof identityToken !== "string" || identityToken.length > 16384 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(identityToken)) return null;
  let claims;
  try {
    const part = identityToken.split(".")[1];
    const padded = part + "=".repeat((4 - part.length % 4) % 4);
    claims = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(padded)).getDataAsString("UTF-8"));
  } catch { return null; }
  const seconds = Math.floor(Date.now() / 1000);
  if (!claims || !["https://accounts.google.com","accounts.google.com"].includes(claims.iss) || claims.aud !== config.googleClientId ||
      (claims.azp !== undefined && claims.azp !== config.googleClientId) || claims.nonce !== attempt.nonce ||
      !Number.isInteger(claims.exp) || claims.exp <= seconds || !Number.isInteger(claims.iat) ||
      claims.iat > seconds + 30 || claims.iat < Math.floor(attempt.startedAt / 1000) - 60 || claims.exp <= claims.iat ||
      typeof claims.sub !== "string" || !/^[\x21-\x7e]{1,255}$/.test(claims.sub) || claims.email_verified !== true) return null;
  const email = cookbookMembershipEmail_(claims.email);
  if (!email) return null;
  const authoritative = email.endsWith("@gmail.com") || (typeof claims.hd === "string" && Boolean(claims.hd));
  return {sub:claims.sub, email, authoritative};
}

function cookbookIsAdmin_(identity, config) {
  const {sub, email, authoritative} = identity;
  return config.adminSubjects.includes(sub) ||
    (authoritative && config.adminEmails.some(entry => cookbookMembershipEmail_(entry) === email));
}

function cookbookAuthActor_(identity, config) {
  const {sub, email} = identity;
  const role = cookbookIsAdmin_(identity, config) ? "admin" : cookbookMembershipForSubject_(sub) ? "writer" : "reader";
  return {sub, email, role};
}

function cookbookAuthCallback_(params, config) {
  const {state, code, error} = params || {};
  if (typeof state !== "string" || !cookbookAuthOpaqueValue.test(state)) return {error:"invalid_state"};
  let attempt;
  try {
    attempt = cookbookAuthWithLock_(() => {
      const current = cookbookAuthGet_("state", state);
      if (current) cookbookAuthDelete_("state", state);
      return current;
    });
  } catch { return {error:"google_unavailable"}; }
  if (!attempt) return {error:"invalid_state"};
  if (error === "access_denied") return {error:"denied"};
  if (error || typeof code !== "string" || !code || code.length > 2048) return {error:"google_error"};

  try {
    const response = UrlFetchApp.fetch(cookbookAuthTokenURL, {
      method:"post", contentType:"application/x-www-form-urlencoded", followRedirects:false,
      validateHttpsCertificates:true, muteHttpExceptions:true,
      payload:cookbookAuthEncode_({grant_type:"authorization_code", client_id:config.googleClientId,
        client_secret:config.googleClientSecret, redirect_uri:config.redirectUri, code, code_verifier:attempt.pkceVerifier})
    });
    if (response.getResponseCode() !== 200) return {error:"google_error"};
    const identity = cookbookAuthIdentity_(JSON.parse(response.getContentText()).id_token, config, attempt);
    if (!identity) return {error:"unverified_identity"};
    const handoff = cookbookAuthSecret_("handoff", config.authKey);
    cookbookAuthStore_("handoff", handoff, {identity, challenge:attempt.challenge, expiresAt:Date.now() + cookbookAuthHandoffSeconds * 1000}, cookbookAuthHandoffSeconds);
    return {code:handoff};
  } catch { return {error:"google_unavailable"}; }
}

function cookbookAuthEqual_(first, second) {
  if (typeof first !== "string" || first.length !== second.length) return false;
  let diff = 0;
  for (let index = 0; index < second.length; index++) diff |= first.charCodeAt(index) ^ second.charCodeAt(index);
  return diff === 0;
}

function cookbookSessionStorageKey_(token, config) {
  const input = `session:${config.googleClientId}:${token}`;
  const hash = Utilities.computeHmacSha256Signature(input, config.authKey, Utilities.Charset.UTF_8);
  return cookbookSessionPrefix + cookbookAuthBase64_(hash);
}

function cookbookSessionRecord_(value) {
  try {
    const record = JSON.parse(value);
    return record?.expiresAt > Date.now() && record.identity?.sub ? record : null;
  } catch { return null; }
}

function cookbookCreateSession_(identity, config) {
  // Called with the script lock held. Store only a keyed digest of the browser token.
  const properties = PropertiesService.getScriptProperties();
  const active = [];
  for (const [key, value] of Object.entries(properties.getProperties())) {
    if (!key.startsWith(cookbookSessionPrefix)) continue;
    const record = cookbookSessionRecord_(value);
    if (record) active.push({key, ...record});
    else properties.deleteProperty(key);
  }

  const accountSessions = active.filter(record => record.identity.sub === identity.sub)
    .sort((a, b) => a.expiresAt - b.expiresAt);
  if (accountSessions.length >= cookbookSessionsPerAccount) properties.deleteProperty(accountSessions[0].key);
  else if (active.length >= cookbookSessionCapacity) {
    throw cookbookAuthError_(503, "sessionCapacity", "The cookbook is at its sign-in capacity. Try again later.");
  }

  const token = cookbookAuthSecret_("session", config.authKey);
  const expiresAt = Date.now() + cookbookAuthSessionMilliseconds;
  properties.setProperty(cookbookSessionStorageKey_(token, config), JSON.stringify({identity, expiresAt}));
  return {token, expiresAt, actor:cookbookAuthActor_(identity, config)};
}

function cookbookAuthExchange_(code, verifier, config) {
  function invalid() {
    return cookbookAuthError_(400, "invalidSignIn", "Google sign-in expired or could not be verified. Start sign-in again from the cookbook.");
  }
  if (typeof code !== "string" || !cookbookAuthOpaqueValue.test(code) || typeof verifier !== "string" || !cookbookAuthVerifier.test(verifier)) throw invalid();
  return cookbookAuthWithLock_(() => {
    const handoff = cookbookAuthGet_("handoff", code);
    if (!handoff || !cookbookAuthEqual_(handoff.challenge, cookbookAuthChallenge_(verifier))) throw invalid();
    const session = cookbookCreateSession_(handoff.identity, config);
    cookbookAuthDelete_("handoff", code);
    return session;
  });
}

function cookbookAuthSessionIdentity_(token, config) {
  const key = typeof token === "string" && cookbookAuthOpaqueValue.test(token) && cookbookSessionStorageKey_(token, config);
  const record = key && cookbookSessionRecord_(PropertiesService.getScriptProperties().getProperty(key));
  if (!record) throw cookbookAuthError_(401, "sessionExpired", "Sign in to the cookbook again to continue.");
  return record.identity;
}

function cookbookAuthLogout_(token, config) {
  if (typeof token === "string" && cookbookAuthOpaqueValue.test(token)) {
    PropertiesService.getScriptProperties().deleteProperty(cookbookSessionStorageKey_(token, config));
  }
}
