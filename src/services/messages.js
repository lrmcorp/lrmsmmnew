// Direct messages inbox (Instagram). Threads has no messaging API.
import { one, all, run, id, now, kvGet, kvSet } from '../db.js';
import { withSignature } from './signature.js';
import { logReply } from './reply-log.js';
import { recordLearning } from './lorium.js';
import { err, parseJSON } from '../util.js';
import { clients, tokenOf, markExpired, getAccount } from './accounts.js';
import { assertAccount, scopeSql } from './scope.js';
import { emit } from './events.js';
import { config } from '../config.js';

export const MESSAGING_PLATFORMS = ['instagram'];
const WINDOW_MS = 24 * 3600_000;
// Meta's Human Agent tag lets a person (never automation) answer up to 7 days
// after the customer's last message. Every reply here is typed by staff.
const AGENT_MS = 7 * 24 * 3600_000;
const sinceInbound = (c) => (c.last_inbound_at ? Date.now() - new Date(c.last_inbound_at) : Infinity);
// The two-minute tick stays shallow: it only has to notice what is new, and a
// deep walk every two minutes would burn the account's rate limit for nothing.
// History is fetched once per account by a backfill, and again only on request.
const SHALLOW = { conversations: { limit: 25, maxPages: 1 }, messages: { limit: 25, maxPages: 1 } };
const DEEP = {
  conversations: { limit: Number(config.dmBackfill?.conversationLimit || 50), maxPages: Number(config.dmBackfill?.conversationPages || 4) },
  messages: { limit: Number(config.dmBackfill?.messageLimit || 50), maxPages: Number(config.dmBackfill?.messagePages || 4) },
};
const backfillKey = (accountId) => `messages-backfill:${accountId}`;
export const backfilled = (accountId) => !!kvGet(backfillKey(accountId));

function upsertConversation(acc, c) {
  const peer = c.participants.find((p) => p.id !== acc.platform_user_id && p.username?.toLowerCase() !== acc.username?.toLowerCase()) || c.participants[0] || {};
  let row = one('SELECT * FROM conversations WHERE account_id=? AND platform_conversation_id=?', acc.id, c.id);
  if (!row) {
    const cid = id('cv');
    run('INSERT INTO conversations(id,account_id,platform,platform_conversation_id,participant_id,participant_username,participant_name) VALUES(?,?,?,?,?,?,?)',
      cid, acc.id, acc.platform, c.id, peer.id || null, peer.username || null, peer.name || null);
    row = one('SELECT * FROM conversations WHERE id=?', cid);
    row._new = true;
  } else if (peer.username && peer.username !== row.participant_username) {
    run('UPDATE conversations SET participant_username=?, participant_id=COALESCE(participant_id, ?) WHERE id=?', peer.username, peer.id, row.id);
  }
  return row;
}

function storeMessages(acc, conv, msgs) {
  let newInbound = 0;
  for (const m of msgs) {
    const dir = m.from_id === acc.platform_user_id || (m.from_username && m.from_username.toLowerCase() === acc.username?.toLowerCase()) ? 'out' : 'in';
    const r = run('INSERT OR IGNORE INTO messages(id,conversation_id,platform_message_id,direction,text,attachments,sent_at) VALUES(?,?,?,?,?,?,?)',
      id('msg'), conv.id, m.id, dir, m.text || '', m.attachments?.length ? JSON.stringify(m.attachments) : null, m.created_time || now());
    if (r.changes && dir === 'in') newInbound++;
  }
  refreshConversation(conv.id);
  if (newInbound) {
    run("UPDATE conversations SET status='open' WHERE id=? AND last_direction='in'", conv.id);
    emit('message.new', { account_id: acc.id, conversation_id: conv.id, count: newInbound });
  }
  return newInbound;
}

