import { one, all, run, now, db, kvGet, kvSet } from '../db.js';
import { parseJSON } from '../util.js';
import sharp from 'sharp';
import { clients, tokenOf, freshToken, markExpired } from './accounts.js';
import { getMedia, mediaUrl, toPublishMedia, saveBuffer } from './media.js';
import { refreshPostStatus } from './posts.js';
import { PlatformError } from '../meta/http.js';
import { notify } from './notify.js';
import { emit } from './events.js';
import { canAccount } from './scope.js';

const MAX_ATTEMPTS = 4;
const BACKOFF_MIN = [1, 3, 10, 30];
let running = false;

function claimDue(limit = 5) {
  const stmt = db.prepare(`UPDATE post_targets SET status='publishing', locked_at=?, attempts=attempts+1
    WHERE id IN (SELECT t.id FROM post_targets t JOIN posts p ON p.id=t.post_id
                 WHERE t.status='pending' AND t.run_at <= ? AND p.removed_at IS NULL ORDER BY t.run_at LIMIT ?)
    RETURNING *`);
  return stmt.all(now(), now(), limit);
}

/** Targets stuck in 'publishing' (process crashed) go back to pending if nothing reached the platform. */
function recoverStale() {
  const cutoff = new Date(Date.now() - 20 * 60_000).toISOString();
  run("UPDATE post_targets SET status='pending', locked_at=NULL, run_at=? WHERE status='publishing' AND locked_at < ? AND platform_post_id IS NULL", now(), cutoff);
}

async function publishTarget(t) {
  const post = one('SELECT * FROM posts WHERE id=?', t.post_id);
  const acc = one('SELECT * FROM accounts WHERE id=?', t.account_id);
  const fail = (code, message) => {
    run("UPDATE post_targets SET status='failed', error_code=?, error_message=?, locked_at=NULL WHERE id=?", code, message, t.id);
  };
  try {
    if (!acc || acc.status === 'disconnected') { run("UPDATE post_targets SET status='cancelled' WHERE id=?", t.id); return; }
    if (acc.status === 'expired') return fail('account_expired', 'Account needs to be reconnected.');
    if (post.created_by) {
      const author = one('SELECT * FROM users WHERE id=?', post.created_by);
      if (!author || !canAccount(author, acc.id)) return fail('access_revoked', 'The post creator’s access to this account has been revoked.');
    }

    const token = await freshToken(acc);
    const content = t.content ?? post.content ?? '';
    const mediaIds = parseJSON(t.media_ids, null) ?? parseJSON(post.media_ids, []);
    const media = mediaIds.map((m) => toPublishMedia(getMedia(m)));
    const options = parseJSON(t.options, {});
    const onContainer = (cid) => run('UPDATE post_targets SET container_id=? WHERE id=?', cid, t.id);

    let result;
    if (acc.platform === 'instagram') {
      if (options.cover_media_id) options.cover_url = mediaUrl(getMedia(options.cover_media_id));
      // Feed photos go to Instagram as 1:1. Stories keep their 9:16 image.
      const igMedia = options.format === 'story' ? media : await Promise.all(media.map((m) => (m.kind === 'image' ? igSquare(m) : m)));
      result = await clients.instagram.publish({ igUserId: acc.platform_user_id, token, caption: content, media: igMedia, options, onContainer });
    } else if (acc.platform === 'tiktok') {
      const ready = media.every((m) => m.kind === 'image') ? await Promise.all(media.map(tiktokPhoto)) : media;
      result = await clients.tiktok.publish({ token, username: acc.username, text: content, media: ready, options, onContainer, resumeId: t.container_id });
    } else {
      const thread = (options.thread || []).map((p) => (typeof p === 'string' ? p : { text: p.text || '', media: (p.media_ids || []).map((m) => toPublishMedia(getMedia(m))) }));
      result = await clients.threads.publish({ userId: acc.platform_user_id, token, text: content, media, options: { ...options, thread }, onContainer });
    }
    run(`UPDATE post_targets SET status='published', platform_post_id=?, permalink=?, extra_post_ids=?, published_at=?, error_code=NULL, error_message=NULL, locked_at=NULL WHERE id=?`,
      result.id, result.permalink, result.extra?.length ? JSON.stringify(result.extra) : null, now(), t.id);
    console.log(`[publish] ${acc.platform} @${acc.username} OK ${result.permalink || result.id}`);
  } catch (e) {
    const pe = e instanceof PlatformError ? e : new PlatformError(e.code || 'internal_error', e.message, { transient: false });
    // TikTok: the platform reported nothing was posted, so a retry must start a new post.
    if (e.clearContainer) run('UPDATE post_targets SET container_id=NULL WHERE id=?', t.id);
    if (e.partial) {
      // Main thread post is live; a continuation failed. Don't retry (would duplicate the main post).
      run(`UPDATE post_targets SET status='published', platform_post_id=?, permalink=?, extra_post_ids=?, published_at=?, error_code='thread_partial', error_message=?, locked_at=NULL WHERE id=?`,
        e.partial.id, e.partial.permalink, JSON.stringify(e.partial.extra), now(), `Thread part ${e.details?.thread_part} failed: ${pe.message}`, t.id);
    } else if (pe.transient && t.attempts < MAX_ATTEMPTS) {
      const wait = BACKOFF_MIN[Math.min(t.attempts - 1, BACKOFF_MIN.length - 1)] * 60_000;
      run("UPDATE post_targets SET status='pending', run_at=?, error_code=?, error_message=?, locked_at=NULL WHERE id=?",
        new Date(Date.now() + wait).toISOString(), pe.code, pe.message, t.id);
      console.warn(`[publish] transient ${pe.code} on ${t.id}, retry in ${wait / 60000}m`);
    } else {
      fail(pe.code, pe.message);
      console.warn(`[publish] ${acc?.platform} @${acc?.username} ERROR ${pe.code}: ${pe.message}`);
      if (pe.code === 'account_expired' && acc) {
        markExpired(acc.id, pe.message);
        notify('account_expired', { account: acc });
      } else {
        notify('post_failed', { account: acc, post, code: pe.code, message: pe.message });
      }
    }
  } finally {
    const st = refreshPostStatus(t.post_id);
    emit('post.updated', { post_id: t.post_id, account_id: t.account_id, status: st });
  }
}

