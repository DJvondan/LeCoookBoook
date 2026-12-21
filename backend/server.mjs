import {createServer} from "node:http";
import {pathToFileURL} from "node:url";
import {createAuth} from "./auth.mjs";
import {createDriveStore} from "./drive-store.mjs";
import {createCatalog} from "./catalog.mjs";
import {createStorageCredentials} from "./storage-credentials.mjs";

const MAX_RECIPE_BYTES = 24 * 1024 * 1024;

function error(status, reason, message) {
  return Object.assign(new Error(message), {status, reason});
}

async function readJson(request, maxBytes=65536) {
  if (request.headers["content-type"]?.split(";")[0].trim() !== "application/json") {
    throw error(415, "jsonRequired", "Send a JSON request.");
  }
  if (Number(request.headers["content-length"]) > maxBytes) throw error(413, "bodyTooLarge", "This request is too large. Try smaller photos.");
  const chunks = [];
  let size = 0;
  // Keep the response stream open so the client receives a structured size error.
  for await (const chunk of request.iterator({destroyOnReturn:false})) {
    size += chunk.length;
    if (size > maxBytes) throw error(413, "bodyTooLarge", "This request is too large. Try smaller photos.");
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    if (value && typeof value === "object" && !Array.isArray(value)) return value;
  } catch { /* Return a consistent error for malformed JSON. */ }
  throw error(400, "invalidJson", "The request must contain a JSON object.");
}

export function createHandler({frontendOrigin, auth, catalog, publicCookbook = false}) {
  return async function handle(request, response) {
    const origin = request.headers.origin;
    const method = request.method;
    const send = (status, data) => {
      if (data === undefined) { response.writeHead(status).end(); return; }
      response.writeHead(status, {"Content-Type":"application/json; charset=utf-8"}).end(JSON.stringify(data));
    };
    const redirect = target => response.writeHead(303, {Location:target}).end();
    const image = ({bytes, mimeType}) => response.writeHead(200, {"Content-Type":mimeType, "Content-Length":bytes.length}).end(bytes);

    response.setHeader("Cache-Control", "no-store");
    response.setHeader("Referrer-Policy", "no-referrer");
    response.setHeader("X-Content-Type-Options", "nosniff");
    response.setHeader("Vary", "Origin");
    if (origin === frontendOrigin) response.setHeader("Access-Control-Allow-Origin", frontendOrigin);

    try {
      const {pathname, searchParams} = new URL(request.url, "http://backend.invalid");
      if (method === "GET" && pathname === "/health") return send(200, {ok:true});
      if (method === "GET" && pathname === "/auth/start") return redirect(auth.start(searchParams.get("challenge")));
      if (method === "GET" && pathname === "/auth/callback") return redirect(await auth.callback(searchParams));
      if (origin && origin !== frontendOrigin) throw error(403, "originDenied", "This website is not the configured cookbook.");
      if (method === "OPTIONS") {
        response.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
        response.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
        return send(204);
      }
      if (method === "POST" && pathname === "/auth/exchange") return send(200, auth.exchange(await readJson(request)));
      if (method === "POST" && pathname === "/auth/logout") {
        auth.logout(request.headers.authorization);
        return send(204);
      }
      if (!pathname.startsWith("/api/")) throw error(404, "notFound", "This cookbook endpoint does not exist.");
      const recipePath = /^\/api\/recipes\/([^/]+)(?:\/(rating|image))?$/.exec(pathname);
      const guestRead = publicCookbook && method === "GET" && request.headers.authorization === undefined
        && (pathname === "/api/cookbook" || pathname === "/api/settings" || recipePath?.[2] === "image");
      const actor = guestRead ? null : auth.authenticate(request.headers.authorization);
      if (actor?.role === "reader" && ["POST", "PUT", "PATCH", "DELETE"].includes(method)) {
        throw error(403, "readerOnly", "This account has read-only cookbook access.");
      }
      if (method === "GET" && pathname === "/api/cookbook") return send(200, await catalog.list(actor));
      if (method === "GET" && pathname === "/api/settings") return send(200, await catalog.getSettings(actor));
      if (method === "PUT" && pathname === "/api/settings") {
        const {draft, baseline} = await readJson(request);
        return send(200, await catalog.settings(actor, draft, baseline));
      }
      if (method === "POST" && pathname === "/api/recipes") return send(201, await catalog.create(actor, await readJson(request, MAX_RECIPE_BYTES)));
      if (method === "GET" && pathname === "/api/background") return image(await catalog.background(actor, searchParams.get("name")));
      if (!recipePath) throw error(404, "notFound", "This cookbook endpoint does not exist.");
      const id = decodeURIComponent(recipePath[1]);
      const action = recipePath[2];
      if (method === "GET" && action === "image") return image(await catalog.recipeImage(actor, id, searchParams.get("name")));
      if (method === "PATCH" && action === "rating") return send(200, await catalog.rate(actor, id, (await readJson(request)).rating));
      if (method === "PUT" && !action) return send(200, await catalog.update(actor, id, await readJson(request, MAX_RECIPE_BYTES)));
      if (method === "DELETE" && !action) { await catalog.remove(actor, id); return send(204); }
      throw error(405, "methodNotAllowed", "This action is unavailable for the selected endpoint.");
    } catch (failure) {
      if (failure instanceof URIError) return send(400, {reason:"invalidPath", message:"The recipe address is invalid."});
      if (Number.isInteger(failure?.status) && failure.status >= 400 && failure.status <= 599 && failure.reason) {
        if (failure.status === 413) response.setHeader("Connection", "close");
        return send(failure.status, {reason:failure.reason, message:failure.message, ...(failure.savedRecipe ? {savedRecipe:failure.savedRecipe} : {})});
      }
      return send(500, {reason:"internalError", message:"The cookbook server could not complete this action. Try again or contact the cookbook administrator."});
    }
  };
}