function refreshConversation(convId) {
  const last = one('SELECT * FROM messages WHERE conversation_id=? ORDER BY sent_at DESC, rowid DESC LIMIT 1', convId);
  const lastIn = one("SELECT sent_at FROM messages WHERE conversation_id=? AND direction='in' ORDER BY sent_at DESC LIMIT 1", convId);
  if (!last) return;
  run('UPDATE conversations SET last_message_at=?, last_message_text=?, last_direction=?, last_inbound_at=?, updated_at=? WHERE id=?',
    last.sent_at, (last.text || (last.attachments ? "[attachment]" : '')).slice(0, 300), last.direction, lastIn?.sent_at || null, now(), convId);
}

function syncErrorMessage(code) {
  if (code === 'invalid_response') return "Instagram returned an invalid conversation or message list. Synchronization has not succeeded.";
  if (code === 'permission_missing') return "DM permission has not been granted. Reconnect Instagram and allow instagram_business_manage_messages. In Instagram enable Messages > Connected tools > Allow access to messages.";
  if (code === 'account_expired') return "Instagram token has expired. Reconnect this account.";
  if (code === 'rate_limited') return "Instagram request limit reached. Wait and try again.";
  return "Instagram could not synchronize DMs. Check messaging permissions and the account connection, then try again.";
}

// An empty list is not an error, so Meta returns one in cases that look like
// success. The costly one to diagnose is an app still in Development mode: the
// Graph call succeeds and returns no conversations at all, rather than refusing,
// because only people holding a role on the app are visible. That was named last
// here and cost three rounds of diagnosis on a live account, so it is named
// first now.
function emptyAdvice(found, stored) {
  return `Meta returned ${found} conversations; ${stored} messages saved. This is a successful call that returned nothing, not a refusal. If Instagram has recent DMs, the usual cause is the Meta app still being in Development mode, where only people with a role on the app are returned: complete App Review and switch the app to Live. Otherwise check Connected tools > Allow access to messages for this account. Note that Meta never returns Requests-folder conversations inactive for more than 30 days.`;
}

export function messageSyncStatus(user) {
  const [where, params] = scopeSql(user, 'id');
  return all(`SELECT id, username, status FROM accounts WHERE platform='instagram' AND status!='disconnected' AND ${where}`, ...params).map(a => ({
    account_id: a.id, username: a.username,
    ...parseJSON(kvGet(`messages-sync:${a.id}`), { status: 'never', last_attempt: null, last_success: null }),
    ...(a.status !== 'active' ? { status: 'error', code: 'account_expired', message: syncErrorMessage('account_expired') } : {}),
  }));
}

