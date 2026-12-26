// Scheduling straight from an AI app (MCP), after the user approved in chat.
// Used only when the OAuth connection was granted the "schedule" permission
// (or an Owner API key). Reuses the normal post pipeline: createPost,
// updatePost, cancelPost, the same account scope, the same publisher.
import { all, one, run, id, now } from '../db.js';
import { err, parseJSON } from '../util.js';
import { assertAccount, scopeSql } from './scope.js';
import * as posts from './posts.js';
import * as media from './media.js';
import * as gdrive from './gdrive.js';
import { resolveDriveLinks, importDriveFile } from './video-editor/drive.js';

// ---------- time ----------
/** "2026-12-30 09:00" or "2026-12-30T09:00" is WIB; an ISO string with an offset is taken as is. */
export function wibToIso(input, field = 'scheduled_at') {
  const s = String(input || '').trim();
  if (!s) throw err(400, 'validation_failed', `${field} is required, e.g. "2026-12-30 09:00" (WIB).`, { field });
  const local = s.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/);
  const iso = local ? `${local[1]}T${local[2]}:${local[3]}:${local[4] || '00'}+07:00` : s;
  const d = new Date(iso);
  if (Number.isNaN(d.getTime()) || (!local && !/(Z|[+-]\d{2}:?\d{2})$/.test(s))) throw err(400, 'validation_failed', `${field} must look like "2026-12-30 09:00" (WIB) or ISO 8601 with a time zone.`, { field });
  return d.toISOString();
}
const fmtWib = (iso) => new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta' }).format(new Date(iso)) + ' WIB';

// ---------- accounts ----------
export function listAccountsForAi(user) {
  const [w, p] = scopeSql(user, 'id');
  return all(`SELECT id,platform,username,name,status,token_expires_at,brand FROM accounts WHERE ${w} ORDER BY platform,username`, ...p).map((a) => ({
    account_id: a.id, platform: a.platform, username: a.username, name: a.name || null, brand: a.brand || null, status: a.status,
    connection_expires_at: a.token_expires_at || null, connection_expires_wib: a.token_expires_at ? fmtWib(a.token_expires_at) : null,
    can_schedule: a.status === 'active',
  }));
}
function assertConnectionCovers(account, atIso) {
  if (account.status !== 'active') throw err(409, 'account_not_active', `@${account.username} is not connected (status: ${account.status}). Reconnect it in LRMsmm first.`, { account_id: account.id });
  if (account.token_expires_at && new Date(atIso) > new Date(account.token_expires_at)) {
    throw err(409, 'connection_expires_before_post', `The connection for @${account.username} ends on ${fmtWib(account.token_expires_at)}, before this post at ${fmtWib(atIso)}. Reconnect @${account.username} in LRMsmm (Companies & Accounts) to renew it, or choose an earlier time.`,
      { account_id: account.id, connection_expires_at: account.token_expires_at, scheduled_at: atIso });
  }
}

// ---------- media imports (background jobs) ----------
const running = new Map();
const publicJob = (j) => {
  const m = j.media_id ? one('SELECT * FROM media WHERE id=?', j.media_id) : null;
  return {
    import_id: j.id, status: j.status, source: j.source, name: j.name || null, error: j.error || null,
    media: m ? { media_id: m.id, type: m.kind, mime_type: m.mime, size_bytes: m.size_bytes, width: m.width, height: m.height, duration_ms: m.duration_ms, status: m.status } : null,
    created_at: j.created_at, updated_at: j.updated_at,
  };
};
async function runImport(user, jobId, work) {
  try {
    const m = await work();
    run("UPDATE media_imports SET status='ready', media_id=?, updated_at=? WHERE id=?", m.id, now(), jobId);
  } catch (e) {
    run("UPDATE media_imports SET status='failed', error=?, updated_at=? WHERE id=?", String(e.message || e).slice(0, 500), now(), jobId);
  } finally { running.delete(jobId); }
}
function startJob(user, source, name, work) {
  const jid = id('imp');
  run("INSERT INTO media_imports(id,user_id,source,name,status,created_at,updated_at) VALUES(?,?,?,?,'processing',?,?)", jid, user.id, source, name ? String(name).slice(0, 300) : null, now(), now());
  const p = runImport(user, jid, work);
  running.set(jid, p);
  return jid;
}
/** Start importing; returns one job per file. Use get_media_status to follow it. */
export async function importMedia(user, { drive_link, drive_file, url }) {
  const given = [drive_link, drive_file, url].filter(Boolean).length;
  if (given !== 1) throw err(400, 'validation_failed', 'Give exactly one of drive_link, drive_file or url.');
  if (drive_file) {
    const f = gdrive.fileFor(user, drive_file);
    return [startJob(user, 'drive_folder', f.name, () => gdrive.useFile(user, drive_file))];
  }
  if (url) return [startJob(user, 'url', null, () => media.fromUrl(user.id, url, { in_library: false }))];
  const { files } = await resolveDriveLinks([drive_link], { max: 20 });
  if (!files.length) throw err(400, 'drive_folder_empty', 'No photo or video was found at that Google Drive link.');
  return files.map((f) => startJob(user, 'drive_link', f.name, () => importDriveFile(user.id, f, { inLibrary: false })));
}
export function mediaStatus(user, ref) {
  const j = one('SELECT * FROM media_imports WHERE id=? AND user_id=?', String(ref || ''), user.id);
  if (j) return publicJob(j);
  const m = one('SELECT * FROM media WHERE id=?', String(ref || ''));
  if (!m || (m.user_id && m.user_id !== user.id && user.role !== 'owner')) throw err(404, 'not_found', 'No import or media with that id.');
  return { import_id: null, status: m.status === 'ready' ? 'ready' : 'processing', error: null, media: { media_id: m.id, type: m.kind, mime_type: m.mime, size_bytes: m.size_bytes, width: m.width, height: m.height, duration_ms: m.duration_ms, status: m.status } };
}
/** For tests: wait until imports finish. */
export const settleImports = () => Promise.allSettled([...running.values()]);

