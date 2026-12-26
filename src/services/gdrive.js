// Google Drive as a media source, read-only, through a service account.
//
// - The Owner saves the service account key once; it is stored encrypted and
//   never sent to the browser (only its e-mail address, so folders can be
//   shared with it as Viewer).
// - Each connected folder (per account) is indexed: file id, name, type, size,
//   dates, folder path. Files stay in Drive. A sync walks every subfolder and
//   every page of the Drive API, removes rows for files gone from Drive, and
//   runs automatically and on "Refresh".
// - When a file is used (New Post, generator), the server keeps its own copy
//   as a normal media row, so a scheduled post still publishes if the original
//   is moved or deleted in Drive. HEIC becomes JPG; empty or unreadable files
//   are refused with a clear message.
// - Only the drive.readonly scope is requested: LRMsmm cannot delete, move or
//   change anything in Drive.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';
import { config } from '../config.js';
import { all, one, run, tx, kvGet, kvSet, id, now } from '../db.js';
import { encrypt, decrypt, err } from '../util.js';
import { scopeOf } from './scope.js';
import * as media from './media.js';

const SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
const FOLDER = 'application/vnd.google-apps.folder';
const KEY_KV = 'gdrive:service-account';
const FILE_FIELDS = 'id,name,mimeType,size,md5Checksum,version,createdTime,modifiedTime,thumbnailLink,imageMediaMetadata(width,height),videoMediaMetadata(width,height,durationMillis),trashed';
const MAX_FILES_PER_FOLDER = 20000;
const COPY_MAX_SIDE = 4096;
const cacheDir = path.join(config.dataDir, 'drive-cache');
const THUMB_CACHE_BYTES = 200 * 1024 * 1024;