export async function syncAccountMessages(acc, { onlyConversationIds, throwOnError = false, deep = false } = {}) {
  if (!MESSAGING_PLATFORMS.includes(acc.platform) || acc.status !== 'active') return 0;
  const ig = clients.instagram;
  // An account that has never been walked gets its history once, automatically.
  const firstPass = deep || !backfilled(acc.id);
  const depth = firstPass ? DEEP : SHALLOW;
  let n = 0;
  let fetched = 0;
  const previous = parseJSON(kvGet(`messages-sync:${acc.id}`), {});
  const attempted = now();
  try {
    const token = tokenOf(acc);
    const convs = await ig.listConversations(acc.platform_user_id, token, depth.conversations);
    for (const c of convs) {
      if (onlyConversationIds && !onlyConversationIds.includes(c.id)) continue;
      const row = upsertConversation(acc, c);
      // On a history pass every conversation is walked: the whole point is to
      // reach messages older than the newest one already stored.
      if (!firstPass && !row._new && row.last_message_at && c.updated_time && new Date(c.updated_time) <= new Date(row.last_message_at)) continue;
      const messages = await ig.conversationMessages(c.id, token, depth.messages);
      fetched += messages.length;
      n += storeMessages(acc, row, messages);
    }
    if (firstPass) kvSet(backfillKey(acc.id), JSON.stringify({ at: now(), conversations: convs.length, messages_fetched: fetched }));
    const stored = one('SELECT COUNT(*) n FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE c.account_id=?', acc.id).n;
    const empty = !convs.length || (!fetched && !stored);
    kvSet(`messages-sync:${acc.id}`, JSON.stringify({
      status: empty ? 'empty' : 'ok', last_attempt: attempted, last_success: now(), new_messages: n, history_pass: firstPass,
      conversations_found: convs.length, messages_fetched: fetched, messages_stored: stored,
      ...(empty ? { message: emptyAdvice(convs.length, stored) } : {}),
    }));
  } catch (e) {
    if (e.code === 'account_expired') markExpired(acc.id, syncErrorMessage('account_expired'));
    const code = ['permission_missing', 'account_expired', 'rate_limited', 'invalid_response'].includes(e.code) ? e.code : 'platform_error';
    const metaCode = Number(e.raw?.code);
    const message = syncErrorMessage(code) + (Number.isInteger(metaCode) && metaCode > 0 ? ` (Meta code ${metaCode})` : '');
    kvSet(`messages-sync:${acc.id}`, JSON.stringify({ status: 'error', code, message, last_attempt: attempted, last_success: previous.last_success || null, new_messages: n }));
    console.warn(`[messages] @${acc.username}: ${code}`);
    if (throwOnError) throw err(422, code, message, { account_id: acc.id, new_messages: n });
  }
  return n;
}

export async function syncUserMessages(user, accountId, { deep = false } = {}) {
  if (accountId !== undefined && (typeof accountId !== 'string' || !accountId.trim())) throw err(400, 'validation_failed', "account_id must be an Instagram account ID.");
  if (accountId) assertAccount(user, accountId);
  const [where, params] = scopeSql(user, 'id');
  const rows = all(`SELECT * FROM accounts WHERE platform='instagram' AND status!='disconnected' AND ${where}${accountId ? ' AND id=?' : ''}`, ...params, ...(accountId ? [accountId] : []));
  let n = 0, synced = 0;
  const errors = [];
  for (const account of rows) {
    if (account.status !== 'active') {
      errors.push({ account_id: account.id, username: account.username, code: 'account_expired', message: syncErrorMessage('account_expired') });
      continue;
    }
    try { n += await syncAccountMessages(account, { throwOnError: true, deep }); synced++; }
    catch (error) {
      n += error.details?.new_messages || 0;
      errors.push({ account_id: account.id, username: account.username, code: error.code, message: error.message });
    }
  }
  return { new_messages: n, synced_accounts: synced, errors, accounts: messageSyncStatus(user).filter(a => !accountId || a.account_id === accountId) };
}

export async function syncAllMessages() {
  let n = 0;
  for (const a of all("SELECT * FROM accounts WHERE status='active' AND platform IN ('instagram')")) n += await syncAccountMessages(a);
  return n;
}

const minutesSince = (iso) => (iso ? Math.floor((Date.now() - new Date(iso)) / 60000) : null);

export function publicConversation(c) {
  const a = one('SELECT username, platform FROM accounts WHERE id=?', c.account_id);
  const waiting = c.status === 'open' && c.last_direction === 'in';
  return {
    id: c.id, account_id: c.account_id, account_username: a?.username, platform: c.platform,
    participant: { id: c.participant_id, username: c.participant_username, name: c.participant_name },
    last_message: { text: c.last_message_text, at: c.last_message_at, direction: c.last_direction },
    status: c.status, needs_reply: waiting,
    waiting_minutes: waiting ? minutesSince(c.last_inbound_at) : null,
    can_reply: sinceInbound(c) < AGENT_MS,
    // 'standard' inside 24 hours, 'human_agent' from 24 hours to 7 days.
    reply_mode: sinceInbound(c) < WINDOW_MS ? 'standard' : sinceInbound(c) < AGENT_MS ? 'human_agent' : null,
    reply_window_ends_at: c.last_inbound_at ? new Date(new Date(c.last_inbound_at).getTime() + (sinceInbound(c) < WINDOW_MS ? WINDOW_MS : AGENT_MS)).toISOString() : null,
  };
}

