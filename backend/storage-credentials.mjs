const TOKEN_URL = "https://oauth2.googleapis.com/token";

export function createStorageCredentials({clientId, clientSecret, refreshToken, fetchImpl=fetch, now=Date.now}) {
  let cached, pending;

  async function refresh() {
    const response = await fetchImpl(TOKEN_URL, {
      method:"POST",
      body:new URLSearchParams({client_id:clientId, client_secret:clientSecret, refresh_token:refreshToken, grant_type:"refresh_token"}),
      signal:AbortSignal.timeout(15000),
      redirect:"error"
    });
    if (!response.ok) throw new Error("The cookbook storage credentials need attention.");
    const result = await response.json();
    if (typeof result.access_token !== "string" || !result.access_token || !Number.isFinite(result.expires_in) || result.expires_in <= 0) {
      throw new Error("Google did not return usable cookbook storage credentials.");
    }
    cached = {token:result.access_token, expiresAt:now() + result.expires_in * 1000};
    return cached.token;
  }

  return async function storageToken({forceRefresh=false, rejectedToken}={}) {
    if (pending) return pending;
    if (cached && cached.expiresAt > now() + 60000 && (!forceRefresh || (rejectedToken && rejectedToken !== cached.token))) {
      return cached.token;
    }
    cached = null;
    pending = refresh().finally(() => { pending = null; });
    return pending;
  };
}
