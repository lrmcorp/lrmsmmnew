// In-process fake of TikTok Login Kit and the Content Posting API, mounted at
// /__mock/tt when META_MOCK=1. It follows the documented request and response
// shapes closely enough to test the whole connect -> post -> status flow.
// Caption tricks: #tt-fail-format (FAILED picture_size_check_failed),
// #tt-moderation (published without a public id yet).
import express from 'express';
import crypto from 'node:crypto';
import { config } from '../config.js';

const state = {
  refresh: new Map(), // refresh token -> username (rotated on use)
  access: new Map(),  // access token -> { u, exp }
  publishes: new Map(),
  creator: {},        // overrides for creator_info (tests)
  posts: [],          // finished posts, for tests
};
const rid = () => crypto.randomBytes(6).toString('hex');
const openId = (u) => `tt-${crypto.createHash('md5').update(u).digest('hex').slice(0, 16)}`;
const apiError = (res, status, code, message) => res.status(status).json({ error: { code, message, log_id: rid() } });
const ok = (res, data) => res.json({ data, error: { code: 'ok', message: '', log_id: rid() } });

function issue(u) {
  const access = `ttact_${rid()}`, refresh = `ttrft_${rid()}`;
  state.access.set(access, { u, exp: Date.now() + 7200_000 });
  state.refresh.set(refresh, u);
  return { access_token: access, expires_in: 7200, refresh_token: refresh, refresh_expires_in: 15552000, open_id: openId(u), scope: config.tiktok.scopes.join(','), token_type: 'Bearer' };
}