export function listConversations(user, { account_id, filter = 'needs_reply', limit = 50 } = {}) {
  limit = Math.min(Math.max(Number(limit) || 50, 1), 100);
  const [w, p] = scopeSql(user, 'account_id');
  const where = [w]; const params = [...p];
  if (account_id) { assertAccount(user, account_id); where.push('account_id=?'); params.push(account_id); }
  if (filter === 'needs_reply') where.push("status='open' AND last_direction='in'");
  else if (filter === 'done') where.push("status='done'");
  where.push('last_message_at IS NOT NULL');
  return { data: all(`SELECT * FROM conversations WHERE ${where.join(' AND ')} ORDER BY last_message_at DESC LIMIT ?`, ...params, limit).map(publicConversation) };
}

function getConv(user, convId) {
  const c = one('SELECT * FROM conversations WHERE id=?', convId);
  if (!c) throw err(404, 'not_found', `Conversation ${convId} not found`);
  assertAccount(user, c.account_id);
  return c;
}

export function getConversation(user, convId, { limit = 100 } = {}) {
  const c = getConv(user, convId);
  const msgs = all('SELECT m.*, u.email AS sent_by_email, u.name AS sent_by_name FROM messages m LEFT JOIN users u ON u.id=m.sent_by WHERE conversation_id=? ORDER BY sent_at DESC, m.rowid DESC LIMIT ?', c.id, Math.min(Number(limit) || 100, 200)).reverse();
  return {
    ...publicConversation(c),
    messages: msgs.map((m) => ({ id: m.id, direction: m.direction, text: m.text, attachments: parseJSON(m.attachments, []), sent_at: m.sent_at, sent_by: m.sent_by ? (m.sent_by_name || m.sent_by_email) : null })),
  };
}