export function createCookbookServer(env=process.env) {
  const required = name => {
    const value = env[name]?.trim();
    if (!value) throw new Error(`Configure ${name} on the cookbook server.`);
    return value;
  };
  const configuredURL = name => {
    const url = new URL(required(name));
    const local = url.protocol === "http:" && ["localhost", "127.0.0.1"].includes(url.hostname);
    if ((url.protocol !== "https:" && !local) || url.username || url.password || url.search || url.hash) {
      throw new Error(`${name} must be an HTTPS URL (HTTP loopback is supported for local testing).`);
    }
    return url;
  };
  const list = name => (env[name] || "").split(",").map(item => item.trim()).filter(Boolean);
  const frontend = configuredURL("FRONTEND_URL");
  const backend = configuredURL("BACKEND_ORIGIN");
  if (backend.pathname !== "/") throw new Error("BACKEND_ORIGIN must be an origin with no path.");
  const googleClientId = required("GOOGLE_CLIENT_ID");
  const driveClientId = required("DRIVE_CLIENT_ID");
  if (googleClientId === driveClientId) throw new Error("Use separate OAuth clients for visitor sign-in and Drive storage.");
  const auth = createAuth({googleClientId, googleClientSecret:required("GOOGLE_CLIENT_SECRET"),
    frontendURL:frontend.href, backendOrigin:backend.origin, adminEmails:list("ADMIN_EMAILS"), writerEmails:list("WRITER_EMAILS"),
    adminSubjects:list("ADMIN_SUBJECTS"), writerSubjects:list("WRITER_SUBJECTS")});
  const storageToken = createStorageCredentials({clientId:driveClientId, clientSecret:required("DRIVE_CLIENT_SECRET"), refreshToken:required("DRIVE_REFRESH_TOKEN")});
  const store = createDriveStore({rootFolderId:required("DRIVE_FOLDER_ID"), auth:storageToken});
  const publicCookbook = env.PUBLIC_COOKBOOK === "true";
  const catalog = createCatalog(store, {publicCookbook});
  return createServer({requestTimeout:30000}, createHandler({frontendOrigin:frontend.origin, auth, catalog, publicCookbook}));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const server = createCookbookServer();
  server.listen(Number(process.env.PORT || 8080), process.env.HOST || "127.0.0.1", () => {
    console.log("Cookbook server is listening.");
  });
}