// ---------- media checks per post type ----------
function mediaRows(user, ids) {
  if (!Array.isArray(ids) || !ids.length) throw err(400, 'media_required', 'media_ids is required (from import_media / get_media_status).');
  return ids.map((mid) => {
    const m = one('SELECT * FROM media WHERE id=?', mid);
    if (!m || (m.user_id && m.user_id !== user.id && user.role !== 'owner')) throw err(404, 'not_found', `Media ${mid} not found. Use the media_id from get_media_status.`);
    if (m.status !== 'ready') throw err(409, 'media_not_ready', `Media ${mid} is still processing.`);
    return m;
  });
}
function checkMedia(type, rows) {
  const warnings = [];
  const isVid = (m) => m.kind === 'video';
  if (type === 'feed') {
    if (rows.length > 10) throw err(400, 'too_many_media', 'A feed post has 1–10 photos (more than one makes a carousel).');
    if (rows.length === 1 && isVid(rows[0])) throw err(400, 'validation_failed', 'One video is a Reel: use type "reel".');
  } else {
    if (rows.length !== 1) throw err(400, 'too_many_media', `A ${type} has exactly one ${type === 'reel' ? 'video' : 'photo or video'}.`);
    const m = rows[0];
    if (type === 'reel' && !isVid(m)) throw err(400, 'validation_failed', 'A Reel needs a video.');
    if (isVid(m)) {
      if (m.mime !== 'video/mp4') throw err(400, 'media_invalid_format', `${type === 'reel' ? 'Reel' : 'Story'} videos must be MP4 (this one is ${m.mime}).`);
      if (!(m.width && m.height && m.height > m.width && Math.abs(m.width / m.height - 9 / 16) < 0.02)) throw err(400, 'media_invalid_format', `${type === 'reel' ? 'Reel' : 'Story'} videos must be vertical 9:16, ideally 1080×1920 (this one is ${m.width || '?'}×${m.height || '?'}).`);
      if (m.width !== 1080 || m.height !== 1920) warnings.push(`Video is ${m.width}×${m.height}; 1080×1920 is recommended.`);
      const s = (m.duration_ms || 0) / 1000;
      if (type === 'story' && m.duration_ms != null && (s < 3 || s > 60)) throw err(400, 'media_invalid_format', 'Story videos must be 3–60 seconds long.');
      if (type === 'reel' && m.duration_ms != null && (s < 3 || s > 900)) throw err(400, 'media_invalid_format', 'Reels must be 3 seconds to 15 minutes long.');
    }
  }
  return warnings;
}

