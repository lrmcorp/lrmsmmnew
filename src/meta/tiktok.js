// TikTok Login Kit (web) and Content Posting API (Direct Post).
// Docs: developers.tiktok.com/docs/en/content-posting-api-get-started
// Every direct post queries creator info first, sends only the privacy level
// and interaction settings the person chose, and is tracked by its publish_id.
import fs from 'node:fs';
import { config } from '../config.js';
import { PlatformError } from './http.js';
import { sleep } from '../util.js';

const C = () => config.tiktok;
const API = (p) => `${C().api}${p}`;

export const PRIVACY_LEVELS = ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY'];
const MB = 1024 * 1024;
const CHUNK = 10_000_000; // 5 MB minimum and 64 MB maximum per chunk; the last one carries the rest.

// ---- error mapping ----
const API_ERRORS = {
  access_token_invalid: ['account_expired', false],
  scope_not_authorized: ['permission_missing', false],
  rate_limit_exceeded: ['rate_limited', true],
  spam_risk_too_many_posts: ['publish_limit_reached', false],
  reached_active_user_cap: ['publish_limit_reached', false],
  spam_risk_too_many_pending_share: ['publish_limit_reached', false],
  spam_risk_user_banned_from_posting: ['tiktok_posting_banned', false],
  privacy_level_option_mismatch: ['invalid_options', false],
  unaudited_client_can_only_post_to_private_accounts: ['tiktok_unaudited', false],
  url_ownership_unverified: ['tiktok_url_unverified', false],
  invalid_param: ['validation_failed', false],
};
const FRIENDLY = {
  tiktok_unaudited: 'TikTok has not audited this app yet, so it can only post to a private TikTok account and only as "Only me". Set the TikTok account to private, or finish the TikTok app audit.',
  tiktok_url_unverified: 'TikTok refused to download the file because its web address is not verified in the TikTok developer app (URL properties).',
  publish_limit_reached: 'TikTok says this account has reached its posting limit for now. Try again later.',
  tiktok_posting_banned: 'TikTok has blocked this account from making new posts.',
};

export function mapTikTokError(status, body) {
  // Content Posting API: { error: { code, message, log_id } }. OAuth: { error, error_description }.
  const e = body?.error;
  if (e && typeof e === 'object') {
    const code = String(e.code || '');
    const [ours, transient] = API_ERRORS[code] || (status >= 500 || code === 'internal_error' ? ['platform_error', true] : ['platform_error', false]);
    const msg = FRIENDLY[ours] ? `${FRIENDLY[ours]} (${e.message || code})` : (e.message || code || `HTTP ${status}`);
    return new PlatformError(ours, msg, { transient, raw: { code, log_id: e.log_id } });
  }
  if (typeof e === 'string') {
    const msg = body.error_description || e;
    if (['invalid_grant', 'access_denied', 'invalid_client'].includes(e) || /expired|revoked|invalid.*token/i.test(msg)) {
      return new PlatformError('account_expired', `TikTok: ${msg}`, { raw: { code: e, log_id: body.log_id } });
    }
    return new PlatformError('platform_error', `TikTok: ${msg}`, { transient: status >= 500, raw: { code: e, log_id: body.log_id } });
  }
  return new PlatformError('platform_error', `TikTok returned HTTP ${status}`, { transient: status >= 500 || status === 429 });
}

async function call(method, path, { token, json, form, query } = {}) {
  const u = new URL(API(path));
  for (const [k, v] of Object.entries(query || {})) if (v != null) u.searchParams.set(k, String(v));
  const headers = {};
  let body;
  if (token) headers.Authorization = `Bearer ${token}`;
  if (form) { headers['Content-Type'] = 'application/x-www-form-urlencoded'; headers['Cache-Control'] = 'no-cache'; body = new URLSearchParams(form); }
  else if (json !== undefined) { headers['Content-Type'] = 'application/json; charset=UTF-8'; body = JSON.stringify(json); }
  else if (method === 'POST') headers['Content-Type'] = 'application/json; charset=UTF-8';
  let res;
  try { res = await fetch(u, { method, headers, body, signal: AbortSignal.timeout(60_000) }); }
  catch (e) { throw new PlatformError('platform_error', `Network error talking to TikTok: ${e.message}`, { transient: true }); }
  const text = await res.text();
  let j; try { j = text ? JSON.parse(text) : {}; } catch { j = { raw: text.slice(0, 300) }; }
  const failed = !res.ok || (typeof j.error === 'string' && j.error) || (j.error && typeof j.error === 'object' && j.error.code && j.error.code !== 'ok');
  if (failed) throw mapTikTokError(res.status, j);
  return j;
}

