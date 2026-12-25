// Instagram Story reposts: a customer's Story that mentions one of our
// accounts (it arrives as a DM) is reposted to that same account only, never
// to another account. The file is looked up on the server, so a repost always
// comes from Instagram itself, never an arbitrary URL. Instagram's CDN links
// expire with the Story, so mentions older than 24 hours are not offered.
import { all, one, kvGet, kvSet } from '../db.js';
import { err, parseJSON } from '../util.js';
import { getAccount } from './accounts.js';
import { assertAccount, scopeSql } from './scope.js';
import { createPost } from './posts.js';
import * as media from './media.js';

const DAY = 864e5;
// One repost per customer Story mention, whoever presses the button.
const srcKey = (source) => `story-repost-src:${String(source?.message_id || '')}:${Number(source?.index) || 0}`;
function existingRepost(source) {
  const postId = kvGet(srcKey(source));
  const p = postId && one('SELECT id, status FROM posts WHERE id=?', postId);
  return p && !['cancelled', 'failed'].includes(p.status) ? p.id : null;
}

export function listMentions(user, { account_id } = {}) {
  if (account_id) assertAccount(user, account_id);
  const [w, p] = scopeSql(user, 'c.account_id');
  const since = new Date(Date.now() - DAY).toISOString();
  const rows = all(`SELECT m.id, m.attachments, m.sent_at, c.account_id, c.participant_username AS customer, a.username AS account_username
    FROM messages m JOIN conversations c ON c.id=m.conversation_id JOIN accounts a ON a.id=c.account_id
    WHERE ${w} ${account_id ? 'AND c.account_id=?' : ''} AND m.direction='in' AND m.sent_at > ? AND m.attachments LIKE '%story_mention%'
    ORDER BY m.sent_at DESC LIMIT 100`, ...p, ...(account_id ? [account_id] : []), since);
  return rows.flatMap((r) => parseJSON(r.attachments, []).filter((a) => a.type === 'story_mention' && a.url).map((a, i) => ({
    source: { type: 'mention', message_id: r.id, index: i },
    account_id: r.account_id, account_username: r.account_username, customer: r.customer,
    url: a.url, received_at: r.sent_at, expires_at: new Date(Date.parse(r.sent_at) + DAY).toISOString(),
    reposted_post_id: existingRepost({ message_id: r.id, index: i }),
  })));
}

async function sourceUrl(user, source) {
  if (source?.type === 'mention') {
    const m = one(`SELECT m.attachments, m.sent_at, c.account_id FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE m.id=?`, String(source.message_id || ''));
    if (!m) throw err(404, 'not_found', 'Story mention not found.');
    assertAccount(user, m.account_id);
    if (Date.parse(m.sent_at) < Date.now() - DAY) throw err(410, 'story_expired', 'This Story is older than 24 hours and can no longer be reposted.');
    const a = parseJSON(m.attachments, []).filter((x) => x.type === 'story_mention')[Number(source.index) || 0];
    if (!a?.url) throw err(404, 'not_found', 'Story mention not found.');
    return { url: a.url, from: m.account_id };
  }
  throw err(400, 'validation_failed', 'source must be a customer Story mention.');
}

/** Repost a customer's Story mention to the account it mentions, published now. */
export async function repostStory(user, body = {}) {
  if (typeof body.request_id !== 'string' || !body.request_id || body.request_id.length > 100) throw err(400, 'validation_failed', 'request_id is required.');
  const replay = one('SELECT id FROM posts WHERE created_by=? AND idempotency_key=?', user.id, 'story-repost-' + body.request_id);
  if (replay) {
    // A replayed request_id must carry the same Story it was first used for.
    if (kvGet(`story-repost-req:${replay.id}`) !== srcKey(body.source)) throw err(409, 'idempotency_conflict', 'This request_id was already used for another Story.');
    return { post_id: replay.id, replayed: true };
  }
  const { url, from } = await sourceUrl(user, body.source);
  // The target is always the mentioned account; any other account is refused.
  const asked = Array.isArray(body.account_ids) ? [...new Set(body.account_ids.map(String))] : [];
  if (asked.some((id) => id !== from)) throw err(400, 'repost_other_account', "A customer's Story can only be reposted to the account it mentions.");
  const already = existingRepost(body.source);
  if (already) throw err(409, 'already_reposted', 'This Story has already been reposted.', { post_id: already });
  if (getAccount(from).platform !== 'instagram') throw err(400, 'validation_failed', 'Stories can only be reposted to Instagram accounts.');
  let m;
  try { m = await media.fromUrl(user.id, url, { in_library: false, original_name: 'story-repost' }); }
  catch (e) {
    // 422, not 502: a proxy in front of the app may replace 502 bodies, which
    // hid this message behind "HTTP 502 without a valid JSON response".
    console.warn('[stories] repost download failed:', e.code || '', e.message);
    throw err(422, 'story_download_failed', `Instagram did not hand over the Story file (${e.message}). It may have expired; ask the customer to share it again.`);
  }
  const { post } = createPost(user, { content: '', media_ids: [m.id], targets: [{ account_id: from, options: { format: 'story' } }] },
    { source: 'dashboard', idempotencyKey: 'story-repost-' + body.request_id });
  kvSet(srcKey(body.source), post.id);
  kvSet(`story-repost-req:${post.id}`, srcKey(body.source));
  return { post_id: post.id, account_id: from, replayed: false, media: media.publicMedia(m) };
}