// Instagram feed photos are posted 1:1 (1080x1080). A photo that is not square
// gets a square copy once: the whole photo, centred on a blurred, softened
// version of itself, so nothing is cropped away. The upload itself is unchanged.
async function igSquare(m) {
  if (m.width && m.height && m.width === m.height) return m;
  const key = `ig-square:${m.id}`;
  const cached = kvGet(key) && one("SELECT * FROM media WHERE id=? AND status='ready'", kvGet(key));
  if (cached?.path) return toPublishMedia(cached);
  const S = 1080;
  const src = sharp(m.path).rotate();
  const back = await src.clone().resize(S, S, { fit: 'cover' }).blur(40).modulate({ brightness: 0.85 }).toBuffer();
  const front = await src.clone().resize(S, S, { fit: 'inside' }).toBuffer();
  const buf = await sharp(back).composite([{ input: front, gravity: 'centre' }]).flatten({ background: '#ffffff' }).jpeg({ quality: 92, mozjpeg: true }).toBuffer();
  const owner = one('SELECT user_id FROM media WHERE id=?', m.id)?.user_id || null;
  const copy = await saveBuffer(owner, buf, { inLibrary: false, originalName: 'instagram-square.jpg' });
  kvSet(key, copy.id);
  return toPublishMedia(getMedia(copy.id));
}

