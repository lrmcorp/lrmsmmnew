// Google Drive links shared "Anyone with the link": single files and folders.
// Only Google's own hosts are contacted, with ids that are validated first, and
// the download itself goes through media.fromUrl's SSRF-checked fetcher.
import { err } from '../../util.js';
import * as media from '../media.js';

const ID = /^[A-Za-z0-9_-]{10,200}$/;
export const MAX_DRIVE_FILES = 12;

/** Parse one pasted link into { kind: 'file'|'folder', id }. */
export function parseDriveLink(raw) {
  let u;
  try { u = new URL(String(raw).trim()); } catch { return null; }
  if (!/(^|\.)(drive|docs)\.google\.com$/.test(u.hostname) && u.hostname !== 'drive.usercontent.google.com') return null;
  const folder = u.pathname.match(/\/folders\/([^/?#]+)/)?.[1] || (/\/(embedded)?folderview/.test(u.pathname) ? u.searchParams.get('id') : null);
  if (folder && ID.test(folder)) return { kind: 'folder', id: folder };
  const file = u.pathname.match(/\/file\/d\/([^/?#]+)/)?.[1] || u.searchParams.get('id');
  if (file && ID.test(file)) return { kind: 'file', id: file };
  return null;
}

/** Files in a public folder (first level), via Drive's public embedded view. */
export async function listFolder(id, opts = {}) {
  const { fetchImpl = fetch } = opts;
  if (!ID.test(id)) throw err(400, 'drive_link_invalid', 'That Google Drive folder link is not valid.');
  let res;
  try { res = await fetchImpl(`https://drive.google.com/embeddedfolderview?id=${id}`, { redirect: 'manual', signal: AbortSignal.timeout(20_000) }); }
  catch { throw err(502, 'drive_unreachable', 'Google Drive did not respond.'); }
  if (res.status !== 200) throw err(400, 'drive_not_public', 'That Google Drive folder is not shared as "Anyone with the link".');
  const html = (await res.text()).slice(0, 2_000_000);
  const files = [], skipped = [];
  for (const m of html.matchAll(/id="entry-([A-Za-z0-9_-]{10,200})"[\s\S]*?class="flip-entry-title">([^<]*)</g)) {
    const name = m[2].replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim();
    // Photos and videos are recognised by name; sub-folders and documents are skipped.
    const kind = kindOfName(name);
    if (kind) files.push({ id: m[1], name, kind });
    else skipped.push({ name, reason: 'Not a photo or video' });
  }
  return opts.withSkipped ? { files, skipped } : files.slice(0, MAX_DRIVE_FILES);
}

export const kindOfName = (name) => /\.(mp4|mov|m4v)$/i.test(name) ? 'video' : /\.(jpe?g|png|heic|heif|webp)$/i.test(name) ? 'image' : null;

/**
 * Expand pasted links into files (folders listed). kinds limits what is kept
 * ('video', 'image'); a file link's kind is unknown until it is downloaded.
 * Returns { files: [{ id, name, kind|null }], skipped: [{ name, reason }] }.
 */
export async function resolveDriveLinks(links, { kinds = ['video', 'image'], max = MAX_DRIVE_FILES, ...opts } = {}) {
  const files = [], skipped = [];
  for (const raw of links) {
    const p = parseDriveLink(raw);
    if (!p) throw err(400, 'drive_link_invalid', `Not a Google Drive file or folder link: ${String(raw).slice(0, 120)}`);
    if (p.kind === 'file') files.push({ id: p.id, name: '', kind: null });
    else {
      const listed = await listFolder(p.id, { ...opts, withSkipped: true });
      skipped.push(...listed.skipped);
      for (const f of listed.files) (kinds.includes(f.kind) ? files : skipped).push(kinds.includes(f.kind) ? f : { name: f.name, reason: f.kind === 'image' ? 'Photos are not used here' : 'Videos are not used here' });
      if (!listed.files.length) throw err(400, 'drive_folder_empty', 'The Google Drive folder has no photos or videos, or it is not shared as "Anyone with the link".');
    }
  }
  if (files.length > max) skipped.push(...files.splice(max).map((f) => ({ name: f.name || f.id, reason: `Only the first ${max} files are imported` })));
  return { files, skipped };
}

const download = (id) => `https://drive.usercontent.google.com/download?id=${encodeURIComponent(id)}&export=download&confirm=t`;
// Drive's own JPEG rendering of an image: how HEIC/WEBP and very large photos
// become a JPEG Instagram accepts, without a HEIC decoder on the server.
const rendition = (id) => `https://drive.google.com/thumbnail?id=${encodeURIComponent(id)}&sz=w3000`;

/**
 * Download one public Drive file as media. Videos and JPEG/PNG photos come as
 * the original bytes (PNG transparency is kept for logos); other photos, and
 * originals over the photo size limit, come as Drive's JPEG rendering.
 */
export async function importDriveFile(userId, file, { inLibrary = false, kinds = ['video', 'image'] } = {}) {
  const label = file.name || 'a Google Drive file';
  const opts = { in_library: inLibrary, ...(file.name ? { original_name: file.name } : {}) };
  const notPublic = () => err(400, 'drive_not_public', `Could not download ${label}: share it as "Anyone with the link", and use a photo (JPG, PNG, HEIC, WEBP) or a video (MP4, MOV).`);
  let m = null;
  if (file.kind !== 'image' || /\.(jpe?g|png)$/i.test(file.name || '')) {
    try { m = await media.fromUrl(userId, download(file.id), opts); }
    catch (e) {
      const retryable = ['media_invalid_format', 'image_too_large', 'media_fetch_failed'].includes(e?.code);
      if (!retryable || file.kind === 'video') throw e?.code === 'media_invalid_format' || e?.code === 'media_fetch_failed' ? notPublic() : e;
    }
  }
  if (!m) {
    try { m = await media.fromUrl(userId, rendition(file.id), opts); }
    catch (e) { throw e?.code === 'media_invalid_format' || e?.code === 'media_fetch_failed' ? notPublic() : e; }
  }
  if (!kinds.includes(m.type)) {
    try { media.deleteMedia(m.id); } catch { /* still referenced: leave it */ }
    throw err(400, 'drive_wrong_kind', `${label} is a ${m.type === 'image' ? 'photo' : 'video'}, which is not used here.`);
  }
  return m;
}
