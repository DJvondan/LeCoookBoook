import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

const callbackURL = new URL("http://localhost:8765/oauth/callback");
const driveScope = "https://www.googleapis.com/auth/drive";
const statePattern = /^[A-Za-z0-9_-]{43}$/;

export function createStorageAuthorization({clientId, clientSecret, fetchImpl = fetch}) {
  if (!clientId || !clientSecret) throw new Error("Set DRIVE_CLIENT_ID and DRIVE_CLIENT_SECRET in your trusted local shell.");
  const state = randomBytes(32).toString("base64url");
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: callbackURL.href,
    response_type: "code",
    scope: driveScope,
    include_granted_scopes: "false",
    access_type: "offline",
    prompt: "consent select_account",
    state,
    code_challenge_method: "S256",
    code_challenge: challenge
  }).toString();
  let used = false;

  function matchesState(params) {
    const [value, extra] = params.getAll("state");
    return !used && extra === undefined && typeof value === "string" && statePattern.test(value) &&
      timingSafeEqual(Buffer.from(value), Buffer.from(state));
  }

  async function exchange(params) {
    if (!matchesState(params)) throw new Error("This callback does not match the current authorization attempt.");
    used = true;
    if (params.get("error") === "access_denied") throw new Error("Drive access was declined. Run the command again when ready.");
    const [code, extra] = params.getAll("code");
    if (params.has("error") || extra !== undefined || !code || code.length > 2048) {
      throw new Error("Google did not return an authorization code. Check the storage project settings and try again.");
    }
    let token;
    try {
      const response = await fetchImpl("https://oauth2.googleapis.com/token", {
        method: "POST",
        body: new URLSearchParams({ grant_type: "authorization_code", client_id: clientId, client_secret: clientSecret,
          redirect_uri: callbackURL.href, code, code_verifier: verifier }),
        redirect: "error",
        signal: AbortSignal.timeout(15_000)
      });
      if (response.ok) token = await response.json();
    } catch { /* Do not forward Google response details or request credentials to the output. */ }
    if (!token) throw new Error("Google could not exchange the authorization code. Check the storage client ID, secret and callback URI, then restart authorization.");
    if (typeof token.scope !== "string" || token.scope.trim() !== driveScope) {
      throw new Error("Google did not grant exactly the cookbook's requested Drive scope. Check the storage OAuth project and consent selection.");
    }
    if (typeof token.refresh_token !== "string" || !/^[\x21-\x7e]+$/.test(token.refresh_token)) {
      throw new Error("Google did not issue a refresh token. Verify that the storage account granted offline access and try again.");
    }
    return { refreshToken: token.refresh_token, expiresIn: token.refresh_token_expires_in };
  }

  return { authorizationURL: url.href, matchesState, exchange };
}

async function authorizeStorage(env = process.env) {
  const {authorizationURL, matchesState, exchange} = createStorageAuthorization({
    clientId:env.DRIVE_CLIENT_ID?.trim(), clientSecret:env.DRIVE_CLIENT_SECRET?.trim()
  });
  const credentials = await new Promise((resolve, reject) => {
    let deadline;
    const server = createServer({ headersTimeout:5_000, requestTimeout:10_000 }, async (request, response) => {
      function reply(status, message) {
        response.writeHead(status, {
          "Content-Type":"text/plain; charset=utf-8", "Cache-Control":"no-store", "Referrer-Policy":"no-referrer",
          "Content-Security-Policy":"default-src 'none'; frame-ancestors 'none'", "X-Content-Type-Options":"nosniff",
          Connection:"close"
        }).end(message);
      }
      let url;
      try { url = new URL(request.url, callbackURL); }
      catch { return reply(400, "Invalid callback request."); }
      if (request.method !== "GET" || request.headers.host !== callbackURL.host ||
        url.origin !== callbackURL.origin || url.pathname !== callbackURL.pathname) {
        return reply(404, "Open the authorization link printed by the cookbook storage command.");
      }
      if (!matchesState(url.searchParams)) return reply(400, "This callback does not match the current authorization attempt.");
      clearTimeout(deadline);
      try {
        const result = await exchange(url.searchParams);
        reply(200, "Drive authorization finished. Return to your local shell to store the refresh token. You can close this tab.");
        resolve(result);
      } catch (error) {
        reply(400, "Drive authorization did not complete. Return to your local shell for details.");
        reject(error);
      } finally {
        server.close();
      }
    });
    server.once("error", error => {
      clearTimeout(deadline);
      if (error.code === "EADDRINUSE") return reject(new Error("Local port 8765 is already in use. Close the other process using it and try again."));
      reject(new Error("Could not start the local callback listener on port 8765."));
    });
    server.listen(Number(callbackURL.port), "127.0.0.1", () => {
      console.error("Open this URL in a regular browser on this computer and choose the Google account that owns the cookbook folder:");
      console.error(authorizationURL);
      deadline = setTimeout(() => {
        server.close();
        reject(new Error("Drive authorization timed out. Run the command again to start over."));
      }, 15 * 60_000);
    });
  });
  if (Number.isFinite(credentials.expiresIn) && credentials.expiresIn > 0) {
    console.error(`Google issued time-limited offline access for ${credentials.expiresIn} seconds.`);
  }
  console.error("Store the next line as DRIVE_REFRESH_TOKEN in the backend's secret store. Keep it out of Git, GitHub Pages and shared logs.");
  process.stdout.write(`${credentials.refreshToken}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  authorizeStorage().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