// TikTok photos must be JPEG or WebP and at most 1080p (short side <= 1080 px,
// long side <= 1920 px). Larger photos get a resized copy once; the original
// upload is never changed, and the copy is cleaned up like other unused media.
async function tiktokPhoto(m) {
  const short = Math.min(m.width || 0, m.height || 0), long = Math.max(m.width || 0, m.height || 0);
  if (m.mime === 'image/jpeg' && short <= 1080 && long <= 1920) return m;
  const key = `tiktok-photo:${m.id}`;
  const cached = kvGet(key) && one("SELECT * FROM media WHERE id=? AND status='ready'", kvGet(key));
  if (cached?.path) return toPublishMedia(cached);
  const landscape = (m.width || 0) >= (m.height || 0);
  const buf = await sharp(m.path).rotate().resize({ width: landscape ? 1920 : 1080, height: landscape ? 1080 : 1920, fit: 'inside', withoutEnlargement: true })
    .flatten({ background: '#ffffff' }).jpeg({ quality: 90, mozjpeg: true }).toBuffer();
  const owner = one('SELECT user_id FROM media WHERE id=?', m.id)?.user_id || null;
  const copy = await saveBuffer(owner, buf, { inLibrary: false, originalName: 'tiktok-photo.jpg' });
  kvSet(key, copy.id);
  return toPublishMedia(getMedia(copy.id));
}

let current = null;
let again = false;
/** Run the publisher. Concurrent callers share the in-flight run (plus one follow-up pass). */
export function runPublisherTick() {
  if (current) { again = true; return current; }
  current = (async () => {
    let n = 0;
    do { again = false; n += await tickOnce(); } while (again);
    return n;
  })().finally(() => { current = null; });
  return current;
}

async function tickOnce() {
  if (running) return 0;
  running = true;
  let n = 0;
  try {
    recoverStale();
    for (;;) {
      const batch = claimDue(5);
      if (!batch.length) break;
      n += batch.length;
      await Promise.all(batch.map(publishTarget));
    }
  } finally { running = false; }
  return n;
}

export const pendingCount = () => one("SELECT COUNT(*) n FROM post_targets WHERE status='pending' AND run_at <= ?", now()).n;
export { all };

/** Retry only the permalink lookup; never publish again to obtain a link. */
export async function refreshMissingPermalinks() {
  await refreshTikTokPostIds();
  const since = new Date(Date.now() - 7 * 864e5).toISOString();
  const targets = all(`SELECT t.* FROM post_targets t JOIN accounts a ON a.id=t.account_id
    WHERE t.status='published' AND t.permalink IS NULL AND t.platform_post_id IS NOT NULL
    AND t.published_at > ? AND a.platform='instagram' AND a.status='active' LIMIT 50`, since);
  for (const t of targets) {
    if (parseJSON(t.options, {}).format === 'story') continue;
    try {
      const acc = one('SELECT * FROM accounts WHERE id=?', t.account_id);
      const link = await clients.instagram.postPermalink(t.platform_post_id, tokenOf(acc));
      if (link) run('UPDATE post_targets SET permalink=? WHERE id=?', link, t.id);
    } catch { /* Keep the confirmed published status; retry on the next job. */ }
  }
}

// TikTok gives the public post id only after its moderation. Look it up again
// for recent TikTok posts that were published without one.
async function refreshTikTokPostIds() {
  const since = new Date(Date.now() - 7 * 864e5).toISOString();
  const targets = all(`SELECT t.* FROM post_targets t JOIN accounts a ON a.id=t.account_id
    WHERE t.status='published' AND t.permalink IS NULL AND t.container_id IS NOT NULL
    AND t.published_at > ? AND a.platform='tiktok' AND a.status='active' LIMIT 20`, since);
  for (const t of targets) {
    try {
      const acc = one('SELECT * FROM accounts WHERE id=?', t.account_id);
      const s = await clients.tiktok.postStatus(await freshToken(acc), t.container_id);
      if (!s.post_ids[0]) continue;
      const ids = parseJSON(t.media_ids, null) ?? parseJSON(one('SELECT media_ids FROM posts WHERE id=?', t.post_id)?.media_ids, []);
      const photo = ids.length > 0 && ids.every((mid) => one('SELECT kind FROM media WHERE id=?', mid)?.kind === 'image');
      run('UPDATE post_targets SET platform_post_id=?, permalink=? WHERE id=?', s.post_ids[0], clients.tiktok.permalinkFor(acc.username, s.post_ids[0], photo), t.id);
    } catch { /* Keep the published status; try again on the next job. */ }
  }
}