// ---------- schedule / list / update / cancel ----------
const TYPES = ['feed', 'reel', 'story'];
function targetOptions(type) { return type === 'story' ? { format: 'story' } : type === 'reel' ? { format: 'feed', share_to_feed: true } : { format: 'feed' }; }
function instagramAccounts(user, ids) {
  if (!Array.isArray(ids) || !ids.length || ids.length > 20 || new Set(ids).size !== ids.length) throw err(400, 'validation_failed', 'account_ids: 1–20 unique Instagram account ids from list_accounts.');
  return ids.map((aid) => {
    assertAccount(user, aid);
    const a = one('SELECT * FROM accounts WHERE id=?', aid);
    if (!a || a.platform !== 'instagram') throw err(400, 'validation_failed', `${aid} is not an Instagram account.`);
    return a;
  });
}
export function postView(p) {
  const pp = posts.publicPost(typeof p === 'string' ? posts.getPost(p) : p);
  const story = pp.targets.every((t) => t.options?.format === 'story');
  const reel = !story && pp.media.length === 1 && pp.media[0]?.type === 'video';
  return {
    post_id: pp.id, status: pp.status, type: story ? 'story' : reel ? 'reel' : 'feed', caption: pp.content,
    scheduled_at: pp.scheduled_at, scheduled_wib: pp.scheduled_at ? fmtWib(pp.scheduled_at) : null,
    accounts: pp.targets.map((t) => ({ account_id: t.account_id, username: t.username, status: t.status, permalink: t.permalink || null, error: t.error_message || null })),
    media: pp.media.map((m) => ({ media_id: m.id, type: m.type, width: m.width, height: m.height })),
  };
}
export function schedulePost(user, a) {
  if (typeof a.idempotency_key !== 'string' || !/^[\w.:-]{8,100}$/.test(a.idempotency_key)) throw err(400, 'validation_failed', 'idempotency_key is required: 8–100 letters, digits, ".", ":", "_" or "-". Reuse the same key when retrying.');
  if (!TYPES.includes(a.type)) throw err(400, 'validation_failed', 'type must be feed, reel or story.');
  const at = wibToIso(a.scheduled_at);
  if (new Date(at).getTime() < Date.now() + 60_000) throw err(400, 'validation_failed', `scheduled_at (${fmtWib(at)}) must be in the future.`);
  const accts = instagramAccounts(user, a.account_ids);
  for (const acc of accts) assertConnectionCovers(acc, at);
  const rows = mediaRows(user, a.media_ids);
  const warnings = checkMedia(a.type, rows);
  const caption = a.type === 'story' ? '' : String(a.caption || '');
  if (a.type === 'story' && a.caption) warnings.push('Stories have no caption; the caption was not used.');
  const { post, replayed } = posts.createPost(user, {
    content: caption, media_ids: rows.map((m) => m.id), scheduled_at: at,
    targets: accts.map((acc) => ({ account_id: acc.id, options: targetOptions(a.type) })),
  }, { idempotencyKey: `mcp:${a.idempotency_key}`, source: 'mcp' });
  return { replayed, post: postView(post.id), ...(warnings.length ? { warnings } : {}) };
}
export function listScheduled(user, { account_id, from, to, include_published = false }) {
  const fromIso = wibToIso(from && /^\d{4}-\d{2}-\d{2}$/.test(from) ? `${from} 00:00` : from || new Date().toISOString(), 'from');
  const toIso = wibToIso(to && /^\d{4}-\d{2}-\d{2}$/.test(to) ? `${to} 23:59` : to || new Date(Date.now() + 31 * 864e5).toISOString(), 'to');
  if (account_id) assertAccount(user, account_id);
  let list = posts.calendar(fromIso, toIso, user);
  if (account_id) list = list.filter((p) => p.targets.some((t) => t.account_id === account_id));
  if (!include_published) list = list.filter((p) => ['scheduled', 'publishing', 'failed', 'partial'].includes(p.status));
  return { from: fromIso, to: toIso, count: list.length, posts: list.slice(0, 200).map((p) => postView(p.id)) };
}
export function updateScheduled(user, postId, a) {
  const p = posts.getPost(postId);
  const patch = {};
  const currentTargets = all("SELECT * FROM post_targets WHERE post_id=? AND status='pending'", p.id);
  const story = currentTargets.length && currentTargets.every((t) => parseJSON(t.options, {}).format === 'story');
  if (a.caption !== undefined) { if (story) throw err(400, 'validation_failed', 'Stories have no caption.'); patch.content = String(a.caption); }
  const at = a.scheduled_at !== undefined ? wibToIso(a.scheduled_at) : p.scheduled_at;
  if (a.scheduled_at !== undefined) {
    if (new Date(at).getTime() < Date.now() + 60_000) throw err(400, 'validation_failed', 'scheduled_at must be in the future.');
    patch.scheduled_at = at;
  }
  if (a.media_ids !== undefined) {
    const rows = mediaRows(user, a.media_ids);
    const type = story ? 'story' : rows.length === 1 && rows[0].kind === 'video' ? 'reel' : 'feed';
    checkMedia(type, rows);
    patch.media_ids = rows.map((m) => m.id);
  }
  for (const t of currentTargets) assertConnectionCovers(one('SELECT * FROM accounts WHERE id=?', t.account_id), at);
  if (!Object.keys(patch).length) throw err(400, 'validation_failed', 'Nothing to change: give caption, media_ids or scheduled_at.');
  posts.updatePost(p.id, patch, user);
  return postView(p.id);
}
export function cancelScheduled(postId) { posts.cancelPost(postId); return postView(postId); }