export const kindOf = (mime = '', name = '') => {
  if (/^video\//.test(mime) || /\.(mp4|mov|m4v)$/i.test(name)) return 'video';
  if (/^image\/(jpeg|png|webp|heic|heif|gif|tiff)$/.test(mime) || /\.(jpe?g|png|webp|heic|heif)$/i.test(name)) return 'image';
  return null;
};
const isHeic = (mime = '', name = '') => /^image\/hei[cf]$/.test(mime) || /\.hei[cf]$/i.test(name);

// ---------- service account key ----------
function readKey() {
  const raw = kvGet(KEY_KV);
  if (!raw) return null;
  try { return JSON.parse(decrypt(raw)); } catch { return null; }
}
export function driveStatus() {
  const k = readKey();
  return { configured: !!k, client_email: k?.client_email || null, project_id: k?.project_id || null };
}
function parseKey(text) {
  let k;
  try { k = typeof text === 'string' ? JSON.parse(text) : text; } catch { throw err(400, 'validation_failed', 'That is not a service account key file (JSON).'); }
  if (!k || k.type !== 'service_account' || typeof k.client_email !== 'string' || typeof k.private_key !== 'string' || !/BEGIN PRIVATE KEY/.test(k.private_key)) {
    throw err(400, 'validation_failed', 'Use the JSON key of a Google Cloud service account (it contains "type": "service_account", client_email and private_key).');
  }
  try { crypto.createPrivateKey(k.private_key); } catch { throw err(400, 'validation_failed', 'The private key in that file cannot be read.'); }
  return { type: k.type, project_id: k.project_id || null, client_email: k.client_email, private_key: k.private_key, private_key_id: k.private_key_id || null };
}
/** Save the key after proving Google accepts it. */
export async function saveKey(text) {
  const k = parseKey(text);
  tokenCache = null;
  await accessToken(k);
  kvSet(KEY_KV, encrypt(JSON.stringify(k)));
  return driveStatus();
}
export function removeKey() { run('DELETE FROM kv WHERE k=?', KEY_KV); tokenCache = null; return driveStatus(); }

// ---------- OAuth (JWT bearer grant) ----------
let tokenCache = null;
const b64url = (b) => Buffer.from(b).toString('base64url');
async function accessToken(key = readKey()) {
  if (!key) throw err(409, 'drive_not_configured', 'Google Drive is not connected yet. An Owner adds the service account key in API & AI.');
  if (tokenCache && tokenCache.email === key.client_email && tokenCache.exp - 60_000 > Date.now()) return tokenCache.token;
  const iat = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', ...(key.private_key_id ? { kid: key.private_key_id } : {}) }));
  const body = b64url(JSON.stringify({ iss: key.client_email, scope: SCOPE, aud: 'https://oauth2.googleapis.com/token', iat, exp: iat + 3600 }));
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), key.private_key).toString('base64url');
  let res;
  try {
    res = await fetch(config.gdrive.tokenUrl, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${body}.${sig}` }), signal: AbortSignal.timeout(20_000) });
  } catch { throw err(502, 'drive_unreachable', 'Google could not be reached. Try again in a moment.'); }
  const j = await res.json().catch(() => ({}));
  if (!res.ok || !j.access_token) throw err(400, 'drive_key_rejected', `Google refused the service account key${j.error_description ? `: ${String(j.error_description).slice(0, 200)}` : j.error ? `: ${j.error}` : '.'}`);
  tokenCache = { token: j.access_token, exp: Date.now() + (Number(j.expires_in) || 3600) * 1000, email: key.client_email };
  return tokenCache.token;
}

async function gapi(pathAndQuery, { raw = false, signal } = {}) {
  const token = await accessToken();
  let res;
  try { res = await fetch(`${config.gdrive.api}${pathAndQuery}`, { headers: { authorization: `Bearer ${token}` }, signal: signal || AbortSignal.timeout(60_000) }); }
  catch { throw err(502, 'drive_unreachable', 'Google Drive could not be reached. Try again in a moment.'); }
  if (res.status === 404) throw err(404, 'drive_not_found', `Google Drive did not find it, or it is not shared with ${readKey()?.client_email || 'the service account'} as Viewer.`);
  if (res.status === 401 || res.status === 403) { tokenCache = null; const j = await res.json().catch(() => ({})); throw err(403, 'drive_forbidden', `Google Drive refused access${j.error?.message ? `: ${String(j.error.message).slice(0, 200)}` : '.'} Share the folder with ${readKey()?.client_email || 'the service account'} as Viewer.`); }
  if (!res.ok) throw err(502, 'drive_error', `Google Drive answered ${res.status}. Try again in a moment.`);
  return raw ? res : res.json();
}

// ---------- folders ----------
export function parseFolderInput(input) {
  const s = String(input || '').trim();
  const fromUrl = s.match(/\/folders\/([A-Za-z0-9_-]{10,})/)?.[1] || s.match(/[?&]id=([A-Za-z0-9_-]{10,})/)?.[1];
  const idOnly = /^[A-Za-z0-9_-]{10,}$/.test(s) ? s : null;
  const out = fromUrl || idOnly;
  if (!out) throw err(400, 'validation_failed', 'Paste a Google Drive folder link (drive.google.com/drive/folders/…) or a folder ID.');
  return out;
}
const publicFolder = (f) => ({ id: f.id, account_id: f.account_id, drive_id: f.drive_id, name: f.name, file_count: f.file_count, last_sync_at: f.last_sync_at, last_error: f.last_error, created_at: f.created_at });
function inScope(user, accountId) { const s = scopeOf(user); return s === null || s.includes(accountId); }
export function listFolders(user, { account_id } = {}) {
  const rows = account_id ? all('SELECT * FROM drive_folders WHERE account_id=? ORDER BY created_at', account_id) : all('SELECT * FROM drive_folders ORDER BY created_at');
  return rows.filter((f) => inScope(user, f.account_id)).map(publicFolder);
}
export function folderFor(user, folderId) {
  const f = one('SELECT * FROM drive_folders WHERE id=?', folderId);
  if (!f || !inScope(user, f.account_id)) throw err(404, 'not_found', 'Drive folder not found.');
  return f;
}
export async function addFolder(user, { account_id, link }) {
  if (!one('SELECT 1 FROM accounts WHERE id=?', account_id)) throw err(400, 'validation_failed', 'Choose the account this folder belongs to.');
  const driveId = parseFolderInput(link);
  const meta = await gapi(`/files/${encodeURIComponent(driveId)}?fields=id,name,mimeType&supportsAllDrives=true`);
  if (meta.mimeType !== FOLDER) throw err(400, 'validation_failed', 'That link is a file, not a folder.');
  const existing = one('SELECT * FROM drive_folders WHERE account_id=? AND drive_id=?', account_id, meta.id);
  if (existing) return publicFolder(existing);
  const fid = id('dfo');
  run('INSERT INTO drive_folders(id,account_id,drive_id,name,created_by,created_at) VALUES(?,?,?,?,?,?)', fid, account_id, meta.id, String(meta.name || 'Drive folder').slice(0, 200), user.id, now());
  try { await syncFolder(fid); } catch { /* the error is kept on the folder */ }
  return publicFolder(one('SELECT * FROM drive_folders WHERE id=?', fid));
}
/** Disconnect: forgets the index only. Nothing in Drive is touched, copies made for posts stay. */
export function removeFolder(folderId) { run('DELETE FROM drive_folders WHERE id=?', folderId); }

// ---------- sync ----------
const syncing = new Map();
async function listChildren(parentId, signal) {
  const out = [];
  let pageToken = '';
  do {
    const q = encodeURIComponent(`'${parentId}' in parents and trashed=false`);
    const j = await gapi(`/files?q=${q}&fields=nextPageToken,files(${FILE_FIELDS})&pageSize=1000&supportsAllDrives=true&includeItemsFromAllDrives=true&orderBy=modifiedTime desc${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ''}`, { signal });
    out.push(...(j.files || []));
    pageToken = j.nextPageToken || '';
  } while (pageToken);
  return out;
}
export function syncFolder(folderId) {
  if (syncing.has(folderId)) return syncing.get(folderId);
  const p = (async () => {
    const f = one('SELECT * FROM drive_folders WHERE id=?', folderId);
    if (!f) return null;
    const stamp = now();
    try {
      const queue = [{ id: f.drive_id, path: '' }], seenFolders = new Set([f.drive_id]), files = [];
      while (queue.length) {
        const dir = queue.shift();
        for (const x of await listChildren(dir.id)) {
          if (x.mimeType === FOLDER) {
            if (!seenFolders.has(x.id) && seenFolders.size < 2000) { seenFolders.add(x.id); queue.push({ id: x.id, path: dir.path ? `${dir.path}/${x.name}` : x.name }); }
            continue;
          }
          const kind = kindOf(x.mimeType, x.name);
          if (!kind) continue;
          files.push({ ...x, kind, parent: dir.id, path: dir.path });
          if (files.length > MAX_FILES_PER_FOLDER) throw err(400, 'validation_failed', `This folder has more than ${MAX_FILES_PER_FOLDER} photos and videos. Connect a smaller folder.`);
        }
      }
      tx(() => {
        for (const x of files) {
          const meta = x.imageMediaMetadata || x.videoMediaMetadata || {};
          run(`INSERT INTO drive_files(folder_id,drive_id,parent_id,path,name,kind,mime,size_bytes,width,height,duration_ms,md5,version,thumb_url,created_at,modified_at,seen_at)
            VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
            ON CONFLICT(folder_id,drive_id) DO UPDATE SET parent_id=excluded.parent_id,path=excluded.path,name=excluded.name,kind=excluded.kind,mime=excluded.mime,size_bytes=excluded.size_bytes,
              width=excluded.width,height=excluded.height,duration_ms=excluded.duration_ms,md5=excluded.md5,version=excluded.version,thumb_url=excluded.thumb_url,created_at=excluded.created_at,modified_at=excluded.modified_at,seen_at=excluded.seen_at`,
          folderId, x.id, x.parent, x.path, String(x.name).slice(0, 300), x.kind, x.mimeType || '', Number(x.size) || 0, meta.width || null, meta.height || null, meta.durationMillis ? Number(meta.durationMillis) : null,
          x.md5Checksum || null, x.version ? String(x.version) : null, x.thumbnailLink || null, x.createdTime || null, x.modifiedTime || null, stamp);
        }
        // Gone from Drive (deleted, trashed, moved out, unshared): gone from the list.
        run('DELETE FROM drive_files WHERE folder_id=? AND seen_at<>?', folderId, stamp);
        run('UPDATE drive_folders SET last_sync_at=?, last_error=NULL, file_count=? WHERE id=?', stamp, files.length, folderId);
      });
      return { files: files.length };
    } catch (e) {
      run('UPDATE drive_folders SET last_error=?, last_sync_at=? WHERE id=?', String(e.message || e).slice(0, 300), stamp, folderId);
      throw e;
    }
  })().finally(() => syncing.delete(folderId));
  syncing.set(folderId, p);
  return p;
}
export async function syncFolders(user, { account_id } = {}) {
  const out = [];
  for (const f of listFolders(user, { account_id })) {
    try { out.push({ id: f.id, ...(await syncFolder(f.id)) }); } catch (e) { out.push({ id: f.id, error: e.message }); }
  }
  return out;
}
/** Worker: keep every folder fresh. */
export async function syncAllFolders() {
  if (!readKey()) return 0;
  let n = 0;
  for (const f of all('SELECT id FROM drive_folders')) { try { await syncFolder(f.id); n++; } catch { /* kept on the folder */ } }
  return n;
}

// ---------- listing ----------
const publicFile = (r) => ({
  id: `${r.folder_id}:${r.drive_id}`, folder_id: r.folder_id, drive_id: r.drive_id, account_id: r.account_id, brand: r.brand || null,
  name: r.name, type: r.kind, mime: r.mime, size_bytes: r.size_bytes, width: r.width, height: r.height, duration_ms: r.duration_ms,
  path: r.path, modified_at: r.modified_at, created_at: r.created_at, heic: isHeic(r.mime, r.name),
  thumb_url: `/v1/drive/files/${encodeURIComponent(`${r.folder_id}:${r.drive_id}`)}/thumb?v=${encodeURIComponent(r.md5 || r.version || r.modified_at || '')}`,
});
/** Newest first, 100 per page, cursor "<modified_at>~<drive_id>". */
export function listFiles(user, { account_id, folder_id, brand, type, q, cursor, limit } = {}) {
  limit = Math.min(Math.max(Number(limit) || 100, 1), 200);
  const where = [], args = [];
  const s = scopeOf(user);
  if (s !== null) { if (!s.length) return { data: [], next_cursor: null }; where.push(`f.account_id IN (${s.map(() => '?').join(',')})`); args.push(...s); }
  if (account_id) { where.push('f.account_id=?'); args.push(account_id); }
  if (folder_id) { where.push('d.folder_id=?'); args.push(folder_id); }
  if (brand) { where.push('a.brand=?'); args.push(brand); }
  if (type === 'image' || type === 'video') { where.push('d.kind=?'); args.push(type); }
  if (q && String(q).trim()) { where.push('(d.name LIKE ? ESCAPE \'\\\' OR d.path LIKE ? ESCAPE \'\\\')'); const like = `%${String(q).trim().slice(0, 100).replace(/[\\%_]/g, (c) => '\\' + c)}%`; args.push(like, like); }
  if (cursor) {
    const [at, did] = String(cursor).split('~');
    where.push("(COALESCE(d.modified_at,'') < ? OR (COALESCE(d.modified_at,'') = ? AND d.drive_id < ?))"); args.push(at || '', at || '', did || '');
  }
  const rows = all(`SELECT d.*, f.account_id, a.brand FROM drive_files d JOIN drive_folders f ON f.id=d.folder_id JOIN accounts a ON a.id=f.account_id
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY COALESCE(d.modified_at,'') DESC, d.drive_id DESC LIMIT ?`, ...args, limit + 1);
  const more = rows.length > limit, page = rows.slice(0, limit);
  return { data: page.map(publicFile), next_cursor: more ? `${page.at(-1).modified_at || ''}~${page.at(-1).drive_id}` : null };
}
export function fileFor(user, fileKey) {
  const [folderId, driveId] = String(fileKey || '').split(':');
  const r = one('SELECT d.*, f.account_id, a.brand FROM drive_files d JOIN drive_folders f ON f.id=d.folder_id JOIN accounts a ON a.id=f.account_id WHERE d.folder_id=? AND d.drive_id=?', folderId || '', driveId || '');
  if (!r || !inScope(user, r.account_id)) throw err(404, 'not_found', 'That Google Drive file is not in a folder you can use. Refresh the list.');
  return r;
}

// ---------- thumbnails (cached on the server) ----------
const rendition = (url, size) => url && String(url).replace(/=s\d+(-[a-z0-9-]+)?$/i, '') + `=s${size}`;
// The access token only ever goes to Google (or the local simulator).
const googleHost = (url) => { try { const h = new URL(url).hostname; return config.mock || /(^|\.)(googleusercontent|googleapis|google)\.com$/.test(h); } catch { return false; } };
async function fetchRendition(url, size, timeout) {
  const u = rendition(url, size);
  if (!googleHost(u)) return null;
  return fetch(u, { headers: { authorization: `Bearer ${await accessToken()}` }, signal: AbortSignal.timeout(timeout) }).catch(() => null);
}
function pruneThumbs() {
  let files;
  try { files = fs.readdirSync(path.join(cacheDir, 'thumbs')).map((n) => { const p = path.join(cacheDir, 'thumbs', n); const st = fs.statSync(p); return { p, size: st.size, at: st.atimeMs }; }); } catch { return; }
  let total = files.reduce((a, f) => a + f.size, 0);
  for (const f of files.sort((a, b) => a.at - b.at)) { if (total <= THUMB_CACHE_BYTES) break; fs.rmSync(f.p, { force: true }); total -= f.size; }
}
export async function thumbnail(user, fileKey) {
  const r = fileFor(user, fileKey);
  const tag = crypto.createHash('sha1').update(`${r.drive_id}:${r.md5 || r.version || r.modified_at}`).digest('hex');
  const file = path.join(cacheDir, 'thumbs', `${tag}.jpg`);
  if (fs.existsSync(file)) return file;
  fs.mkdirSync(path.dirname(file), { recursive: true });
  let buf = null;
  if (r.thumb_url) {
    try {
      const res = await fetchRendition(r.thumb_url, 480, 20_000);
      if (res?.ok) buf = Buffer.from(await res.arrayBuffer());
    } catch { /* fall back below */ }
  }
  if (!buf?.length && r.kind === 'image' && !isHeic(r.mime, r.name) && r.size_bytes && r.size_bytes < 40 * 1024 * 1024) {
    const res = await gapi(`/files/${encodeURIComponent(r.drive_id)}?alt=media&supportsAllDrives=true`, { raw: true });
    buf = Buffer.from(await res.arrayBuffer());
  }
  if (!buf?.length) throw err(404, 'drive_no_preview', 'Google Drive has no preview for this file yet.');
  const out = await sharp(buf, { limitInputPixels: 80e6 }).rotate().resize(480, 480, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality: 78 }).toBuffer();
  fs.writeFileSync(file, out);
  pruneThumbs();
  return file;
}

// ---------- copy-on-use ----------
/** Make (or reuse) the server's own copy of a Drive file as a media row the user can post. */
export async function useFile(user, fileKey, { accountId = null } = {}) {
  const r = fileFor(user, fileKey);
  if (accountId && accountId !== r.account_id && !inScope(user, accountId)) throw err(404, 'not_found', 'Account not found.');
  const version = r.md5 || r.version || r.modified_at || '';
  const kvKey = `gdrive-copy:${user.id}:${r.drive_id}:${version}`;
  const known = kvGet(kvKey);
  if (known) { const m = one("SELECT * FROM media WHERE id=? AND status='ready'", known); if (m) return media.publicMedia(m); }
  const unreadable = (why) => err(422, 'drive_file_unreadable', `"${r.name}" could not be read from Google Drive${why ? ` (${why})` : ''}. Open it in Drive to check it, or choose another file. Nothing was scheduled with it.`);
  let m;
  if (r.kind === 'image') {
    let buf;
    if (isHeic(r.mime, r.name)) {
      // HEIC: Drive's own JPEG rendition at full size (this server cannot decode HEIC).
      if (!r.thumb_url) throw unreadable('no JPEG version from Drive yet; try again in a minute');
      const res = await fetchRendition(r.thumb_url, COPY_MAX_SIDE, 60_000);
      if (!res?.ok) throw unreadable('no JPEG version from Drive');
      buf = Buffer.from(await res.arrayBuffer());
    } else {
      const res = await gapi(`/files/${encodeURIComponent(r.drive_id)}?alt=media&supportsAllDrives=true`, { raw: true });
      buf = Buffer.from(await res.arrayBuffer());
    }
    if (!buf.length) throw unreadable('the file is empty');
    let jpg;
    try { jpg = await sharp(buf, { limitInputPixels: 120e6 }).rotate().resize(COPY_MAX_SIDE, COPY_MAX_SIDE, { fit: 'inside', withoutEnlargement: true }).flatten({ background: '#ffffff' }).jpeg({ quality: 90, mozjpeg: true }).toBuffer(); }
    catch { throw unreadable('not a readable photo'); }
    if (!jpg.length) throw unreadable('the file is empty');
    m = await media.saveBuffer(user.id, jpg, { inLibrary: false, originalName: r.name.replace(/\.hei[cf]$/i, '.jpg') });
  } else {
    if (r.size_bytes > media.LIMITS.video) throw err(400, 'video_too_large', `"${r.name}" is larger than 300 MB.`);
    fs.mkdirSync(path.join(cacheDir, 'tmp'), { recursive: true });
    const tmp = path.join(cacheDir, 'tmp', `${crypto.randomUUID()}.part`);
    try {
      const res = await gapi(`/files/${encodeURIComponent(r.drive_id)}?alt=media&supportsAllDrives=true`, { raw: true, signal: AbortSignal.timeout(15 * 60_000) });
      let size = 0;
      const out = fs.createWriteStream(tmp);
      for await (const chunk of res.body) { size += chunk.length; if (size > media.LIMITS.video) { out.destroy(); throw err(400, 'video_too_large', `"${r.name}" is larger than 300 MB.`); } if (!out.write(chunk)) await new Promise((ok) => out.once('drain', ok)); }
      await new Promise((ok, bad) => out.end((e) => (e ? bad(e) : ok())));
      if (!size) throw unreadable('the file is empty');
      try { m = await media.registerFile(user.id, tmp, { inLibrary: false, originalName: r.name }); }
      catch (e) { throw e.status === 400 ? unreadable(e.message) : e; }
    } finally { fs.rmSync(tmp, { force: true }); }
  }
  kvSet(kvKey, m.id);
  return m;
}

// ---------- 12-post rule ----------
/** Remember a Drive photo was used by an account (use_ref = post or draft id). */
export function recordUsage(accountId, driveId, useRef) {
  run('INSERT OR IGNORE INTO drive_usage(account_id,drive_id,use_ref,used_at) VALUES(?,?,?,?)', accountId, driveId, useRef, now());
}
/** Drive photo ids used by the account's last `posts` posts/drafts. */
export function recentlyUsed(accountId, posts = 12) {
  const refs = all('SELECT use_ref, MAX(used_at) at FROM drive_usage WHERE account_id=? GROUP BY use_ref ORDER BY at DESC LIMIT ?', accountId, posts).map((r) => r.use_ref);
  if (!refs.length) return new Set();
  return new Set(all(`SELECT drive_id FROM drive_usage WHERE account_id=? AND use_ref IN (${refs.map(() => '?').join(',')})`, accountId, ...refs).map((r) => r.drive_id));
}
/** Drive id of a media copy, if it came from Drive. */
export function driveIdOfMedia(mediaId) {
  const row = one("SELECT k FROM kv WHERE k LIKE 'gdrive-copy:%' AND v=?", mediaId);
  return row ? row.k.split(':')[2] : null;
}
/** A new post: remember the Drive photos it uses, per target account. */
export function recordPostUsage(postId, accountIds, mediaIds) {
  for (const mid of new Set(mediaIds)) {
    const did = driveIdOfMedia(mid);
    if (did) for (const aid of new Set(accountIds)) recordUsage(aid, did, `post:${postId}`);
  }
}
