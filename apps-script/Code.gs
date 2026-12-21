const cookbookScriptURLPattern = /^https:\/\/script\.google\.com\/macros\/s\/[A-Za-z0-9_-]+\/exec$/;
const cookbookFrontendURLPattern = /^https:\/\/[a-z\d][a-z\d.-]*\.[a-z]{2,}(?:\/[A-Za-z0-9._~-]+)*\/?$/;
const cookbookDriveIdPattern = /^[A-Za-z0-9_-]+$/;
const cookbookHandoffErrors = new Set(["invalid_state", "denied", "google_error", "google_unavailable", "unverified_identity"]);
const cookbookMaxRequestBytes = 24 * 1024 * 1024;

function cookbookConfig_() {
  const values = PropertiesService.getScriptProperties().getProperties();
  const get = name => values[`COOKBOOK_${name}`]?.trim() || "";
  const list = name => get(name).split(",").map(value => value.trim()).filter(Boolean);
  const config = {
    frontendURL:get("FRONTEND_URL"),
    redirectUri:get("SCRIPT_URL"),
    googleClientId:get("GOOGLE_CLIENT_ID"),
    googleClientSecret:get("GOOGLE_CLIENT_SECRET"),
    authKey:get("AUTH_KEY"),
    exportKey:get("EXPORT_KEY"),
    driveFolderId:get("DRIVE_FOLDER_ID"),
    draftsFolderId:get("DRAFTS_FOLDER_ID"),
    adminEmails:list("ADMIN_EMAILS"),
    adminSubjects:list("ADMIN_SUBJECTS")
  };
  if (!cookbookFrontendURLPattern.test(config.frontendURL) || !cookbookScriptURLPattern.test(config.redirectUri) ||
      !/^[A-Za-z0-9_-]+\.apps\.googleusercontent\.com$/.test(config.googleClientId) || !config.googleClientSecret ||
      !cookbookAuthOpaqueValue.test(config.authKey) || (config.exportKey && (!cookbookAuthOpaqueValue.test(config.exportKey) || config.authKey === config.exportKey)) ||
      !cookbookDriveIdPattern.test(config.driveFolderId) || !cookbookDriveIdPattern.test(config.draftsFolderId) ||
      config.driveFolderId === config.draftsFolderId) {
    throw cookbookAuthError_(503, "setupRequired", "Configure the cookbook's Apps Script properties.");
  }
  return config;
}

function cookbookJson_(data) {
  return ContentService.createTextOutput(JSON.stringify(data)).setMimeType(ContentService.MimeType.JSON);
}

function cookbookPage_(message, url) {
  // The text is fixed and the link is a validated HTTPS URL with a restricted fragment.
  const link = url ? `<p><a target="_top" referrerpolicy="no-referrer" href="${url}">Return to the cookbook</a></p>` : "";
  return HtmlService.createHtmlOutput(`<main><h1>Le CoookBoook</h1><p>${message}</p>${link}</main>`)
    .setTitle("Le CoookBoook").addMetaTag("viewport", "width=device-width, initial-scale=1");
}

function doGet(event) {
  let config;
  try { config = cookbookConfig_(); }
  catch { return cookbookPage_("The cookbook is waiting for its Google sign-in settings."); }
  const parameters = event?.parameter || {};
  if (!parameters.state && !parameters.code && !parameters.error) {
    return cookbookPage_("Open the cookbook to browse recipes or sign in.", config.frontendURL);
  }
  const repeated = ["state", "code", "error"].some(key => (event?.parameters?.[key]?.length || 0) > 1);
  let result;
  try { result = repeated ? {error:"invalid_state"} : cookbookAuthCallback_(parameters, config); }
  catch { result = {error:"google_unavailable"}; }
  if (cookbookAuthOpaqueValue.test(result?.code || "")) {
    return cookbookPage_("Google sign-in finished.", `${config.frontendURL}#auth=${result.code}`);
  }
  const error = cookbookHandoffErrors.has(result?.error) ? result.error : "google_unavailable";
  return cookbookPage_("Google sign-in needs attention. Return to the cookbook for details.", `${config.frontendURL}#auth_error=${error}`);
}

function cookbookRequest_(event) {
  const body = event?.postData;
  const mediaType = typeof body?.type === "string" && body.type.split(";")[0].trim().toLowerCase();
  if (mediaType !== "text/plain" || typeof body.contents !== "string") {
    throw cookbookAuthError_(400, "invalidRequest", "Send the cookbook request as text/plain JSON.");
  }
  if (body.contents.length > cookbookMaxRequestBytes || Number(body.length) > cookbookMaxRequestBytes) {
    throw cookbookAuthError_(413, "bodyTooLarge", "This request is too large. Try smaller photos.");
  }
  try {
    const request = JSON.parse(body.contents);
    if (request && typeof request === "object" && !Array.isArray(request)) return request;
  } catch { /* Use the same error for all malformed requests. */ }
  throw cookbookAuthError_(400, "invalidRequest", "This cookbook request could not be read.");
}

