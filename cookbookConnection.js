const CookbookConnection = (() => {
  const HANDOFF_KEY = "lecoookboook.google-handoff.v1";
  const SESSION_KEY = "lecoookboook.cookbook-session.v1";
  const SCRIPT_SESSION_KEY = "lecoookboook.apps-script-session.v1";
  const TOKEN = /^[A-Za-z0-9_-]{43}$/;
  const errors = {
    denied:"Google sign-in was cancelled or declined. Sign in again when ready.",
    invalid_state:"This sign-in attempt expired. Start again in the same browser tab.",
    unverified_identity:"Google could not verify this account for the cookbook. Try another Google account.",
    google_error:"Google did not complete sign-in. Try again or contact the cookbook administrator if this continues.",
    google_unavailable:"The cookbook could not reach Google to finish sign-in. Try again in a moment.",
    unavailable:"The cookbook could not complete Google sign-in. Try again or contact the cookbook administrator."
  };

  function readOnlyCatalog() { return window.LECOOOKBOOOK_CONFIG?.appsScriptCatalogMode === "read-only"; }
  function appsScriptMode() { return readOnlyCatalog() || Boolean(window.LECOOOKBOOOK_CONFIG?.appsScriptUrl); }

  function scriptURL() {
    const url = window.LECOOOKBOOOK_CONFIG.appsScriptUrl;
    if (!/^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/.test(url)) {
      throw new Error("The cookbook Apps Script deployment URL is invalid.");
    }
    return url;
  }

  function backend() {
    const url = new URL(window.LECOOOKBOOOK_CONFIG.googleAuthBackendUrl);
    const local = url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
    if ((!local && url.protocol !== "https:") || url.username || url.password || url.pathname !== "/" || url.search || url.hash) {
      throw new Error("The cookbook sign-in server URL is invalid.");
    }
    return url.origin;
  }

  function base64url(bytes) {
    return btoa(String.fromCharCode(...bytes)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  function route(hash) {
    return typeof hash === "string" && hash.startsWith("#/") ? hash : "#/";
  }

  async function start() {
    if (readOnlyCatalog()) throw readOnlyError();
    const target = appsScriptMode() ? scriptURL() : backend();
    if (!window.isSecureContext || !crypto.subtle) throw new Error("Open the hosted HTTPS cookbook to sign in with Google.");
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    try { sessionStorage.setItem(HANDOFF_KEY, JSON.stringify({verifier, route:route(location.hash), target})); }
    catch { throw new Error("Safari could not keep this sign-in attempt. Allow site storage and try again in this tab."); }
    const challenge = base64url(new Uint8Array(digest));
    if (!appsScriptMode()) {
      location.assign(`${target}/auth/start?${new URLSearchParams({challenge})}`);
      return;
    }
    const {url} = await scriptRequest("start", {challenge});
    const google = new URL(url);
    const params = google.searchParams;
    if (google.origin !== "https://accounts.google.com" || google.pathname !== "/o/oauth2/v2/auth" ||
        google.username || google.password || params.get("redirect_uri") !== target ||
        params.get("response_type") !== "code" || params.get("scope")?.split(/\s+/).sort().join(" ") !== "email openid profile") {
      throw new Error("The cookbook returned an invalid Google sign-in link.");
    }
    location.assign(google.href);
  }

  function takeHandoff() {
    const fragment = new URLSearchParams(location.hash.slice(1));
    if (!fragment.has("auth") && !fragment.has("auth_error")) return null;
    if (readOnlyCatalog()) {
      history.replaceState(history.state, "", "#/");
      return null;
    }
    let pending;
    try {
      pending = JSON.parse(sessionStorage.getItem(HANDOFF_KEY));
      sessionStorage.removeItem(HANDOFF_KEY);
    } catch { /* Remove the one-time callback from the address bar even without storage. */ }
    history.replaceState(history.state, "", route(pending?.route));
    if (fragment.has("auth_error")) return {error:errors[fragment.get("auth_error")] || errors.unavailable};
    const code = fragment.get("auth");
    if (!TOKEN.test(pending?.verifier || "") || !TOKEN.test(code || "") ||
        (appsScriptMode() && pending.target !== scriptURL())) return {error:errors.invalid_state};
    return {code, verifier:pending.verifier};
  }

  function load() {
    if (readOnlyCatalog()) return null;
    try {
      const script = appsScriptMode();
      const saved = JSON.parse(script ? localStorage.getItem(SCRIPT_SESSION_KEY) : sessionStorage.getItem(SESSION_KEY));
      if (saved?.origin !== (script ? scriptURL() : backend()) || !validSession(saved)) return null;
      if (script && saved.expiresAt <= Date.now()) {
        localStorage.removeItem(SCRIPT_SESSION_KEY);
        return null;
      }
      return saved;
    } catch { return null; }
  }

  function clear(token) {
    if (token && load()?.token !== token) return;
    try {
      if (appsScriptMode()) localStorage.removeItem(SCRIPT_SESSION_KEY);
      else sessionStorage.removeItem(SESSION_KEY);
    } catch {}
  }

  function endpoint(path) {
    return `${backend()}${path}`;
  }

  function catalogURL() { return new URL("public-cookbook/catalog.json", location.href); }

  function catalogPhoto(path) {
    return typeof path === "string" && /^photos\/(?:v1-)?[A-Za-z0-9_-]{16,96}\.(?:png|webp|jpg|gif|avif)$/.test(path)
      ? new URL(path, catalogURL()).href : "";
  }

  async function loadPublicCatalog() {
    const response = await fetch(catalogURL().href, {
      credentials:"omit", cache:"no-cache", redirect:"error", signal:AbortSignal.timeout(20000)
    });
    if (!response.ok) throw new Error("Could not load the published cookbook.");
    const {recipes,settings,photos} = await response.json();
    if (!Array.isArray(recipes) || !settings) throw new Error("The published cookbook has an invalid format.");
    return {recipes,settings,photos};
  }

  function responseError(status, detail) {
    const error = new Error(detail.message || `The cookbook server returned ${status}. Try again.`);
    return Object.assign(error, {status, reason:detail.reason, savedRecipe:detail.savedRecipe, recipeSaved:Boolean(detail.savedRecipe)});
  }

  function readOnlyError() {
    return responseError(403, {reason:"readOnlyCatalog", message:"Recipe contributions are currently unavailable."});
  }

  async function scriptRequest(action, fields, {binary=false}={}) {
    const signal = AbortSignal.timeout(90000);
    try {
      // A simple POST can follow the ContentService redirect without cookies or a preflight.
      const response = await fetch(scriptURL(), {
        method:"POST", headers:{"Content-Type":"text/plain;charset=UTF-8"},
        body:JSON.stringify({action,...fields}), credentials:"omit", redirect:"follow", cache:"no-store", signal
      });
      if (!response.ok) throw responseError(response.status, {});
      const result = await response.json().catch(() => { throw new Error("Apps Script did not return cookbook data. Check the deployment and try again."); });
      if (result?.ok !== true) throw responseError(result?.status || 500, result || {});
      if (!binary) return result.data;
      const {mimeType,base64} = result.data || {};
      if (!/^image\/(?:png|jpeg|webp|gif|avif)$/.test(mimeType || "") || typeof base64 !== "string") {
        throw new Error("Apps Script did not return a supported image.");
      }
      return new Blob([Uint8Array.from(atob(base64), character => character.charCodeAt(0))], {type:mimeType});
    } catch (error) {
      if (signal.aborted) throw Object.assign(new Error("Apps Script took too long to respond. Check whether your change was saved before retrying."), {reason:"driveRequestTimeout"});
      if (error instanceof TypeError) throw new Error("Could not reach Apps Script. Check your connection and try again.");
      throw error;
    }
  }

  function routeScriptRequest(path, {token, method, body, binary}) {
    const send = (action, fields) => scriptRequest(action, {token,...fields}, {binary});
    if (path === "/auth/exchange") return scriptRequest("exchange", body);
    if (path === "/auth/logout") return send("logout");
    if (path === "/api/cookbook") return token ? send("list") : loadPublicCatalog();
    if (!token) throw responseError(401, {reason:"sessionRequired", message:"Sign in to change the cookbook."});
    if (path === "/api/settings") return method === "PUT" ? send("settings", body) : send("getSettings");
    if (path === "/api/recipes" && method === "POST") return send("create", {recipe:body});
    const {pathname,searchParams} = new URL(path,"https://cookbook.invalid");
    const name = searchParams.get("name");
    if (pathname === "/api/background") return send("background", {name});
    const recipe = /^\/api\/recipes\/([^/]+)(?:\/(image|rating|publish))?$/.exec(pathname);
    if (!recipe) throw new Error("Unknown Apps Script cookbook action.");
    const id = decodeURIComponent(recipe[1]);
    if (recipe[2] === "image") return send("image", {id,name});
    if (recipe[2] === "rating") return send("rate", {id,rating:body.rating});
    if (recipe[2] === "publish") return send("publish", {id,revision:body.revision});
    return method === "DELETE" ? send("remove", {id}) : send("update", {id,recipe:body});
  }

  async function request(path, {token, method="GET", body, binary=false}={}) {
    if (readOnlyCatalog()) {
      if (path === "/api/cookbook" && method === "GET") return loadPublicCatalog();
      throw readOnlyError();
    }
    if (appsScriptMode()) return routeScriptRequest(path, {token,method,body,binary});
    const url = endpoint(path);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 90000);
    try {
      const response = await fetch(url, {
        method, credentials:"omit", cache:"no-store", redirect:"error", signal:controller.signal,
        headers:{...(token?{Authorization:`Bearer ${token}`} : {}), ...(body?{"Content-Type":"application/json"} : {})},
        ...(body?{body:JSON.stringify(body)} : {})
      });
      if (!response.ok) {
        const detail = await response.json().catch(() => ({}));
        throw responseError(response.status, detail);
      }
      if (response.status === 204) return;
      return await (binary ? response.blob() : response.json());
    } catch (error) {
      if (controller.signal.aborted) throw Object.assign(new Error("The cookbook server took too long to respond. Check whether your change was saved before retrying."), {reason:"driveRequestTimeout"});
      if (error instanceof TypeError) throw new Error("Could not reach the cookbook server. Check your connection and try again.");
      throw error;
    } finally { clearTimeout(timeout); }
  }

  function validSession(session) {
    return TOKEN.test(session?.token || "") && Number.isFinite(session.expiresAt) &&
      ["reader", "writer", "admin"].includes(session.actor?.role) && typeof session.actor.email === "string";
  }

  function rememberSession(session) {
    if (!validSession(session) || session.expiresAt <= Date.now()) {
      throw new Error("The cookbook server did not establish a sign-in session. Try again.");
    }
    const script = appsScriptMode();
    const saved = {...session, origin:script ? scriptURL() : backend()};
    try {
      if (script) localStorage.setItem(SCRIPT_SESSION_KEY, JSON.stringify(saved));
      else sessionStorage.setItem(SESSION_KEY, JSON.stringify(saved));
    }
    catch { /* The active tab can still use the in-memory session. */ }
    return saved;
  }

  async function exchange(handoff) {
    return rememberSession(await request("/auth/exchange", {method:"POST", body:handoff}));
  }

  async function contributorRequest(action, session, fields={}) {
    if (readOnlyCatalog() || !appsScriptMode()) throw readOnlyError();
    if (!validSession(session) || session.expiresAt <= Date.now()) {
      throw responseError(401, {reason:"sessionExpired", message:"Sign in to the cookbook again to continue."});
    }
    return scriptRequest(action, {...fields, token:session.token});
  }

  async function contributorIdentity(action, session, fields) {
    const {actor} = await contributorRequest(action, session, fields);
    const updated = {...session, actor};
    if (!validSession(updated) || typeof actor.sub !== "string" || (session.actor.sub && actor.sub !== session.actor.sub)) {
      throw new Error("The cookbook did not return this Google account. Sign in again to continue.");
    }
    return load()?.token === session.token ? rememberSession(updated) : updated;
  }

  async function logout(token) {
    clear(token);
    if (token) await request("/auth/logout", {token, method:"POST"});
  }

  return {start, takeHandoff, load, clear, exchange, endpoint, request, logout, catalogPhoto, loadPublicCatalog,
    contributorRequest, contributorIdentity};
})();