// ---- OAuth ----
export function authorizeUrl(state, redirectUri) {
  const u = new URL(C().authorizeUrl);
  u.searchParams.set('client_key', C().clientKey);
  u.searchParams.set('response_type', 'code');
  u.searchParams.set('scope', C().scopes.join(','));
  u.searchParams.set('redirect_uri', redirectUri);
  u.searchParams.set('state', state);
  return u.toString();
}

const tokenResult = (r) => ({
  accessToken: r.access_token, expiresIn: r.expires_in, refreshToken: r.refresh_token,
  refreshExpiresIn: r.refresh_expires_in, openId: r.open_id, scope: r.scope || '',
});

export async function exchangeCode(code, redirectUri) {
  return tokenResult(await call('POST', '/v2/oauth/token/', {
    form: { client_key: C().clientKey, client_secret: C().clientSecret, code, grant_type: 'authorization_code', redirect_uri: redirectUri },
  }));
}

/** Refresh tokens rotate: always store the refresh token this returns. */
export async function refreshWith(refreshToken) {
  return tokenResult(await call('POST', '/v2/oauth/token/', {
    form: { client_key: C().clientKey, client_secret: C().clientSecret, grant_type: 'refresh_token', refresh_token: refreshToken },
  }));
}

export async function revoke(token) {
  await call('POST', '/v2/oauth/revoke/', { form: { client_key: C().clientKey, client_secret: C().clientSecret, token } });
}

export async function me(token) {
  let r;
  try {
    r = await call('GET', '/v2/user/info/', { token, query: { fields: 'open_id,avatar_url,display_name,username,follower_count' } });
  } catch (e) {
    // username and follower_count need their own scopes; fall back to the basic profile.
    if (e.code !== 'permission_missing') throw e;
    r = await call('GET', '/v2/user/info/', { token, query: { fields: 'open_id,avatar_url,display_name' } });
  }
  const u = r.data?.user || {};
  return {
    platformUserId: String(u.open_id || ''), username: u.username || u.display_name || null,
    name: u.display_name || null, avatarUrl: u.avatar_url || null, followers: u.follower_count ?? null,
  };
}

/** Latest posting permissions. Must be read before every direct post. */
export async function creatorInfo(token) {
  const d = (await call('POST', '/v2/post/publish/creator_info/query/', { token })).data || {};
  return {
    nickname: d.creator_nickname || null, username: d.creator_username || null, avatar_url: d.creator_avatar_url || null,
    privacy_level_options: Array.isArray(d.privacy_level_options) ? d.privacy_level_options : [],
    comment_disabled: !!d.comment_disabled, duet_disabled: !!d.duet_disabled, stitch_disabled: !!d.stitch_disabled,
    max_video_post_duration_sec: d.max_video_post_duration_sec ?? null,
  };
}

// ---- publishing ----
const uploadAllowed = (url) => {
  try {
    const u = new URL(url);
    if (config.mock) return u.origin === new URL(config.publicUrl).origin;
    return u.protocol === 'https:' && /(^|\.)tiktokapis\.com$/.test(u.hostname);
  } catch { return false; }
};

