import { one, all, run, id, now, kvGet, kvSet } from '../db.js';
import { encrypt, decrypt, err, randomToken } from '../util.js';
import { config } from '../config.js';
import * as ig from '../meta/instagram.js';
import * as th from '../meta/threads.js';
import * as tt from '../meta/tiktok.js';
import { refreshPostStatus } from './posts.js';
import { scopeSql, assignAccount } from './scope.js';

export const clients = { instagram: ig, threads: th, tiktok: tt };
export const PLATFORM_NAMES = { instagram: 'Instagram', threads: 'Threads', tiktok: 'TikTok' };
export const PLATFORMS = Object.keys(clients);

export const redirectUri = (platform) => `${config.publicUrl}/connect/${platform}/callback`;

export function publicAccount(a) {
  if (!a) return null;
  return {
    id: a.id, platform: a.platform, platform_user_id: a.platform_user_id, username: a.username, name: a.name,
    brand: a.brand || null,
    company_id: a.company_id || null, company_name: a.company_id ? one('SELECT name FROM companies WHERE id=?', a.company_id)?.name || null : null,
    avatar_url: a.avatar_url, status: a.status, last_error: a.last_error, followers_count: a.followers_count,
    token_expires_at: a.token_expires_at, created_at: a.created_at,
  };
}

export function listAccounts(user) {
  const [w, p] = user ? scopeSql(user, 'id') : ['1=1', []];
  return all(`SELECT * FROM accounts WHERE status != 'disconnected' AND ${w} ORDER BY platform, username`, ...p).map(publicAccount);
}

export function getAccount(accountId) {
  const a = one("SELECT * FROM accounts WHERE id=? AND status != 'disconnected'", accountId);
  if (!a) throw err(404, 'not_found', `Account ${accountId} not found`, { account_id: accountId });
  return a;
}
export const tokenOf = (a) => decrypt(a.token_enc);

// TikTok access tokens last 2 hours. Refresh shortly before expiry; refresh
// tokens rotate, so two refreshes must never run at once for one account.
const refreshing = new Map();
export async function freshToken(a) {
  if (a.platform !== 'tiktok') return tokenOf(a);
  const cur = one('SELECT * FROM accounts WHERE id=?', a.id) || a;
  if (cur.access_expires_at && Date.parse(cur.access_expires_at) - Date.now() > 5 * 60_000) return tokenOf(cur);
  if (refreshing.has(a.id)) return refreshing.get(a.id);
  const job = (async () => {
    if (!cur.refresh_token_enc) { markExpired(a.id, 'TikTok needs to be reconnected.'); throw err(422, 'account_expired', `Account @${cur.username} needs to be reconnected`, { account_id: a.id }); }
    try {
      const r = await tt.refreshWith(decrypt(cur.refresh_token_enc));
      run('UPDATE accounts SET token_enc=?, refresh_token_enc=?, access_expires_at=?, token_expires_at=?, token_issued_at=?, updated_at=? WHERE id=?',
        encrypt(r.accessToken), encrypt(r.refreshToken || decrypt(cur.refresh_token_enc)), new Date(Date.now() + (r.expiresIn || 7200) * 1000).toISOString(),
        r.refreshExpiresIn ? new Date(Date.now() + r.refreshExpiresIn * 1000).toISOString() : cur.token_expires_at, now(), now(), a.id);
      return r.accessToken;
    } catch (e) {
      if (e.code === 'account_expired') markExpired(a.id, e.message);
      throw e;
    }
  })().finally(() => refreshing.delete(a.id));
  refreshing.set(a.id, job);
  return job;
}

export async function refreshAccountProfile(accountId) {
  const account = getAccount(accountId);
  const profile = await clients[account.platform].me(await freshToken(account));
  if (profile.platformUserId !== account.platform_user_id) throw err(422, 'profile_mismatch', "Profile does not match. Reconnect the account.");
  run('UPDATE accounts SET username=COALESCE(?,username),name=COALESCE(?,name),avatar_url=COALESCE(?,avatar_url),followers_count=COALESCE(?,followers_count),updated_at=? WHERE id=?',
    profile.username ?? null, profile.name ?? null, profile.avatarUrl ?? null, profile.followers ?? null, now(), accountId);
  return publicAccount(getAccount(accountId));
}
export async function refreshAllProfiles() {
  for (const a of all("SELECT id FROM accounts WHERE status='active'")) {
    try { await refreshAccountProfile(a.id); } catch (error) { console.warn('[profile] refresh failed: ' + (error.code || 'platform_error')); }
  }
}

