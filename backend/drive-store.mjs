import { randomUUID } from 'node:crypto';

export const folderMimeType = 'application/vnd.google-apps.folder';
const shortcutMimeType = 'application/vnd.google-apps.shortcut';
const fileFields = 'id,name,mimeType,parents,trashed,size,appProperties,capabilities(canTrash)';
const driveId = /^[\w-]+$/;
const maxDriveJson = 2 * 1024 * 1024;
export const maxImageBytes = 8 * 1024 * 1024;
export const imageTypes = Object.freeze({
  'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/avif': 'avif'
});

export class StorageError extends Error {
  constructor(status, reason, message, options) {
    super(message, options);
    this.status = status;
    this.reason = reason;
  }
}

function missing() {
  return new StorageError(404, 'driveFileMissing', 'The item is no longer in the configured cookbook folder.');
}

function driveError(status, reason) {
  switch (reason) {
    case 'rateLimitExceeded':
    case 'userRateLimitExceeded':
      return new StorageError(429, reason, 'Google Drive is busy. Wait a moment and try again.');
    case 'storageQuotaExceeded':
      return new StorageError(503, reason, 'The cookbook storage account is out of Google Drive space.');
  }
  if (status === 404) return missing();
  if (status === 401 || status === 403) {
    return new StorageError(503, 'driveStorageAccess', 'The server cannot access the cookbook in Google Drive. Ask the cookbook administrator to check the storage connection.');
  }
  if (status === 429) return new StorageError(429, 'rateLimitExceeded', 'Google Drive is busy. Wait a moment and try again.');
  return new StorageError(502, 'driveUnavailable', 'Google Drive could not complete the request. Reload the cookbook before retrying a save.');
}

async function boundedBytes(response, limit) {
  const chunks = [];
  let length = 0;
  try {
    for await (const chunk of response.body) {
      length += chunk.byteLength;
      if (length > limit) throw new StorageError(413, 'driveFileTooLarge', 'This cookbook file is too large to load.');
      chunks.push(chunk);
    }
  } catch (error) {
    if (error instanceof StorageError) throw error;
    throw new StorageError(502, 'driveUnavailable', 'Google Drive did not finish sending the file. Try again.', {cause:error});
  }
  return Buffer.concat(chunks, length);
}

