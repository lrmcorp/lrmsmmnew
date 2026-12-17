// Instagram Story reposts. Two sources, both looked up on the server so a
// reposted image always comes from Instagram itself, never an arbitrary URL:
//   - a customer's Story that mentions one of our accounts (arrives as a DM), and
//   - one of our own accounts' live Stories (repost it to a sister account).
// Instagram's CDN links expire with the Story, so mentions older than 24 hours
// are not offered.
import { all, one } from '../db.js';
import { err, parseJSON } from '../util.js';
import { clients, tokenOf, getAccount } from './accounts.js';
import { assertAccount, scopeSql } from './scope.js';
import { createPost } from './posts.js';
import * as media from './media.js';

const DAY = 864e5;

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
  })));
}

export async function listOwnStories(user, accountId) {
  assertAccount(user, accountId);
  const acc = getAccount(accountId);
  if (acc.platform !== 'instagram') throw err(400, 'validation_failed', 'Stories are only available for Instagram accounts.');
  return (await clients.instagram.listStories(acc.platform_user_id, tokenOf(acc))).map((s) => ({ ...s, source: { type: 'own', account_id: accountId, story_id: s.id } }));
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
  if (source?.type === 'own') {
    const s = (await listOwnStories(user, String(source.account_id || ''))).find((x) => x.id === String(source.story_id));
    if (!s?.media_url) throw err(410, 'story_expired', 'This Story is no longer live on Instagram.');
    return { url: s.media_url, from: source.account_id };
  }
  throw err(400, 'validation_failed', 'source must be a Story mention or one of your own Stories.');
}

/** Repost a Story to one or more Instagram accounts, published now. */
export async function repostStory(user, body = {}) {
  const ids = Array.isArray(body.account_ids) ? [...new Set(body.account_ids.map(String))] : [];
  if (!ids.length || ids.length > 20) throw err(400, 'validation_failed', 'Choose 1–20 Instagram accounts to repost to.');
  if (typeof body.request_id !== 'string' || !body.request_id || body.request_id.length > 100) throw err(400, 'validation_failed', 'request_id is required.');
  for (const aid of ids) {
    assertAccount(user, aid);
    if (getAccount(aid).platform !== 'instagram') throw err(400, 'validation_failed', 'Stories can only be reposted to Instagram accounts.');
  }
  const replay = one('SELECT id FROM posts WHERE created_by=? AND idempotency_key=?', user.id, 'story-repost-' + body.request_id);
  if (replay) return { post_id: replay.id, replayed: true };
  const { url } = await sourceUrl(user, body.source);
  let m;
  try { m = await media.fromUrl(user.id, url, { in_library: false, original_name: 'story-repost' }); }
  catch (e) { throw err(502, 'story_download_failed', `Instagram did not hand over the Story file (${e.message}). It may have expired; ask the customer to share it again.`); }
  const { post } = createPost(user, { content: '', media_ids: [m.id], targets: ids.map((account_id) => ({ account_id, options: { format: 'story' } })) },
    { source: 'dashboard', idempotencyKey: 'story-repost-' + body.request_id });
  return { post_id: post.id, replayed: false, media: media.publicMedia(m) };
}
