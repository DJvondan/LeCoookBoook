const CookbookConnection = (() => {
  const HANDOFF_KEY = "lecoookboook.google-handoff.v1";
  const SESSION_KEY = "lecoookboook.cookbook-session.v1";
  const TOKEN = /^[A-Za-z0-9_-]{43}$/;
  const errors = {
    denied:"Google sign-in was cancelled or declined. Sign in again when ready.",
    invalid_state:"This sign-in attempt expired. Start again in the same browser tab.",
    unverified_identity:"Google could not verify this account for the cookbook. Try another Google account.",
    google_error:"Google did not complete sign-in. Try again or contact the cookbook administrator if this continues.",
    google_unavailable:"The cookbook could not reach Google to finish sign-in. Try again in a moment.",
    unavailable:"The cookbook could not complete Google sign-in. Try again or contact the cookbook administrator."
  };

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
    const origin = backend();
    if (!window.isSecureContext || !crypto.subtle) throw new Error("Open the hosted HTTPS cookbook to sign in with Google.");
    const verifier = base64url(crypto.getRandomValues(new Uint8Array(32)));
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
    try { sessionStorage.setItem(HANDOFF_KEY, JSON.stringify({verifier, route:route(location.hash)})); }
    catch { throw new Error("Safari could not keep this sign-in attempt. Allow site storage and try again in this tab."); }
    location.assign(`${origin}/auth/start?${new URLSearchParams({challenge:base64url(new Uint8Array(digest))})}`);
  }

  function takeHandoff() {
    const fragment = new URLSearchParams(location.hash.slice(1));
    if (!fragment.has("auth") && !fragment.has("auth_error")) return null;
    let pending;
    try {
      pending = JSON.parse(sessionStorage.getItem(HANDOFF_KEY));
      sessionStorage.removeItem(HANDOFF_KEY);
    } catch { /* Remove the one-time callback from the address bar even without storage. */ }
    history.replaceState(history.state, "", route(pending?.route));
    if (fragment.has("auth_error")) return {error:errors[fragment.get("auth_error")] || errors.unavailable};
    const code = fragment.get("auth");
    if (!TOKEN.test(pending?.verifier || "") || !TOKEN.test(code || "")) return {error:errors.invalid_state};
    return {code, verifier:pending.verifier};
  }

  function load() {
    try {
      const saved = JSON.parse(sessionStorage.getItem(SESSION_KEY));
      return saved?.origin === backend() && TOKEN.test(saved.token) && Number.isFinite(saved.expiresAt) ? saved : null;
    } catch { return null; }
  }

  function clear(token) {
    if (token && load()?.token !== token) return;
    try { sessionStorage.removeItem(SESSION_KEY); } catch {}
  }

  async function request(path, {token, method="GET", body, binary=false}={}) {
    const origin = backend();
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 90000);
    try {
      const response = await fetch(`${origin}${path}`, {
        method, credentials:"omit", cache:"no-store", redirect:"error", signal:controller.signal,
        headers:{...(token?{Authorization:`Bearer ${token}`} : {}), ...(body?{"Content-Type":"application/json"} : {})},
        ...(body?{body:JSON.stringify(body)} : {})
      });
      if (!response.ok) {
        const detail = await response.json().catch(() => ({}));
        const error = new Error(detail.message || `The cookbook server returned ${response.status}. Try again.`);
        Object.assign(error, {status:response.status, reason:detail.reason, savedRecipe:detail.savedRecipe, recipeSaved:Boolean(detail.savedRecipe)});
        throw error;
      }
      if (response.status === 204) return;
      return await (binary ? response.blob() : response.json());
    } catch (error) {
      if (controller.signal.aborted) throw Object.assign(new Error("The cookbook server took too long to respond. Check whether your change was saved before retrying."), {reason:"driveRequestTimeout"});
      if (error instanceof TypeError) throw new Error("Could not reach the cookbook server. Check your connection and try again.");
      throw error;
    } finally { clearTimeout(timeout); }
  }

  async function exchange(handoff) {
    const session = await request("/auth/exchange", {method:"POST", body:handoff});
    if (!TOKEN.test(session?.token || "") || !Number.isFinite(session?.expiresAt) || session.expiresAt <= Date.now() ||
        !["reader", "writer", "admin"].includes(session.actor?.role) || typeof session.actor.email !== "string") {
      throw new Error("The cookbook server did not establish a sign-in session. Try again.");
    }
    const saved = {...session, origin:backend()};
    try { sessionStorage.setItem(SESSION_KEY, JSON.stringify(saved)); }
    catch { /* The active tab can still use the in-memory session. */ }
    return saved;
  }

  async function logout(token) {
    clear(token);
    if (token) await request("/auth/logout", {token, method:"POST"});
  }

  return {start, takeHandoff, load, clear, exchange, request, logout};
})();