// ---- connect flow ----
export function platformConfigured(platform) {
  if (config.mock) return true;
  const e = process.env;
  if (platform === 'tiktok') return !!(e.TIKTOK_CLIENT_KEY && e.TIKTOK_CLIENT_SECRET);
  return platform === 'instagram' ? !!(e.IG_APP_ID && e.IG_APP_SECRET) : !!(e.THREADS_APP_ID && e.THREADS_APP_SECRET);
}

export function beginConnect(platform, userId, returnTo = '/#/accounts', returnHost = null) {
  if (!clients[platform]) throw err(400, 'validation_failed', "Unknown platform.");
  if (!platformConfigured(platform)) {
    const k = { instagram: 'IG_APP_ID / IG_APP_SECRET', threads: 'THREADS_APP_ID / THREADS_APP_SECRET', tiktok: 'TIKTOK_CLIENT_KEY / TIKTOK_CLIENT_SECRET' }[platform];
    throw err(503, 'meta_not_configured', `Integration for ${PLATFORM_NAMES[platform]} is not configured on the server: set ${k} in the server .env file (/opt/lrmsmmnew/.env), then restart the app.`);
  }
  const st = randomToken(18);
  kvSet(`connect:${st}`, JSON.stringify({ platform, userId, returnTo, returnHost, exp: Date.now() + 15 * 60_000 }));
  return clients[platform].authorizeUrl(st, redirectUri(platform));
}