export async function sendMessage(user, convId, text, { aiDraft = false, aiDraftText = null, channel = 'api' } = {}) {
  text = String(text || '').trim();
  if (!text) throw err(400, 'validation_failed', "Message must not be empty.");
  const typed = text;
  if (aiDraftText) aiDraft = true;
  // Every reply carries the sender's signature ("- R.L - Daily Dose").
  const member = one('SELECT id, name, email, branch FROM users WHERE id=?', user.id) || user;
  text = withSignature(text, member);
  if ([...text].length > 1000) throw err(400, 'validation_failed', "Instagram messages must not exceed 1,000 characters, including your signature.");
  const c = getConv(user, convId);
  const acc = getAccount(c.account_id);
  if (acc.status !== 'active') throw err(422, 'account_expired', `Account @${acc.username} needs to be reconnected`, { account_id: acc.id });
  const since = sinceInbound(c);
  if (since >= AGENT_MS) {
    throw err(422, 'messaging_window_closed', "Instagram only allows replies within 7 days of the customer's last message. Reply directly in the Instagram app.", { conversation_id: c.id });
  }
  const humanAgent = since >= WINDOW_MS;
  // Meta's Human Agent tag is for a person typing; AI connectors and API keys
  // keep to the standard 24-hour window.
  if (humanAgent && channel !== 'dashboard') {
    throw err(422, 'messaging_window_closed', "Over 24 hours since the customer's last message: only a person replying in the LRMsmm dashboard can answer now.", { conversation_id: c.id });
  }
  let r;
  try { r = await clients.instagram.sendMessage(acc.platform_user_id, c.participant_id, text, tokenOf(acc), { humanAgent }); }
  catch (e) {
    if (e.code === 'account_expired') { markExpired(acc.id, e.message); throw err(422, 'account_expired', `Account @${acc.username} needs to be reconnected`); }
    // After 24 hours the reply goes out with Meta's Human Agent tag, which Meta
    // must enable for the app (App Review: Human Agent).
    if (humanAgent && (e.code === 'messaging_window_closed' || e.code === 'permission_missing' || /tag|human.?agent/i.test(e.message || ''))) {
      console.warn('[messages] human agent reply refused:', e.code, e.message);
      throw err(422, 'human_agent_unavailable', `Meta refused a reply after 24 hours (${e.message}). Replies between 24 hours and 7 days need Meta's Human Agent feature, which must be approved in App Review. Until then, reply from the Instagram app.`, { conversation_id: c.id });
    }
    if (e.code === 'messaging_window_closed') throw err(422, 'messaging_window_closed', "Instagram's reply window has closed. Reply directly in the Instagram app.");
    if (e.code === 'permission_missing') throw err(422, 'permission_missing', `Instagram messaging permission has not been granted: ${e.message}`);
    throw err(502, 'platform_error', e.message);
  }
  // Response time runs from the first customer message after our last reply.
  const lastOut = one("SELECT sent_at FROM messages WHERE conversation_id=? AND direction='out' ORDER BY sent_at DESC LIMIT 1", c.id)?.sent_at;
  // A follow-up with no new customer message in between ends no wait: it is
  // logged without a response time and earns no KPI points.
  const waiting = one(`SELECT MIN(sent_at) t FROM messages WHERE conversation_id=? AND direction='in'${lastOut ? ' AND sent_at > ?' : ''}`, ...[c.id, ...(lastOut ? [lastOut] : [])])?.t || null;
  run('INSERT OR IGNORE INTO messages(id,conversation_id,platform_message_id,direction,text,sent_at,sent_by) VALUES(?,?,?,?,?,?,?)', id('msg'), c.id, r.id, 'out', text, now(), user.id);
  logReply({ kind: 'dm', accountId: acc.id, user: member, customer: c.participant_username, sourceId: c.id, inboundAt: waiting, text, aiDraft, channel });
  // Learning: what the customer wrote, what staff sent, and the AI draft if any.
  if (waiting) {
    const asked = all("SELECT text FROM messages WHERE conversation_id=? AND direction='in' AND sent_at >= ? ORDER BY sent_at", c.id, waiting).map((m) => m.text).filter(Boolean).join('\n');
    recordLearning({ accountId: acc.id, kind: 'dm', customerText: asked, aiDraft: aiDraftText, finalText: typed, userId: user.id });
  }
  refreshConversation(c.id);
  emit('message.sent', { account_id: acc.id, conversation_id: c.id });
  return getConversation(user, c.id);
}

export function setConversationStatus(user, convId, status) {
  if (!['open', 'done'].includes(status)) throw err(400, 'validation_failed', "status must be open or done.");
  const c = getConv(user, convId);
  run('UPDATE conversations SET status=? WHERE id=?', status, c.id);
  emit('message.status', { account_id: c.account_id, conversation_id: c.id });
  return publicConversation(one('SELECT * FROM conversations WHERE id=?', c.id));
}

/** Conversations waiting for a reply longer than N seconds (default 5 minutes). */
export function unrepliedSummary(user, olderThanSec = config.unrepliedAlertSeconds) {
  const [w, p] = scopeSql(user, 'account_id');
  const cutoff = new Date(Date.now() - olderThanSec * 1000).toISOString();
  const rows = all(`SELECT * FROM conversations WHERE ${w} AND status='open' AND last_direction='in' AND last_inbound_at < ? ORDER BY last_inbound_at`, ...p, cutoff);
  const total = one(`SELECT COUNT(*) n FROM conversations WHERE ${w} AND status='open' AND last_direction='in'`, ...p).n;
  return { overdue: rows.length, waiting: total, threshold_seconds: olderThanSec, oldest: rows[0] ? publicConversation(rows[0]) : null };
}