/** Send a server-side video file to TikTok's upload_url, in order, in chunks. */
async function uploadFile(uploadUrl, m, plan) {
  if (!uploadAllowed(uploadUrl)) throw new PlatformError('platform_error', 'TikTok returned an unexpected upload address.');
  const fd = fs.openSync(m.path, 'r');
  try {
    for (let i = 0; i < plan.total_chunk_count; i++) {
      const start = i * plan.chunk_size;
      const end = i === plan.total_chunk_count - 1 ? plan.video_size - 1 : start + plan.chunk_size - 1;
      const buf = Buffer.alloc(end - start + 1);
      fs.readSync(fd, buf, 0, buf.length, start);
      let res;
      try {
        res = await fetch(uploadUrl, {
          method: 'PUT', body: buf, signal: AbortSignal.timeout(10 * 60_000),
          headers: { 'Content-Type': m.mime || 'video/mp4', 'Content-Length': String(buf.length), 'Content-Range': `bytes ${start}-${end}/${plan.video_size}` },
        });
      } catch (e) { throw new PlatformError('platform_error', `Upload to TikTok failed: ${e.message}`, { transient: true }); }
      if (![200, 201, 206].includes(res.status)) {
        throw new PlatformError('platform_error', `TikTok rejected the video upload (HTTP ${res.status}).`, { transient: res.status >= 500 });
      }
    }
  } finally { fs.closeSync(fd); }
}

export function chunkPlan(size) {
  if (size <= 64 * MB) return { video_size: size, chunk_size: size, total_chunk_count: 1 };
  return { video_size: size, chunk_size: CHUNK, total_chunk_count: Math.floor(size / CHUNK) };
}

const FAIL = {
  auth_removed: ['account_expired', false, 'The TikTok account removed LRMsmm\u2019s access while the file was being sent.'],
  duration_check_failed: ['media_invalid_format', false, 'TikTok rejected the video length.'],
  file_format_check_failed: ['media_invalid_format', false, 'TikTok does not support this file format.'],
  frame_rate_check_failed: ['media_invalid_format', false, 'TikTok needs a frame rate between 23 and 60 fps.'],
  picture_size_check_failed: ['media_invalid_format', false, 'TikTok rejected the picture size (photos up to 1080p, video sides 360\u20134096 px).'],
  internal: ['platform_error', true, 'TikTok had an internal problem.'],
  photo_pull_failed: ['media_fetch_failed', true, 'TikTok could not download the photo.'],
  video_pull_failed: ['media_fetch_failed', true, 'TikTok could not download the video.'],
  publish_cancelled: ['platform_error', false, 'The TikTok download was cancelled.'],
  spam_risk: ['tiktok_spam_risk', false, 'TikTok flagged this post as risky and did not publish it.'],
  spam_risk_text: ['tiktok_spam_risk', false, 'TikTok flagged the caption as risky or spam and did not publish it.'],
  spam_risk_too_many_posts: ['publish_limit_reached', false, 'This TikTok account made too many API posts in the last 24 hours. Post it from the TikTok app instead.'],
  spam_risk_user_banned_from_posting: ['tiktok_posting_banned', false, 'TikTok has blocked this account from making new posts.'],
};

export const permalinkFor = (username, id, photo) => (username && id ? `https://www.tiktok.com/@${username}/${photo ? 'photo' : 'video'}/${id}` : null);

export async function postStatus(token, publishId) {
  const d = (await call('POST', '/v2/post/publish/status/fetch/', { token, json: { publish_id: publishId } })).data || {};
  return { status: d.status, fail_reason: d.fail_reason || null, post_ids: (d.publicaly_available_post_id || []).map(String) };
}

/** Poll until TikTok finishes. A post still processing after the wait stays resumable. */
async function waitPublished(token, publishId, { username, photo, timeoutMs = 10 * 60_000 }) {
  const start = Date.now();
  let delay = config.mock ? 30 : 3000;
  while (Date.now() - start < timeoutMs) {
    const s = await postStatus(token, publishId);
    if (s.status === 'PUBLISH_COMPLETE') {
      const id = s.post_ids[0] || null;
      return { id: id || publishId, permalink: permalinkFor(username, id, photo), extra: [], publish_id: publishId, public: !!id };
    }
    if (s.status === 'FAILED') {
      const [code, transient, msg] = FAIL[s.fail_reason] || ['platform_error', false, `TikTok could not publish the post (${s.fail_reason || 'unknown reason'}).`];
      const e = new PlatformError(code, msg, { transient, raw: { fail_reason: s.fail_reason } });
      e.clearContainer = true; // nothing was posted, so a retry starts a new post
      throw e;
    }
    await sleep(delay); delay = Math.min(delay * 1.5, 15_000);
  }
  throw new PlatformError('tiktok_processing', 'TikTok is still processing the post. LRMsmm will check again.', { transient: true });
}