export function tiktokMockRouter() {
  const r = express.Router();
  const verified = () => config.tiktok.pullPrefix;

  r.get('/v2/auth/authorize/', (req, res) => {
    const { redirect_uri, state: st } = req.query;
    const back = (u) => `${redirect_uri}?code=ttcode_${encodeURIComponent(u)}&scopes=${encodeURIComponent(String(req.query.scope || ''))}&state=${encodeURIComponent(st)}`;
    if (req.query.auto) return res.redirect(back(req.query.auto));
    res.type('html').send(`<!doctype html><meta name=viewport content="width=device-width"><body style="font-family:system-ui;max-width:420px;margin:60px auto;padding:0 16px">
      <h2>TikTok (MOCK)</h2><p>This is a simulated development login. Choose a TikTok account to connect:</p>
      <form onsubmit="location.href='${back('')}'.replace('ttcode_','ttcode_'+encodeURIComponent(this.u.value));return false">
      <input name=u value="kopisenja.tiktok" style="padding:8px;width:100%"><br><br><button style="padding:10px 16px">Authorize</button></form>`);
  });

  r.post('/open/v2/oauth/token/', express.urlencoded({ extended: false }), (req, res) => {
    const b = req.body || {};
    if (b.client_key !== config.tiktok.clientKey || b.client_secret !== config.tiktok.clientSecret) return res.status(401).json({ error: 'invalid_client', error_description: 'Client key or secret is incorrect.', log_id: rid() });
    if (b.grant_type === 'authorization_code') {
      const u = String(b.code || '').replace(/^ttcode_/, '');
      if (!u) return res.status(400).json({ error: 'invalid_grant', error_description: 'Authorization code is invalid.', log_id: rid() });
      return res.json(issue(u));
    }
    if (b.grant_type === 'refresh_token') {
      const u = state.refresh.get(b.refresh_token);
      if (!u) return res.status(400).json({ error: 'invalid_grant', error_description: 'Refresh token is invalid or expired.', log_id: rid() });
      state.refresh.delete(b.refresh_token); // rotation: the old refresh token stops working
      return res.json(issue(u));
    }
    res.status(400).json({ error: 'invalid_request', error_description: 'Unsupported grant_type.', log_id: rid() });
  });
  r.post('/open/v2/oauth/revoke/', express.urlencoded({ extended: false }), (req, res) => { state.access.delete(req.body?.token); res.json({}); });

  const auth = (req, res) => {
    const tok = String(req.headers.authorization || '').replace(/^Bearer /, '');
    const a = state.access.get(tok);
    if (!a || a.exp < Date.now() || a.u.includes('expired')) { apiError(res, 401, 'access_token_invalid', 'The access token is invalid or not found in the request.'); return null; }
    return a.u;
  };

  r.get('/open/v2/user/info/', (req, res) => {
    const u = auth(req, res); if (!u) return;
    ok(res, { user: { open_id: openId(u), avatar_url: null, display_name: u.replace(/[._]/g, ' '), username: u, follower_count: 4321 } });
  });

  const creator = (u) => ({
    creator_avatar_url: null, creator_username: u, creator_nickname: u.replace(/[._]/g, ' '),
    privacy_level_options: ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'SELF_ONLY'],
    comment_disabled: false, duet_disabled: false, stitch_disabled: true, max_video_post_duration_sec: 600,
    ...state.creator,
  });
  r.post('/open/v2/post/publish/creator_info/query/', (req, res) => {
    const u = auth(req, res); if (!u) return;
    if (state.creator.cannot_post) return res.json({ data: {}, error: { code: 'spam_risk_too_many_posts', message: 'The user has reached the daily post cap.', log_id: rid() } });
    ok(res, creator(u));
  });

  const start = (u, kind, body, extra) => {
    const id = `${kind === 'photo' ? 'p' : 'v'}_pub_${rid()}`;
    const text = kind === 'photo' ? body.post_info?.description || '' : body.post_info?.title || '';
    state.publishes.set(id, { id, u, kind, body, text, polls: 0, status: extra.status, expected: extra.expected || 0, received: 0 });
    return id;
  };
  const checkPrivacy = (u, body, res) => {
    if (!creator(u).privacy_level_options.includes(body.post_info?.privacy_level)) { apiError(res, 403, 'privacy_level_option_mismatch', 'privacy_level is not one of the creator options.'); return false; }
    return true;
  };

  r.post('/open/v2/post/publish/video/init/', express.json(), (req, res) => {
    const u = auth(req, res); if (!u) return;
    const b = req.body || {};
    if (!checkPrivacy(u, b, res)) return;
    const si = b.source_info || {};
    if (si.source === 'PULL_FROM_URL') {
      if (!verified() || !String(si.video_url || '').startsWith(verified())) return apiError(res, 403, 'url_ownership_unverified', 'The domain or URL prefix of video_url is not verified.');
      return ok(res, { publish_id: start(u, 'video', b, { status: 'PROCESSING_DOWNLOAD' }) });
    }
    if (si.source !== 'FILE_UPLOAD' || !si.video_size || !si.chunk_size || !si.total_chunk_count) return apiError(res, 400, 'invalid_param', 'source_info is incomplete.');
    if (si.video_size > 64 * 1024 * 1024 && si.chunk_size < 5 * 1024 * 1024) return apiError(res, 400, 'invalid_param', 'chunk_size is below 5 MB.');
    const id = start(u, 'video', b, { status: 'PROCESSING_UPLOAD', expected: si.video_size });
    ok(res, { publish_id: id, upload_url: `${config.publicUrl}/__mock/tt/upload/${encodeURIComponent(id)}` });
  });

  r.put('/upload/:id', express.raw({ type: () => true, limit: '400mb' }), (req, res) => {
    const p = state.publishes.get(req.params.id);
    if (!p) return res.status(404).end();
    const m = String(req.headers['content-range'] || '').match(/^bytes (\d+)-(\d+)\/(\d+)$/);
    if (!m || Number(m[3]) !== p.expected || Number(m[1]) !== p.received || Number(m[2]) - Number(m[1]) + 1 !== req.body.length) return res.status(416).end();
    p.received += req.body.length;
    res.setHeader('Content-Range', `bytes 0-${p.received - 1}/${p.expected}`);
    if (p.received >= p.expected) { p.status = 'PROCESSING_DOWNLOAD'; return res.status(201).end(); }
    res.status(206).end();
  });

  r.post('/open/v2/post/publish/content/init/', express.json(), (req, res) => {
    const u = auth(req, res); if (!u) return;
    const b = req.body || {};
    if (b.media_type !== 'PHOTO' || b.post_mode !== 'DIRECT_POST') return apiError(res, 400, 'invalid_param', 'media_type must be PHOTO and post_mode DIRECT_POST.');
    if (!checkPrivacy(u, b, res)) return;
    const imgs = b.source_info?.photo_images || [];
    if (b.source_info?.source !== 'PULL_FROM_URL' || !imgs.length || imgs.length > 35) return apiError(res, 400, 'invalid_param', 'photo_images must list 1-35 URLs.');
    if (!verified() || imgs.some((x) => !String(x).startsWith(verified()))) return apiError(res, 403, 'url_ownership_unverified', 'A photo URL is not on a verified domain or prefix.');
    if ((b.post_info?.title || '').length > 90) return apiError(res, 400, 'invalid_param', 'title is longer than 90 runes.');
    ok(res, { publish_id: start(u, 'photo', b, { status: 'PROCESSING_DOWNLOAD' }) });
  });

  r.post('/open/v2/post/publish/status/fetch/', express.json(), (req, res) => {
    const u = auth(req, res); if (!u) return;
    const p = state.publishes.get(req.body?.publish_id);
    if (!p) return apiError(res, 400, 'invalid_publish_id', 'The publish_id does not exist.');
    if (p.u !== u) return apiError(res, 400, 'token_not_authorized_for_specified_publish_id', 'Not your publish_id.');
    p.polls++;
    if (p.status === 'PROCESSING_DOWNLOAD' && p.polls >= 2) {
      if (p.text.includes('#tt-fail-format')) { p.status = 'FAILED'; p.fail_reason = 'picture_size_check_failed'; }
      else {
        p.status = 'PUBLISH_COMPLETE';
        p.post_id = p.text.includes('#tt-moderation') ? null : String(7_400_000_000_000_000_000n + BigInt(state.posts.length + 1));
        state.posts.push({ publish_id: p.id, user: u, kind: p.kind, body: p.body, post_id: p.post_id });
      }
    }
    if (p.status === 'PUBLISH_COMPLETE' && !p.post_id && p.polls >= 6) { p.post_id = String(7_500_000_000_000_000_000n + BigInt(state.posts.length)); state.posts.find((x) => x.publish_id === p.id).post_id = p.post_id; }
    ok(res, { status: p.status, fail_reason: p.fail_reason, publicaly_available_post_id: p.post_id ? [Number.isSafeInteger(Number(p.post_id)) ? Number(p.post_id) : p.post_id] : [], uploaded_bytes: p.received || undefined });
  });

  // Test helpers.
  r.post('/simulate/creator', express.json(), (req, res) => { state.creator = req.body || {}; res.json({ ok: true }); });
  r.get('/simulate/posts', (_req, res) => res.json({ posts: state.posts }));
  return r;
}