export function createDriveStore({rootFolderId, auth, fetchImpl = fetch}) {
  if (!driveId.test(rootFolderId ?? '') || rootFolderId === 'root' || typeof auth !== 'function') {
    throw new Error('A concrete Drive folder ID and server-side Drive credential are required.');
  }
  const requests = [];
  let activeRequests = 0;

  async function accessToken(options) {
    try { return await auth(options); }
    catch (error) {
      throw new StorageError(503, 'driveStorageAccess', 'The server’s Google Drive connection needs attention. Ask the cookbook administrator to check the storage credential.', {cause:error});
    }
  }

  async function send(path, {query, upload = false, method = 'GET', body, type} = {}) {
    const url = new URL(`${upload ? '/upload' : ''}/drive/v3/${path}`, 'https://www.googleapis.com');
    url.search = new URLSearchParams({supportsAllDrives:'true', ...query});
    async function request(token) {
      if (activeRequests >= 12) await new Promise(resolve => requests.push(resolve));
      else activeRequests++;
      try {
        return await fetchImpl(url, {
          method, body, redirect:'error', signal:AbortSignal.timeout(30_000),
          headers:{Authorization:`Bearer ${token}`, ...(type && {'Content-Type':type})}
        });
      } catch (error) {
        throw new StorageError(502, 'driveUnavailable', 'Google Drive did not respond. Reload the cookbook before retrying a save.', {cause:error});
      } finally {
        const next = requests.shift();
        if (next) next();
        else activeRequests--;
      }
    }

    const token = await accessToken();
    let response = await request(token);
    if (response.status === 401) {
      await response.body?.cancel().catch(() => {});
      response = await request(await accessToken({forceRefresh:true, rejectedToken:token}));
    }
    if (!response.ok) {
      const {error} = await response.json().catch(() => ({}));
      throw driveError(response.status, error?.errors?.[0]?.reason);
    }
    return response;
  }

  async function json(path, options) {
    const response = await send(path, options);
    try { return await response.json(); }
    catch (error) {
      throw new StorageError(502, 'driveUnavailable', 'Google Drive returned an unreadable response. Try again.', {cause:error});
    }
  }

  async function metadata(id) {
    if (!driveId.test(id ?? '')) throw missing();
    const file = await json(`files/${id}`, {query:{fields:fileFields}});
    if (file.id !== id || file.trashed !== false || file.mimeType === shortcutMimeType) throw missing();
    return file;
  }

  async function folder(id) {
    const seen = new Set();
    while (!seen.has(id)) {
      const file = await metadata(id);
      if (file.mimeType !== folderMimeType) throw missing();
      if (id === rootFolderId) return;
      seen.add(id);
      if (seen.size > 100 || file.parents?.length !== 1) throw missing();
      [id] = file.parents;
    }
    throw missing();
  }

  async function visible(file) {
    const current = await metadata(file.id);
    if (current.parents?.length !== 1 || current.parents[0] !== file.parents?.[0]) throw missing();
    await folder(current.parents[0]);
    return current;
  }

  async function assertReady() {
    try { await folder(rootFolderId); }
    catch (error) {
      if (error.reason !== 'driveFileMissing') throw error;
      throw new StorageError(503, 'driveStorageAccess', 'The configured cookbook folder is unavailable. Ask the cookbook administrator to check its ID and permissions.');
    }
  }

  async function children(parentId) {
    await folder(parentId);
    const files = [];
    let pageToken;
    do {
      const page = await json('files', {query:{
        q:`'${parentId}' in parents and trashed=false`, includeItemsFromAllDrives:'true',
        fields:`nextPageToken,incompleteSearch,files(${fileFields})`, pageSize:'1000',
        ...(pageToken && {pageToken})
      }});
      if (page.incompleteSearch) throw new StorageError(502, 'driveUnavailable', 'Google Drive returned an incomplete cookbook listing. Try again.');
      files.push(...(page.files ?? []).filter(file =>
        driveId.test(file.id ?? '') && file.trashed === false && file.parents?.length === 1 && file.parents[0] === parentId
      ));
      pageToken = page.nextPageToken;
    } while (pageToken);
    return files;
  }

  async function read(file, limit) {
    const current = await visible(file);
    if (current.mimeType !== file.mimeType || current.mimeType === folderMimeType) throw missing();
    if (Number(current.size) > limit) throw new StorageError(413, 'driveFileTooLarge', 'This cookbook file is too large to load.');
    return boundedBytes(await send(`files/${file.id}`, {query:{alt:'media'}}), limit);
  }

  async function readJson(file) {
    const bytes = await read(file, maxDriveJson);
    try { return JSON.parse(bytes.toString('utf8')); }
    catch (error) {
      throw new StorageError(422, 'invalidDriveJson', 'A cookbook file contains invalid JSON.', {cause:error});
    }
  }

  async function readImage(file) {
    if (!Object.hasOwn(imageTypes, file.mimeType)) throw missing();
    return {bytes:await read(file, maxImageBytes), mimeType:file.mimeType};
  }

  async function patch(id, draft, query) {
    return json(`files/${id}`, {method:'PATCH', query, body:JSON.stringify(draft), type:'application/json'});
  }

  async function createFolder(parentId, name, appProperties) {
    await folder(parentId);
    return json('files', {
      method:'POST', query:{fields:fileFields}, type:'application/json',
      body:JSON.stringify({name, mimeType:folderMimeType, parents:[parentId], appProperties})
    });
  }

  async function writeFile({parentId, file, name, mimeType, bytes, appProperties}) {
    await folder(parentId);
    if (file) {
      const current = await visible(file);
      if (current.mimeType !== file.mimeType || file.parents[0] !== parentId || current.mimeType === folderMimeType) throw missing();
    }
    const boundary = randomUUID();
    const draft = file ? {name, mimeType} : {name, mimeType, parents:[parentId], appProperties};
    const body = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(draft)}\r\n--${boundary}\r\nContent-Type: ${mimeType}\r\n\r\n`),
      bytes, Buffer.from(`\r\n--${boundary}--\r\n`)
    ]);
    return json(file ? `files/${file.id}` : 'files', {
      method:file ? 'PATCH' : 'POST', upload:true, query:{uploadType:'multipart', fields:fileFields},
      body, type:`multipart/related; boundary=${boundary}`
    });
  }

  async function moveFolder(file, destination, name) {
    const current = await visible(file);
    if (current.mimeType !== folderMimeType || file.id === rootFolderId) throw missing();
    await folder(destination);
    const from = current.parents[0];
    const query = destination === from ? {fields:fileFields} : {fields:fileFields, addParents:destination, removeParents:from};
    return patch(file.id, {name}, query);
  }

  async function trashTarget(file) {
    const current = await visible(file);
    if (file.id === rootFolderId || current.mimeType !== file.mimeType) throw missing();
    if (current.capabilities?.canTrash === false) {
      throw new StorageError(503, 'driveTrashPermission', 'The storage account cannot trash this item. Ask the cookbook administrator to check its Google Drive ownership or shared drive role.');
    }
    return current.id;
  }

  async function trash(files) {
    const targets = await Promise.all(files.map(trashTarget));
    for (const [index, id] of targets.entries()) {
      if (targets.length > 1) await trashTarget(files[index]);
      await patch(id, {trashed:true});
    }
  }

  return {rootFolderId, assertReady, children, readJson, readImage, createFolder, writeFile, moveFolder, trash};
}
