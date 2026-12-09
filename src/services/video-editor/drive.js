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
export async function listFolder(id, { fetchImpl = fetch } = {}) {
  if (!ID.test(id)) throw err(400, 'drive_link_invalid', 'That Google Drive folder link is not valid.');
  let res;
  try { res = await fetchImpl(`https://drive.google.com/embeddedfolderview?id=${id}`, { redirect: 'manual', signal: AbortSignal.timeout(20_000) }); }
  catch { throw err(502, 'drive_unreachable', 'Google Drive did not respond.'); }
  if (res.status !== 200) throw err(400, 'drive_not_public', 'That Google Drive folder is not shared as "Anyone with the link".');
  const html = (await res.text()).slice(0, 2_000_000);
  const files = [];
  for (const m of html.matchAll(/id="entry-([A-Za-z0-9_-]{10,200})"[\s\S]*?class="flip-entry-title">([^<]*)</g)) {
    const name = m[2].replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim();
    // Sub-folders and non-video files are skipped; videos are recognised by name.
    if (/\.(mp4|mov|m4v)$/i.test(name)) files.push({ id: m[1], name });
  }
  return files.slice(0, MAX_DRIVE_FILES);
}

/** Expand pasted links into a list of file ids (folders listed), capped. */
export async function resolveDriveLinks(links, opts = {}) {
  const out = [];
  for (const raw of links) {
    const p = parseDriveLink(raw);
    if (!p) throw err(400, 'drive_link_invalid', `Not a Google Drive file or folder link: ${String(raw).slice(0, 120)}`);
    if (p.kind === 'file') out.push({ id: p.id, name: '' });
    else {
      const files = await listFolder(p.id, opts);
      if (!files.length) throw err(400, 'drive_folder_empty', 'The Google Drive folder has no MP4 or MOV videos, or it is not shared as "Anyone with the link".');
      out.push(...files);
    }
    if (out.length > MAX_DRIVE_FILES) break;
  }
  return out.slice(0, MAX_DRIVE_FILES);
}

/** Download one public Drive file as a (non-library) media item. */
export async function importDriveFile(userId, file) {
  const url = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(file.id)}&export=download&confirm=t`;
  try {
    const m = await media.fromUrl(userId, url, { in_library: false });
    if (m.type !== 'video' && m.kind !== 'video') throw err(400, 'drive_not_video', `Google Drive file ${file.name || file.id} is not a video.`);
    return m;
  } catch (e) {
    if (e?.code === 'media_invalid_format' || e?.code === 'media_fetch_failed') {
      throw err(400, 'drive_not_public', `Could not download ${file.name || 'a Google Drive file'}: share it as "Anyone with the link" and make sure it is an MP4 or MOV video.`);
    }
    throw e;
  }
}