function cookbookPublicationQueued_() {
  try { return requestCookbookPublication_() === true; }
  catch { return false; }
}

function cookbookAfterRecipeSave_(recipe, actor) {
  if (actor.role === "admin" && !recipe.pending) return {...recipe, publicationQueued:cookbookPublicationQueued_()};
  return recipe;
}

function cookbookExport_(request) {
  const properties = PropertiesService.getScriptProperties();
  const exportKey = properties.getProperty("COOKBOOK_EXPORT_KEY")?.trim() || "";
  const driveFolderId = properties.getProperty("COOKBOOK_DRIVE_FOLDER_ID")?.trim() || "";
  if (!cookbookAuthOpaqueValue.test(exportKey) || !cookbookDriveIdPattern.test(driveFolderId) || driveFolderId === "root") {
    throw cookbookAuthError_(503, "exportNotConfigured", "Configure the cookbook's export key and Drive folder.");
  }
  if (!cookbookAuthEqual_(request.exportKey, exportKey)) {
    throw cookbookAuthError_(401, "exportUnauthorized", "The cookbook export key is required.");
  }
  const config = {driveFolderId, draftsFolderId:properties.getProperty("COOKBOOK_DRAFTS_FOLDER_ID")?.trim()};
  if (request.action === "exportCatalog") return AppsScriptDrive.exportCatalog(config);
  return AppsScriptDrive.exportPhoto(config, request.recipeId, request.name, request.key);
}

function cookbookAction_(request, config) {
  const {action, token, id, recipe, name} = request;
  switch (action) {
    case "probe": return {ready:true};
    case "start": return {url:cookbookAuthStart_(request.challenge, config)};
    case "exchange": return cookbookAuthExchange_(request.code, request.verifier, config);
    case "logout": return cookbookAuthLogout_(token, config);
  }

  const identity = cookbookAuthSessionIdentity_(token, config);
  const actor = cookbookAuthActor_(identity, config);
  switch (action) {
    case "session": return {actor};
    case "contributors": return cookbookContributors_(actor, config);
    case "inviteContributor": return cookbookInviteContributor_(identity, request.email, config);
    case "acceptInvite": return cookbookAcceptInvite_(identity, request.invitation, config);
    case "removeContributor": return cookbookRemoveContributor_(identity, id, config);
  }
  cookbookRequireContributor_(actor);
  switch (action) {
    case "list": return AppsScriptDrive.list(actor, config);
    case "create": return cookbookAfterRecipeSave_(AppsScriptDrive.create(actor, recipe, config), actor);
    case "update": return cookbookAfterRecipeSave_(AppsScriptDrive.update(actor, id, recipe, config), actor);
    case "rate": return cookbookAfterRecipeSave_(AppsScriptDrive.rate(actor, id, request.rating, config), actor);
    case "remove": {
      const result = AppsScriptDrive.remove(actor, id, config);
      return result?.publishedChanged ? {...result, publicationQueued:cookbookPublicationQueued_()} : result;
    }
    case "getSettings": return AppsScriptDrive.getSettings(actor, config);
    case "settings": {
      const settings = AppsScriptDrive.settings(actor, request.draft, request.baseline, config);
      cookbookPublicationQueued_();
      return settings;
    }
    case "image": return AppsScriptDrive.image(actor, id, name, config);
    case "background": return AppsScriptDrive.background(actor, name, config);
    case "publish": {
      if (actor.role !== "admin") throw cookbookAuthError_(403, "cookbookAdminRequired", "Only a cookbook admin can publish recipes.");
      if (typeof request.revision !== "string" || !cookbookAuthOpaqueValue.test(request.revision)) {
        throw cookbookAuthError_(409, "reviewRequired", "Open and review the current draft before publishing.");
      }
      return cookbookAfterRecipeSave_(AppsScriptDrive.publish(actor, id, config, request.revision), actor);
    }
    default: throw cookbookAuthError_(400, "invalidAction", "This cookbook action is unavailable.");
  }
}

function doPost(event) {
  try {
    const request = cookbookRequest_(event);
    const data = request.action === "exportCatalog" || request.action === "exportPhoto"
      ? cookbookExport_(request)
      : cookbookAction_(request, cookbookConfig_());
    return cookbookJson_({ok:true, data});
  } catch (error) {
    if (Number.isInteger(error?.status) && error.status >= 400 && error.status < 600 && typeof error.reason === "string") {
      return cookbookJson_({ok:false, status:error.status, reason:error.reason, message:error.message});
    }
    return cookbookJson_({ok:false, status:500, reason:"cookbookUnavailable", message:"The cookbook could not complete this request. Try again or contact a cookbook admin."});
  }
}