const bool = (v) => v === true;

/**
 * Direct post one video or 1-35 photos.
 * media: [{ kind, url, path, mime, size, duration_ms }] (photos already prepared as JPEG/WebP <= 1080p)
 * options: privacy_level, allow_comment, allow_duet, allow_stitch, commercial, brand_organic, brand_content, is_aigc, auto_add_music, photo_title
 */
export async function publish({ token, username, text = '', media, options = {}, onContainer, resumeId }) {
  const photo = media.every((m) => m.kind === 'image');
  if (resumeId) return waitPublished(token, resumeId, { username, photo });

  const info = await creatorInfo(token);
  if (!info.privacy_level_options.includes(options.privacy_level)) {
    throw new PlatformError('invalid_options', `This TikTok account can no longer post with privacy "${options.privacy_level}". Choose one of: ${info.privacy_level_options.join(', ') || 'none'}.`);
  }
  if (!photo && info.max_video_post_duration_sec && media[0].duration_ms && media[0].duration_ms / 1000 > info.max_video_post_duration_sec) {
    throw new PlatformError('media_invalid_format', `This TikTok account can post videos up to ${info.max_video_post_duration_sec} seconds.`);
  }
  const commercial = bool(options.commercial);
  const brandContent = commercial && bool(options.brand_content);
  const brandOrganic = commercial && bool(options.brand_organic);
  const disableComment = !bool(options.allow_comment) || info.comment_disabled;

  let init;
  if (photo) {
    const prefix = C().pullPrefix;
    if (!prefix || media.some((m) => !m.url.startsWith(prefix))) {
      throw new PlatformError('tiktok_url_unverified', 'TikTok photo posts need a verified web address. Set TIKTOK_VERIFIED_URL_PREFIX on the server after verifying it in the TikTok developer app.');
    }
    const post_info = { description: text || undefined, privacy_level: options.privacy_level, disable_comment: disableComment, auto_add_music: bool(options.auto_add_music), brand_content_toggle: brandContent, brand_organic_toggle: brandOrganic };
    if (options.photo_title) post_info.title = options.photo_title;
    init = await call('POST', '/v2/post/publish/content/init/', {
      token,
      json: { media_type: 'PHOTO', post_mode: 'DIRECT_POST', is_aigc: bool(options.is_aigc), post_info, source_info: { source: 'PULL_FROM_URL', photo_images: media.map((m) => m.url), photo_cover_index: 0 } },
    });
  } else {
    const m = media[0];
    const post_info = {
      title: text || undefined, privacy_level: options.privacy_level, disable_comment: disableComment,
      disable_duet: !bool(options.allow_duet) || info.duet_disabled, disable_stitch: !bool(options.allow_stitch) || info.stitch_disabled,
      brand_content_toggle: brandContent, brand_organic_toggle: brandOrganic, is_aigc: bool(options.is_aigc),
    };
    const prefix = C().pullPrefix;
    const pull = prefix && m.url.startsWith(prefix);
    const plan = pull ? null : chunkPlan(m.size || fs.statSync(m.path).size);
    init = await call('POST', '/v2/post/publish/video/init/', {
      token, json: { post_info, source_info: pull ? { source: 'PULL_FROM_URL', video_url: m.url } : { source: 'FILE_UPLOAD', ...plan } },
    });
    const publishId = init.data?.publish_id;
    if (publishId) onContainer?.(publishId);
    if (!pull) {
      // An upload that never finished posted nothing: a retry starts over.
      try { await uploadFile(init.data?.upload_url, m, plan); } catch (e) { e.clearContainer = true; throw e; }
    }
    return waitPublished(token, publishId, { username, photo });
  }
  const publishId = init.data?.publish_id;
  if (publishId) onContainer?.(publishId);
  return waitPublished(token, publishId, { username, photo });
}

/** The newest TikTok rules allow about 15 direct posts per creator per day. */
export async function publishingLimit() {
  return { used: null, limit: 15, window_hours: 24 };
}