export async function finishConnect(platform, code, st) {
  const raw = kvGet(`connect:${st}`);
  run('DELETE FROM kv WHERE k=?', `connect:${st}`);
  const s = raw && JSON.parse(raw);
  if (!s || s.platform !== platform || s.exp < Date.now()) throw err(400, 'invalid_state', "Connection session has expired. Try again.");
  const c = clients[platform];
  const { accessToken, expiresIn, refreshToken, refreshExpiresIn } = await c.exchangeCode(String(code).replace(/#_$/, ''), redirectUri(platform));
  const profile = await c.me(accessToken);
  if (!profile.platformUserId) throw err(502, 'platform_error', 'The platform did not return an account id. Try connecting again.');
  // TikTok: token_expires_at is the refresh token's expiry (when a reconnect is
  // needed); the 2-hour access token expiry is kept separately.
  const tiktok = platform === 'tiktok';
  const refreshEnc = tiktok && refreshToken ? encrypt(refreshToken) : null;
  const accessExp = tiktok ? new Date(Date.now() + (expiresIn || 7200) * 1000).toISOString() : null;
  // Meta may omit optional fields (for example a professional account's name).
  // node:sqlite accepts null, but cannot bind JavaScript undefined values.
  profile.name ??= null;
  profile.avatarUrl ??= null;
  profile.followers ??= null;
  const exp = tiktok ? (refreshExpiresIn ? new Date(Date.now() + refreshExpiresIn * 1000).toISOString() : null) : expiresIn ? new Date(Date.now() + expiresIn * 1000).toISOString() : null;
  const existing = one('SELECT * FROM accounts WHERE platform=? AND platform_user_id=?', platform, profile.platformUserId);
  if (existing) {
    run(`UPDATE accounts SET username=?, name=?, avatar_url=?, token_enc=?, token_expires_at=?, token_issued_at=?, status='active', last_error=NULL,
         followers_count=COALESCE(?, followers_count), refresh_token_enc=?, access_expires_at=?, updated_at=? WHERE id=?`,
      profile.username, profile.name, profile.avatarUrl, encrypt(accessToken), exp, now(), profile.followers, refreshEnc, accessExp, now(), existing.id);
    assignIfRep(s.userId, existing.id);
    await subscribeAccountWebhooks(one('SELECT * FROM accounts WHERE id=?', existing.id));
    return { account: publicAccount(one('SELECT * FROM accounts WHERE id=?', existing.id)), returnTo: s.returnTo, returnHost: s.returnHost || null, reconnected: true, userId: s.userId };
  }
  const aid = id({ instagram: 'ig', threads: 'th', tiktok: 'tt' }[platform]);
  run(`INSERT INTO accounts(id,platform,platform_user_id,username,name,avatar_url,token_enc,token_expires_at,token_issued_at,followers_count,connected_by,refresh_token_enc,access_expires_at)
       VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    aid, platform, profile.platformUserId, profile.username, profile.name, profile.avatarUrl, encrypt(accessToken), exp, now(), profile.followers, s.userId, refreshEnc, accessExp);
  assignIfRep(s.userId, aid);
  await subscribeAccountWebhooks(one('SELECT * FROM accounts WHERE id=?', aid));
  return { account: publicAccount(one('SELECT * FROM accounts WHERE id=?', aid)), returnTo: s.returnTo, returnHost: s.returnHost || null, reconnected: false, userId: s.userId };
}

// Best effort: a connection must never fail because the webhook subscription
// did not. The outcome is kept so the owner can see which accounts still poll.
const webhookKey = (accountId) => `webhook-sub:${accountId}`;
export async function subscribeAccountWebhooks(account) {
  if (account.platform !== 'instagram' || account.status !== 'active') return null;
  let result;
  try {
    const r = await ig.subscribeWebhooks(tokenOf(account));
    result = { status: r.success ? 'subscribed' : 'failed', fields: r.fields, at: now() };
  } catch (e) {
    result = { status: 'failed', code: e.code || 'platform_error', message: String(e.message || '').slice(0, 300), at: now() };
  }
  kvSet(webhookKey(account.id), JSON.stringify(result));
  return result;
}
export function webhookSubscriptions() {
  return all("SELECT id, username, status FROM accounts WHERE platform='instagram' AND status!='disconnected' ORDER BY username").map((a) => {
    const raw = kvGet(webhookKey(a.id));
    return { account_id: a.id, username: a.username, ...(raw ? JSON.parse(raw) : { status: 'never' }) };
  });
}
// Worker job: subscribe every active Instagram account that is not yet
// subscribed (new, failed or never tried), so no one has to press the button.
export async function subscribePendingWebhooks() {
  let n = 0;
  for (const a of all("SELECT * FROM accounts WHERE platform='instagram' AND status='active'")) {
    const prev = kvGet(webhookKey(a.id));
    if (prev && JSON.parse(prev).status === 'subscribed') continue;
    if ((await subscribeAccountWebhooks(a))?.status === 'subscribed') n++;
  }
  return n;
}
export async function subscribeAllWebhooks() {
  const out = [];
  for (const a of all("SELECT * FROM accounts WHERE platform='instagram' AND status='active' ORDER BY username")) {
    out.push({ account_id: a.id, username: a.username, ...(await subscribeAccountWebhooks(a)) });
  }
  return out;
}

function assignIfRep(userId, accountId) {
  const u = one('SELECT role FROM users WHERE id=?', userId);
  if (u && u.role !== 'owner') assignAccount(userId, accountId);
}

export function disconnect(accountId) {
  const a = getAccount(accountId);
  const affected = all("SELECT DISTINCT post_id FROM post_targets WHERE account_id=? AND status='pending'", a.id);
  run("UPDATE post_targets SET status='cancelled' WHERE account_id=? AND status='pending'", a.id);
  for (const r of affected) refreshPostStatus(r.post_id);
  // TikTok asks apps to revoke the token when a person disconnects. Best effort:
  // the account is disconnected here whatever TikTok answers.
  if (a.platform === 'tiktok' && a.token_enc) { const tok = tokenOf(a); tt.revoke(tok).catch(() => {}); }
  run("UPDATE accounts SET status='disconnected', token_enc='', refresh_token_enc=NULL, access_expires_at=NULL, updated_at=? WHERE id=?", now(), a.id);
  run('DELETE FROM comments WHERE account_id=?', a.id);
  run('DELETE FROM insights_daily WHERE account_id=?', a.id);
  // Direct messages too, as the Privacy Policy and the Meta data-deletion
  // callback promise: messages go with their conversations (ON DELETE CASCADE).
  run('DELETE FROM conversations WHERE account_id=?', a.id);
  // Customer text kept for AI reply learning goes too; the reply log keeps
  // only timing for KPI history, without the customer's handle or the text.
  run('DELETE FROM reply_learning WHERE account_id=?', a.id);
  run("UPDATE reply_log SET customer=NULL, text=NULL WHERE account_id=?", a.id);
  for (const k of [`messages-sync:${a.id}`, `messages-backfill:${a.id}`, `webhook-sub:${a.id}`]) run('DELETE FROM kv WHERE k=?', k);
}

export function markExpired(accountId, message) {
  run("UPDATE accounts SET status='expired', last_error=?, updated_at=? WHERE id=? AND status='active'", message || 'Token kedaluwarsa', now(), accountId);
}

// ---- token refresh job: long-lived tokens last 60 days; refresh when < 15 days left (token must be > 24h old) ----
export async function refreshExpiringTokens() {
  const soon = new Date(Date.now() + 15 * 864e5).toISOString();
  const dayAgo = new Date(Date.now() - 864e5).toISOString();
  // TikTok refresh tokens cannot be extended; those accounts refresh their
  // short access token on use (freshToken) and expire with the refresh token.
  const rows = all("SELECT * FROM accounts WHERE status='active' AND platform!='tiktok' AND token_expires_at IS NOT NULL AND token_expires_at < ? AND token_issued_at < ?", soon, dayAgo);
  for (const a of rows) {
    try {
      const r = await clients[a.platform].refreshToken(tokenOf(a));
      run('UPDATE accounts SET token_enc=?, token_expires_at=?, token_issued_at=?, updated_at=? WHERE id=?',
        encrypt(r.accessToken), new Date(Date.now() + (r.expiresIn || 5184000) * 1000).toISOString(), now(), now(), a.id);
      console.log(`[token] refreshed ${a.platform} @${a.username}`);
    } catch (e) {
      console.warn(`[token] refresh failed @${a.username}: ${e.message}`);
      if (e.code === 'account_expired') markExpired(a.id, e.message);
    }
  }
  // Hard-expire tokens that are past expiry
  run("UPDATE accounts SET status='expired', last_error='Token kedaluwarsa, sambungkan ulang' WHERE status='active' AND token_expires_at IS NOT NULL AND token_expires_at < ?", now());
}

// The composer reads this to draw TikTok's required post page. Cached briefly:
// the endpoint allows 20 calls a minute per account, and publishing reads it again.
const creatorCache = new Map();
export async function tiktokCreatorInfo(accountId) {
  const a = getAccount(accountId);
  if (a.platform !== 'tiktok') throw err(400, 'validation_failed', 'This is not a TikTok account.');
  const hit = creatorCache.get(a.id);
  if (hit && hit.at > Date.now() - 60_000) return hit.value;
  let info;
  try { info = await tt.creatorInfo(await freshToken(a)); }
  catch (e) {
    if (e.code === 'account_expired') { markExpired(a.id, e.message); throw err(422, 'account_expired', `Account @${a.username} needs to be reconnected`, { account_id: a.id }); }
    // TikTok answers "can't post right now" through this endpoint; show it instead of the form.
    if (e.code === 'publish_limit_reached' || e.code === 'tiktok_posting_banned') return { account_id: a.id, can_post: false, reason: e.message };
    throw err(e.transient ? 503 : 502, e.code || 'platform_error', e.message, { account_id: a.id });
  }
  const value = { account_id: a.id, can_post: true, ...info };
  creatorCache.set(a.id, { at: Date.now(), value });
  return value;
}

export async function publishingLimit(accountId) {
  const a = getAccount(accountId);
  const fn = clients[a.platform].publishingLimit;
  const r = await fn(a.platform_user_id, await freshToken(a));
  return { account_id: a.id, platform: a.platform, ...r };
}
