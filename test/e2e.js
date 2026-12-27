// End-to-end test against the in-process mock Meta API.  Run: npm test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const PORT = 4100 + Math.floor(Math.random() * 500);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lrmsmm-test-'));
Object.assign(process.env, { META_MOCK: '1', PORT: String(PORT), PUBLIC_URL: `http://localhost:${PORT}`, DATA_DIR: tmp, DISABLE_WORKER: '1', API_RATE_LIMIT: '1000' });

const { app } = await import('../src/server.js');
const { runPublisherTick } = await import('../src/services/publisher.js');
const { run, one, all } = await import('../src/db.js');
const { Client } = await import('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = await import('@modelcontextprotocol/sdk/client/streamableHttp.js');
const sharp = (await import('sharp')).default;

const server = app.listen(PORT);
const B = `http://localhost:${PORT}`;
let cookie = '';
const results = [];
async function step(name, fn) {
  try { await fn(); results.push(['✓', name]); console.log('✓', name); }
  catch (e) { results.push(['✗', name]); console.error('✗', name, '\n ', process.env.E2E_STACK ? e.stack : e.message); process.exitCode = 1; }
}
async function http(method, p, { body, headers = {}, raw, auth } = {}) {
  const h = { ...headers };
  if (auth) h.authorization = `Bearer ${auth}`; else if (cookie) h.cookie = cookie;
  let b = body;
  if (body && !raw && !(body instanceof Buffer)) { h['content-type'] = 'application/json'; b = JSON.stringify(body); }
  const res = await fetch(B + p, { method, headers: h, body: b, redirect: 'manual' });
  const sc = res.headers.get('set-cookie'); if (sc && !auth) cookie = sc.split(';')[0];
  const text = await res.text(); let json; try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json, headers: res.headers };
}
async function followConnect(platform, username) {
  let r = await fetch(`${B}/connect/${platform}`, { headers: { cookie }, redirect: 'manual' });
  let loc = r.headers.get('location');
  assert.ok(loc.includes('/__mock/'), 'redirects to platform consent');
  r = await fetch(`${loc}&auto=${username}`, { redirect: 'manual' });
  loc = r.headers.get('location');
  r = await fetch(loc, { headers: { cookie }, redirect: 'manual' });
  return r.headers.get('location');
}
const tick = async () => { await runPublisherTick(); };

let ig, th, writeKey, readKey, imgId, img2Id, post1;

await step('first user becomes admin; signup then closes', async () => {
  const r = await http('POST', '/auth/register', { body: { email: 'reyner@hrgroup.id', password: 'rahasia123', name: 'Reyner' } });
  assert.equal(r.status, 201); assert.equal(r.json.user.role, 'owner');
  const saved = cookie; cookie = '';
  const r2 = await http('POST', '/auth/register', { body: { email: 'x@y.id', password: 'rahasia123' } });
  assert.equal(r2.status, 403); cookie = saved;
});

await step('connect Instagram and Threads via OAuth', async () => {
  assert.match(await followConnect('instagram', 'kopisenja'), /connected=/);
  assert.match(await followConnect('threads', 'kopisenja.th'), /connected=/);
  const r = await http('GET', '/v1/accounts');
  assert.equal(r.json.data.length, 2);
  ig = r.json.data.find((a) => a.platform === 'instagram'); th = r.json.data.find((a) => a.platform === 'threads');
  assert.equal(ig.username, 'kopisenja'); assert.ok(ig.token_expires_at);
});

await step('reconnecting same account does not duplicate', async () => {
  await followConnect('instagram', 'kopisenja');
  assert.equal((await http('GET', '/v1/accounts')).json.data.length, 2);
});

await step('a second Instagram account coexists; reconnect and disconnect do not replace the first', async () => {
  assert.match(await followConnect('instagram', 'brandkedua'), /connected=/);
  let accounts = (await http('GET', '/v1/accounts')).json.data;
  const second = accounts.find(a => a.platform === 'instagram' && a.username === 'brandkedua');
  assert.ok(second);
  assert.notEqual(second.id, ig.id);
  assert.equal(accounts.filter(a => a.platform === 'instagram').length, 2);
  assert.equal(accounts.find(a => a.id === ig.id).username, 'kopisenja');
  await followConnect('instagram', 'brandkedua');
  accounts = (await http('GET', '/v1/accounts')).json.data;
  assert.equal(accounts.filter(a => a.platform === 'instagram').length, 2);
  assert.equal(accounts.find(a => a.username === 'brandkedua').id, second.id);
  assert.equal((await http('DELETE', `/v1/accounts/${second.id}`)).status, 204);
  accounts = (await http('GET', '/v1/accounts')).json.data;
  assert.ok(accounts.some(a => a.id === ig.id && a.status === 'active'));
  assert.ok(!accounts.some(a => a.id === second.id));
});

await step('API keys: create write + read, hashed', async () => {
  const w = await http('POST', '/v1/api-keys', { body: { name: 'n8n', scope: 'write' } });
  const r = await http('POST', '/v1/api-keys', { body: { name: 'viewer', scope: 'read' } });
  writeKey = w.json.key; readKey = r.json.key;
  assert.match(writeKey, /^lrm_live_/);
  const me = await http('GET', '/v1/me', { auth: readKey });
  assert.equal(me.json.access.scope, 'read');
});

await step('upload JPEG (raw body) and PNG (converted to JPEG)', async () => {
  const jpg = await sharp({ create: { width: 1080, height: 1350, channels: 3, background: '#c97b3c' } }).jpeg().toBuffer();
  const r = await http('POST', '/v1/media/upload', { auth: writeKey, body: jpg, raw: true, headers: { 'content-type': 'image/jpeg' } });
  assert.equal(r.status, 201, JSON.stringify(r.json)); assert.equal(r.json.width, 1080); imgId = r.json.id;
  const png = await sharp({ create: { width: 1080, height: 1080, channels: 4, background: '#2a6' } }).png().toBuffer();
  const r2 = await http('POST', '/v1/media/upload', { auth: writeKey, body: png, raw: true, headers: { 'content-type': 'image/png' } });
  assert.equal(r2.json.mime_type, 'image/jpeg'); img2Id = r2.json.id;
  const pub = await fetch(r.json.url); assert.equal(pub.status, 200); assert.equal(pub.headers.get('content-type'), 'image/jpeg');
});

await step('reject a decompression bomb: tiny file, enormous pixel count', async () => {
  // The 8 MB byte cap does not bound pixels. A ~50 KB PNG can carry 49 million
  // of them, and decoding that on the shared event loop costs hundreds of MB of
  // RSS. Every other untrusted-pixel entry point already capped this; ingest
  // did not, so a single upload could exhaust the process for all tenants.
  const zlib = await import('node:zlib');
  const W = 7000, H = 7000; // 49e6 px, above the 40e6 ceiling, below sharp's own default
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0); ihdr.writeUInt32BE(H, 4); ihdr[8] = 8; ihdr[9] = 0;
  const raw = Buffer.alloc((W + 1) * H); // all-zero rows: filter 0 + zero pixels
  const bomb = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0)),
  ]);
  assert.ok(bomb.length < 1024 * 1024, `bomb is small (${bomb.length} bytes) yet carries ${W * H} pixels`);
  const r = await http('POST', '/v1/media/upload', { auth: writeKey, body: bomb, raw: true, headers: { 'content-type': 'image/png' } });
  assert.equal(r.status, 400, 'the upload is refused rather than decoded');
  assert.equal(r.json.error.code, 'image_too_large');
});

await step('reject a text file; Instagram feed photos of any shape are posted 1:1', async () => {
  const r = await http('POST', '/v1/media/upload', { auth: writeKey, body: Buffer.from('hello world, not an image'), raw: true });
  assert.equal(r.json.error.code, 'media_invalid_format');
  const wide = await sharp({ create: { width: 3000, height: 1000, channels: 3, background: '#000' } }).jpeg().toBuffer();
  const m = (await http('POST', '/v1/media/upload', { auth: writeKey, body: wide, raw: true })).json;
  const p = await http('POST', '/v1/posts', { auth: writeKey, body: { content: 'wide photo', media_ids: [m.id], targets: [{ account_id: ig.id }] } });
  assert.equal(p.status, 201, JSON.stringify(p.json));
  await tick();
  assert.equal((await http('GET', `/v1/posts/${p.json.id}`, { auth: writeKey })).json.status, 'published');
  const sq = one('SELECT m.width, m.height, m.mime FROM kv JOIN media m ON m.id=kv.v WHERE kv.k=?', `ig-square:${m.id}`);
  assert.deepEqual([sq.width, sq.height, sq.mime], [1080, 1080, 'image/jpeg'], 'Instagram received a 1080x1080 copy');
  assert.equal(one('SELECT width FROM media WHERE id=?', m.id).width, 3000, 'the uploaded original is unchanged');
});

await step('read-only key cannot write', async () => {
  const r = await http('POST', '/v1/posts', { auth: readKey, body: { content: 'x', targets: [{ account_id: th.id }] } });
  assert.equal(r.status, 403); assert.equal(r.json.error.code, 'insufficient_scope');
});

await step('validation: IG requires media, Threads 500 chars, poll text-only', async () => {
  let r = await http('POST', '/v1/posts', { auth: writeKey, body: { content: 'halo', targets: [{ account_id: ig.id }] } });
  assert.equal(r.json.error.code, 'media_required');
  r = await http('POST', '/v1/posts', { auth: writeKey, body: { content: 'a'.repeat(501), targets: [{ account_id: th.id }] } });
  assert.equal(r.json.error.code, 'caption_too_long'); assert.equal(r.json.error.details.platform, 'threads');
  r = await http('POST', '/v1/posts', { auth: writeKey, body: { content: 'x', media_ids: [imgId], targets: [{ account_id: th.id, options: { poll: { options: ['a', 'b'] } } }] } });
  assert.equal(r.json.error.code, 'option_requires_text_only');
  r = await http('POST', '/v1/posts', { auth: writeKey, body: { content: 'x', targets: [{ account_id: th.id, options: { foo: 1 } }] } });
  assert.equal(r.json.error.code, 'invalid_options');
});

await step('published uploads are removed only after all uses finish; history and links remain', async () => {
  const { saveBuffer, purgePublishedMedia } = await import('../src/services/media.js');
  const { all } = await import('../src/db.js');
  // Use a new account because the preceding deauthorization test disconnects ig.
  const account = all("SELECT * FROM accounts WHERE status='active' AND platform='threads'")[0];
  assert.ok(account);
  const bytes = await sharp({ create: { width: 1080, height: 1080, channels: 3, background: '#abe' } }).jpeg().toBuffer();
  const m = await saveBuffer(null, bytes, { inLibrary: true });
  const disk = one('SELECT path FROM media WHERE id=?', m.id).path;
  const first = await http('POST', '/v1/posts', { auth: writeKey, body: { content: 'retention first', media_ids: [m.id], targets: [{ account_id: account.id }] } });
  const second = await http('POST', '/v1/posts', { auth: writeKey, body: { content: 'retention scheduled', media_ids: [m.id], scheduled_at: new Date(Date.now() + 3600000).toISOString(), targets: [{ account_id: account.id }] } });
  assert.equal(first.status, 201, JSON.stringify(first.json));
  assert.equal(second.status, 201, JSON.stringify(second.json));
  await tick();
  purgePublishedMedia();
  assert.ok(fs.existsSync(disk), 'shared scheduled media must survive');
  run("UPDATE post_targets SET status='failed' WHERE post_id=?", second.json.id);
  purgePublishedMedia();
  assert.ok(fs.existsSync(disk), 'failed media must survive for retry');
  run("UPDATE post_targets SET status='pending', run_at=? WHERE post_id=?", new Date().toISOString(), second.json.id);
  await tick();
  purgePublishedMedia();
  assert.equal(fs.existsSync(disk), false);
  assert.equal((await fetch(m.url)).status, 404);
  const row = one('SELECT * FROM media WHERE id=?', m.id);
  assert.equal(row.status, 'purged'); assert.equal(row.path, null); assert.equal(row.size_bytes, 0);
  const history = (await http('GET', `/v1/posts/${first.json.id}`, { auth: readKey })).json;
  assert.equal(history.status, 'published');
  assert.equal(history.media[0].url, null);
  assert.match(history.targets[0].permalink, /^https:\/\//);
});

await step('publish now to IG + Threads, with idempotency', async () => {
  const key = crypto.randomUUID();
  const body = { content: 'Menu baru minggu ini: es kopi gula aren ☕', media_ids: [imgId], targets: [{ account_id: ig.id }, { account_id: th.id }] };
  const r = await http('POST', '/v1/posts', { auth: writeKey, body, headers: { 'Idempotency-Key': key } });
  assert.equal(r.status, 201, JSON.stringify(r.json)); post1 = r.json.id;
  const again = await http('POST', '/v1/posts', { auth: writeKey, body, headers: { 'Idempotency-Key': key } });
  assert.equal(again.status, 200); assert.equal(again.json.id, post1);
  const conflict = await http('POST', '/v1/posts', { auth: writeKey, body: { ...body, content: 'beda' }, headers: { 'Idempotency-Key': key } });
  assert.equal(conflict.json.error.code, 'idempotency_conflict');
  await tick();
  const g = await http('GET', `/v1/posts/${post1}`, { auth: readKey });
  assert.equal(g.json.status, 'published', JSON.stringify(g.json.targets));
  for (const t of g.json.targets) assert.match(t.permalink, /^https:\/\//);
  const target = g.json.targets.find(t => t.platform === 'instagram');
  run('UPDATE post_targets SET permalink=NULL WHERE id=?', target.id);
  const { refreshMissingPermalinks } = await import('../src/services/publisher.js');
  await refreshMissingPermalinks();
  assert.equal(one('SELECT permalink FROM post_targets WHERE id=?', target.id).permalink, target.permalink);
  assert.equal(one('SELECT platform_post_id FROM post_targets WHERE id=?', target.id).platform_post_id, target.platform_post_id);

});

await step('carousel IG + per-account override + Threads poll', async () => {
  const r = await http('POST', '/v1/posts', { auth: writeKey, body: {
    content: 'Kopi apa favoritmu?',
    targets: [
      { account_id: th.id, options: { poll: { options: ['Tubruk', 'Susu'] }, topic_tag: 'Kopi', reply_control: 'everyone' } },
      { account_id: ig.id, content: 'Dua menu baru ☕', media_ids: [imgId, img2Id] },
    ] } });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  await tick();
  assert.equal((await http('GET', `/v1/posts/${r.json.id}`, { auth: readKey })).json.status, 'published');
});

await step('Threads utas (thread with 2 continuation parts)', async () => {
  const r = await http('POST', '/v1/posts', { auth: writeKey, body: {
    content: 'Utas: 3 cara seduh kopi tubruk 🧵', targets: [{ account_id: th.id, options: { thread: ['1. Pakai air 92°C', { text: '2. Diamkan 4 menit', media_ids: [imgId] }] } }] } });
  await tick();
  const g = (await http('GET', `/v1/posts/${r.json.id}`)).json;
  assert.equal(g.status, 'published'); assert.equal(g.targets[0].error_code, null);
});

let sched;
await step('schedule, edit, publish-now, cancel', async () => {
  const at = new Date(Date.now() + 3600_000).toISOString().replace('Z', '+00:00');
  let r = await http('POST', '/v1/posts', { auth: writeKey, body: { content: 'Besok promo!', targets: [{ account_id: th.id }], scheduled_at: at } });
  assert.equal(r.json.status, 'scheduled'); sched = r.json.id;
  await tick();
  assert.equal((await http('GET', `/v1/posts/${sched}`)).json.status, 'scheduled', 'not published early');
  r = await http('PATCH', `/v1/posts/${sched}`, { auth: writeKey, body: { content: 'Besok promo 20%!' } });
  assert.equal(r.json.content, 'Besok promo 20%!');
  r = await http('POST', '/v1/posts', { auth: writeKey, body: { content: 'akan dibatalkan', targets: [{ account_id: th.id }], scheduled_at: at } });
  r = await http('DELETE', `/v1/posts/${r.json.id}`, { auth: writeKey });
  assert.equal(r.json.status, 'cancelled');
  r = await http('POST', `/v1/posts/${sched}/publish`, { auth: writeKey });
  await tick();
  r = await http('GET', `/v1/posts/${sched}`);
  assert.equal(r.json.status, 'published');
  r = await http('PATCH', `/v1/posts/${sched}`, { auth: writeKey, body: { content: 'x' } });
  assert.equal(r.json.error.code, 'post_not_editable');
});

await step('transient Meta error is retried automatically', async () => {
  const r = await http('POST', '/v1/posts', { auth: writeKey, body: { content: 'Server lagi lelah #fail-transient', targets: [{ account_id: th.id }] } });
  await tick();
  let g = (await http('GET', `/v1/posts/${r.json.id}`)).json;
  assert.equal(g.targets[0].status, 'pending'); assert.equal(g.targets[0].error_code, 'platform_error');
  run("UPDATE post_targets SET run_at=? WHERE post_id=?", new Date().toISOString(), r.json.id); // fast-forward backoff
  await tick();
  g = (await http('GET', `/v1/posts/${r.json.id}`)).json;
  assert.equal(g.status, 'published');
});

await step('permission error fails cleanly; retry endpoint works after fix', async () => {
  const r = await http('POST', '/v1/posts', { auth: writeKey, body: { content: 'izin #fail-permission', targets: [{ account_id: th.id }] } });
  await tick();
  const g = (await http('GET', `/v1/posts/${r.json.id}`)).json;
  assert.equal(g.status, 'failed'); assert.equal(g.targets[0].error_code, 'permission_missing');
  const rr = await http('POST', `/v1/posts/${r.json.id}/retry`, { auth: writeKey });
  assert.equal(rr.json.targets[0].status, 'pending');
});

await step('expired token marks account expired; reconnect restores it', async () => {
  const r = await http('POST', '/v1/posts', { auth: writeKey, body: { content: 'token mati #fail-expired', media_ids: [imgId], targets: [{ account_id: ig.id }] } });
  await tick();
  const g = (await http('GET', `/v1/posts/${r.json.id}`)).json;
  assert.equal(g.targets[0].error_code, 'account_expired');
  assert.equal((await http('GET', `/v1/accounts/${ig.id}`)).json.status, 'expired');
  const blocked = await http('POST', '/v1/posts', { auth: writeKey, body: { content: 'x', media_ids: [imgId], targets: [{ account_id: ig.id }] } });
  assert.equal(blocked.json.error.code, 'account_expired');
  await followConnect('instagram', 'kopisenja');
  assert.equal((await http('GET', `/v1/accounts/${ig.id}`)).json.status, 'active');
});

await step('chunked video upload (Reels)', async () => {
  const vf = path.join(tmp, 'v.mp4');
  execFileSync('ffmpeg', ['-y', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=720x1280:rate=24', '-t', '4', '-pix_fmt', 'yuv420p', '-c:v', 'libx264', vf]);
  const buf = fs.readFileSync(vf);
  let r = await http('POST', '/v1/media/uploads', { auth: writeKey, body: { mime_type: 'video/mp4', size_bytes: buf.length } });
  const { id: vid, part_size, part_count } = r.json;
  for (let i = 0; i < part_count; i++) {
    const pr = await http('PUT', `/v1/media/${vid}/parts/${i + 1}`, { auth: writeKey, body: buf.subarray(i * part_size, (i + 1) * part_size), raw: true, headers: { 'content-type': 'application/octet-stream' } });
    assert.equal(pr.status, 204);
  }
  r = await http('POST', `/v1/media/${vid}/complete`, { auth: writeKey });
  assert.equal(r.json.type, 'video'); assert.ok(r.json.duration_ms >= 3900, `duration ${r.json.duration_ms}`);
  r = await http('POST', '/v1/posts', { auth: writeKey, body: { content: 'Reels sangrai', media_ids: [vid], targets: [{ account_id: ig.id, options: { share_to_feed: true } }] } });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  await tick();
  assert.equal((await http('GET', `/v1/posts/${r.json.id}`)).json.status, 'published');
  const del = await http('DELETE', `/v1/media/${vid}`, { auth: writeKey });
  assert.equal(del.status, 204);
});

await step('TikTok: connect, required choices, post a video and photos, track status', async () => {
  const { config } = await import('../src/config.js');
  const { refreshMissingPermalinks } = await import('../src/services/publisher.js');
  const ttPosts = async () => (await fetch(`${B}/__mock/tt/simulate/posts`).then((x) => x.json())).posts;
  assert.match(await followConnect('tiktok', 'kopisenja.tiktok'), /connected=/);
  const tt = (await http('GET', '/v1/accounts', { auth: writeKey })).json.data.find((a) => a.platform === 'tiktok');
  assert.equal(tt.username, 'kopisenja.tiktok');
  let row = one('SELECT * FROM accounts WHERE id=?', tt.id);
  assert.ok(row.refresh_token_enc && row.access_expires_at, 'the rotating refresh token is kept');
  assert.ok(Date.parse(row.token_expires_at) > Date.now() + 100 * 864e5, 'reconnect date follows the refresh token, not the 2-hour access token');
  // The composer draws TikTok's required page from the latest creator info.
  let r = await http('GET', `/v1/accounts/${tt.id}/tiktok/creator-info`, { auth: writeKey });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.deepEqual(r.json.privacy_level_options, ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'SELF_ONLY']);
  assert.equal(r.json.stitch_disabled, true); assert.equal(r.json.can_post, true);
  // A 2-hour access token is refreshed before use, and the rotated refresh token replaces the old one.
  run('UPDATE accounts SET access_expires_at=? WHERE id=?', new Date(Date.now() - 60_000).toISOString(), tt.id);
  const { freshToken } = await import('../src/services/accounts.js');
  await freshToken(one('SELECT * FROM accounts WHERE id=?', tt.id));
  const after = one('SELECT * FROM accounts WHERE id=?', tt.id);
  assert.notEqual(after.refresh_token_enc, row.refresh_token_enc); assert.ok(Date.parse(after.access_expires_at) > Date.now() + 3600_000);

  const vid = (await http('POST', '/v1/media/upload', { auth: writeKey, raw: true, body: fs.readFileSync(path.join(tmp, 'v.mp4')), headers: { 'content-type': 'video/mp4' } })).json.id;
  const post = (options, extra = {}) => http('POST', '/v1/posts', { auth: writeKey, body: { content: 'Behind the roast', media_ids: [vid], targets: [{ account_id: tt.id, options }], ...extra } });
  const code = (x) => x.json.error?.code;
  r = await post({}); assert.equal(code(r), 'invalid_options', 'privacy has no default');
  r = await post({ privacy_level: 'PUBLIC_TO_EVERYONE' }); assert.equal(code(r), 'tiktok_consent_required');
  r = await post({ privacy_level: 'PUBLIC_TO_EVERYONE', consent: true, commercial: true }); assert.match(r.json.error.message, /promotes yourself, a third party, or both/);
  r = await post({ privacy_level: 'SELF_ONLY', consent: true, commercial: true, brand_content: true }); assert.match(r.json.error.message, /cannot be set to private/);
  r = await post({ privacy_level: 'PUBLIC_TO_EVERYONE', consent: true }, { media_ids: [] }); assert.equal(code(r), 'media_required');
  r = await post({ privacy_level: 'PUBLIC_TO_EVERYONE', consent: true, auto_add_music: true }); assert.equal(code(r), 'invalid_options');

  // Video sent as a file (no verified URL prefix): chunked upload, then status polling.
  const prefix = config.tiktok.pullPrefix;
  config.tiktok.pullPrefix = '';
  try {
    r = await post({ privacy_level: 'PUBLIC_TO_EVERYONE', allow_comment: true, consent: true, commercial: true, brand_organic: true });
    assert.equal(r.status, 201, JSON.stringify(r.json));
    await tick();
    const p = (await http('GET', `/v1/posts/${r.json.id}`, { auth: writeKey })).json;
    assert.equal(p.status, 'published', JSON.stringify(p.targets));
    assert.match(p.targets[0].permalink, /^https:\/\/www\.tiktok\.com\/@kopisenja\.tiktok\/video\/\d+$/);
  } finally { config.tiktok.pullPrefix = prefix; }
  let sent = (await ttPosts()).at(-1);
  assert.equal(sent.body.source_info.source, 'FILE_UPLOAD');
  assert.deepEqual([sent.body.post_info.disable_comment, sent.body.post_info.disable_duet, sent.body.post_info.disable_stitch], [false, true, true], 'interactions stay off unless chosen');
  assert.deepEqual([sent.body.post_info.brand_organic_toggle, sent.body.post_info.brand_content_toggle], [true, false]);

  // Photos are pulled from the verified prefix; a large photo gets a 1080p copy, the original stays.
  const big = await sharp({ create: { width: 2400, height: 3000, channels: 3, background: '#335' } }).jpeg().toBuffer();
  const bigId = (await http('POST', '/v1/media/upload', { auth: writeKey, body: big, raw: true, headers: { 'content-type': 'image/jpeg' } })).json.id;
  const small = await sharp({ create: { width: 1080, height: 1350, channels: 3, background: '#a63' } }).jpeg().toBuffer();
  const smallId = (await http('POST', '/v1/media/upload', { auth: writeKey, body: small, raw: true, headers: { 'content-type': 'image/jpeg' } })).json.id;
  r = await http('POST', '/v1/posts', { auth: writeKey, body: { content: 'Two roasts #tt-moderation', media_ids: [smallId, bigId], targets: [{ account_id: tt.id, options: { privacy_level: 'MUTUAL_FOLLOW_FRIENDS', consent: true, photo_title: 'Roast day', auto_add_music: true } }] } });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  await tick();
  let p = (await http('GET', `/v1/posts/${r.json.id}`, { auth: writeKey })).json;
  assert.equal(p.status, 'published'); assert.equal(p.targets[0].permalink, null, 'no public id until TikTok moderation passes');
  sent = (await ttPosts()).at(-1);
  assert.equal(sent.body.source_info.photo_images.length, 2);
  assert.equal(sent.body.post_info.title, 'Roast day'); assert.equal(sent.body.post_info.auto_add_music, true);
  const copy = await sharp(Buffer.from(await (await fetch(sent.body.source_info.photo_images[1])).arrayBuffer())).metadata();
  assert.ok(copy.width <= 1080 && copy.height <= 1920, `${copy.width}x${copy.height}`);
  assert.equal(one('SELECT width FROM media WHERE id=?', bigId).width, 2400, 'the uploaded original is unchanged');
  for (let i = 0; i < 5 && !p.targets[0].permalink; i++) { await refreshMissingPermalinks(); p = (await http('GET', `/v1/posts/${r.json.id}`, { auth: writeKey })).json; }
  assert.match(p.targets[0].permalink || '', /tiktok\.com\/@kopisenja\.tiktok\/photo\/\d+$/);

  // A post TikTok rejects fails with its reason and can start fresh on retry.
  r = await http('POST', '/v1/posts', { auth: writeKey, body: { content: 'bad #tt-fail-format', media_ids: [smallId], targets: [{ account_id: tt.id, options: { privacy_level: 'SELF_ONLY', consent: true } }] } });
  await tick();
  p = (await http('GET', `/v1/posts/${r.json.id}`, { auth: writeKey })).json;
  assert.equal(p.status, 'failed'); assert.equal(p.targets[0].error_code, 'media_invalid_format');
  assert.equal(one('SELECT container_id FROM post_targets WHERE id=?', p.targets[0].id).container_id, null);

  // The account's privacy options are checked again at publish time.
  await fetch(`${B}/__mock/tt/simulate/creator`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ privacy_level_options: ['FOLLOWER_OF_CREATOR', 'SELF_ONLY'] }) });
  r = await post({ privacy_level: 'PUBLIC_TO_EVERYONE', consent: true });
  await tick();
  p = (await http('GET', `/v1/posts/${r.json.id}`, { auth: writeKey })).json;
  assert.equal(p.targets[0].error_code, 'invalid_options'); assert.match(p.targets[0].error_message, /no longer post with privacy/);
  await fetch(`${B}/__mock/tt/simulate/creator`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });

  // TikTok accounts stay out of the Instagram/Threads comment and insight jobs.
  const { syncAllComments, syncInsights } = await import('../src/services/engagement.js');
  if (syncAllComments) await syncAllComments();
  await syncInsights();
  assert.equal(one('SELECT status FROM accounts WHERE id=?', tt.id).status, 'active');
  // Disconnecting revokes access and forgets both tokens.
  assert.equal((await http('DELETE', `/v1/accounts/${tt.id}`)).status, 204);
  row = one('SELECT * FROM accounts WHERE id=?', tt.id);
  assert.deepEqual([row.status, row.token_enc, row.refresh_token_enc], ['disconnected', '', null]);
});

await step('media library: every file reachable past 100 (same-millisecond uploads too); cleanup never touches library or scheduled files', async () => {
  const { saveBuffer, gcMedia, purgePublishedMedia } = await import('../src/services/media.js');
  const bytes = await sharp({ create: { width: 64, height: 64, channels: 3, background: '#7a9' } }).jpeg().toBuffer();
  const made = [];
  for (let i = 0; i < 105; i++) made.push((await saveBuffer(null, bytes, { inLibrary: true, originalName: `lib-${i}.jpg` })).id);
  // Eleven of them share one timestamp, as a fast batch upload can.
  const stamp = new Date(Date.now() - 864e5).toISOString();
  for (const mid of made.slice(40, 51)) run('UPDATE media SET created_at=? WHERE id=?', stamp, mid);
  const seen = new Set();
  let cursor = null, pages = 0;
  do {
    const r = await http('GET', '/v1/media?limit=100' + (cursor ? '&cursor=' + encodeURIComponent(cursor) : ''), { auth: writeKey });
    assert.equal(r.status, 200);
    assert.ok(r.json.data.length <= 100);
    for (const m of r.json.data) { assert.ok(!seen.has(m.id), 'no file twice'); seen.add(m.id); }
    cursor = r.json.next_cursor; pages++;
  } while (cursor && pages < 20);
  assert.ok(pages >= 2, 'more than one page');
  for (const mid of made) assert.ok(seen.has(mid), `library file ${mid} reachable`);
  const small = await http('GET', '/v1/media?limit=5', { auth: writeKey });
  const tieCursor = `${stamp}~${made.slice(40, 51).sort().at(-1)}`;
  const after = await http('GET', '/v1/media?limit=100&cursor=' + encodeURIComponent(tieCursor), { auth: writeKey });
  assert.equal(after.json.data.filter((m) => made.slice(40, 51).includes(m.id)).length, 10, 'the rest of a same-millisecond batch follows the cursor');
  assert.equal(small.json.data.length, 5);
  // Automatic cleanup: library files stay, and a file used by a scheduled post stays.
  const account = one("SELECT * FROM accounts WHERE status='active' AND platform='threads'");
  // An upload taken out of the library, like a one-off post photo.
  const loose = (await http('POST', '/v1/media/upload', { auth: writeKey, body: bytes, raw: true, headers: { 'content-type': 'image/jpeg' } })).json;
  run('UPDATE media SET in_library=0 WHERE id=?', loose.id);
  run('UPDATE media SET created_at=? WHERE id IN (?,?)', new Date(Date.now() - 60 * 864e5).toISOString(), loose.id, made[0]);
  const sched = await http('POST', '/v1/posts', { auth: writeKey, body: { content: 'keep my photo', media_ids: [loose.id], scheduled_at: new Date(Date.now() + 864e5).toISOString(), targets: [{ account_id: account.id }] } });
  assert.equal(sched.status, 201, JSON.stringify(sched.json));
  gcMedia(); purgePublishedMedia();
  assert.ok(one("SELECT 1 FROM media WHERE id=? AND status='ready'", made[0]), 'an old library file is never cleaned up');
  const kept = one('SELECT * FROM media WHERE id=?', loose.id);
  assert.ok(kept && kept.status === 'ready' && fs.existsSync(kept.path), 'a file used by a scheduled post is never cleaned up');
  await http('POST', `/v1/posts/${sched.json.id}/cancel`, { auth: writeKey });
  for (const mid of made) run('DELETE FROM media WHERE id=?', mid);
});

await step('external agent API accepts private ordered media drafts and enforces ownership and scope', async () => {
  const { createUser, createApiKey } = await import('../src/auth.js');
  const { setAssignments } = await import('../src/services/scope.js');
  const rep = createUser({ email: 'agent-rep@test.id', password: 'fixture-password', name: 'Agent Rep', role: 'rep' });
  setAssignments(rep.id, [ig.id]);
  const agentKey = createApiKey(rep.id, 'Test agent', 'write').key;
  const other = createUser({ email: 'agent-other@test.id', password: 'fixture-password', name: 'Other Agent', role: 'rep' });
  setAssignments(other.id, [ig.id]);
  const otherKey = createApiKey(other.id, 'Other', 'write').key;
  const raw = await sharp({ create: { width: 1080, height: 1080, channels: 3, background: '#135' } }).jpeg().toBuffer();
  const upload = (await http('POST', '/v1/media/uploads', { auth: agentKey, body: { mime_type: 'image/jpeg', size_bytes: raw.length, in_library: false } })).json;
  assert.equal((await http('GET', `/v1/media/${upload.id}/parts`, { auth: otherKey })).status, 404);
  assert.equal((await http('PUT', `/v1/media/${upload.id}/parts/1`, { auth: otherKey, raw: true, body: raw })).status, 404);
  assert.equal((await http('POST', `/v1/media/${upload.id}/complete`, { auth: otherKey })).status, 404);
  assert.equal((await http('PUT', `/v1/media/${upload.id}/parts/1`, { auth: agentKey, raw: true, body: raw })).status, 204);
  assert.equal((await http('POST', `/v1/media/${upload.id}/complete`, { auth: agentKey })).status, 200);
  const second = (await http('POST', '/v1/media/upload?in_library=false', { auth: agentKey, raw: true, body: fs.readFileSync(path.join(tmp, 'v.mp4')), headers: { 'content-type': 'video/mp4' } })).json;
  assert.equal(second.type, 'video');
  const body = { request_id: 'external-agent-carousel', content: 'Review this carousel', media_ids: [second.id, upload.id], targets: [{ account_id: ig.id }], scheduled_at: new Date(Date.now() + 3600000).toISOString() };
  const before = one('SELECT COUNT(*) n FROM posts').n;
  let response = await http('POST', '/v1/agent/drafts', { auth: agentKey, body });
  assert.equal(response.status, 201, JSON.stringify(response.json));
  const draft = response.json;
  assert.deepEqual(draft.media_ids, body.media_ids);
  assert.equal(draft.status, 'pending'); assert.match(draft.compose_url, /ai_draft=/);
  assert.equal(one('SELECT COUNT(*) n FROM posts').n, before, 'a draft never schedules or publishes');
  assert.equal((await http('POST', '/v1/agent/drafts', { auth: agentKey, body })).status, 200);
  assert.equal((await http('POST', '/v1/agent/drafts', { auth: agentKey, body: { ...body, content: 'different' } })).status, 409);
  assert.equal((await http('POST', '/v1/agent/drafts', { auth: readKey, body })).status, 403);
  assert.equal((await http('GET', `/v1/agent/drafts/${draft.id}`, { auth: otherKey })).status, 404);
  assert.equal((await http('POST', '/v1/agent/drafts', { auth: otherKey, body })).status, 404);
  assert.equal((await http('POST', '/v1/agent/drafts', { auth: agentKey, body: { ...body, request_id: 'outside-scope', targets: [{ account_id: th.id }] } })).status, 404);
  assert.ok((await http('GET', '/v1/agent/drafts', { auth: agentKey })).json.data.some(d => d.id === draft.id));
  const scheduled = await http('POST', '/v1/posts', { auth: agentKey, body, headers: { 'Idempotency-Key': 'agent-mixed-scheduled' } });
  assert.equal(scheduled.status, 201, JSON.stringify(scheduled.json));
  assert.equal(scheduled.json.status, 'scheduled');
  assert.deepEqual(scheduled.json.media_ids, body.media_ids);
  await tick();
  assert.equal((await http('GET', `/v1/posts/${scheduled.json.id}`, { auth: agentKey })).json.status, 'scheduled');
  assert.equal((await http('DELETE', `/v1/posts/${scheduled.json.id}`, { auth: agentKey })).status, 200);
  run("UPDATE ai_drafts SET status='cancelled' WHERE id=?", draft.id);
  assert.equal((await fetch(`http://localhost:${PORT}/openapi.json`)).status, 200);
});

let commentId;
await step('comments: sync, reply, hide, status', async () => {
  const s = await http('POST', '/v1/comments/sync', { auth: writeKey });
  assert.ok(s.json.synced >= 3, `synced ${s.json.synced}`);
  let r = await http('GET', `/v1/comments?post_id=${post1}`, { auth: readKey });
  assert.ok(r.json.data.length >= 3); commentId = r.json.data.find((c) => c.platform === 'instagram').id;
  r = await http('POST', `/v1/comments/${commentId}/reply`, { auth: writeKey, body: { message: 'Halo Kak! Buka jam 7 pagi ☕' } });
  assert.equal(r.json.comment.reply_status, 'replied');
  const thc = (await http('GET', `/v1/comments?post_id=${post1}`)).json.data.find((c) => c.platform === 'threads');
  r = await http('POST', `/v1/comments/${thc.id}/reply`, { auth: writeKey, body: { message: 'Boleh banget!' } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  r = await http('POST', `/v1/comments/${thc.id}/hide`, { auth: writeKey, body: { hidden: true } });
  assert.equal(r.json.hidden, true);
  await http('POST', '/v1/comments/sync', { auth: writeKey });
  const still = (await http('GET', `/v1/comments?post_id=${post1}&reply_status=all`)).json.data.find((c) => c.id === commentId);
  assert.equal(still.reply_status, 'replied', 'resync keeps replied status');
  r = await http('PATCH', `/v1/comments/${still.id}`, { auth: writeKey, body: { reply_status: 'ignored' } });
  assert.equal(r.json.reply_status, 'ignored');
});

await step('insights sync + read', async () => {
  const r = await http('POST', '/v1/insights/sync', { auth: writeKey });
  assert.equal(r.json.ok, true);
  const a = await http('GET', `/v1/accounts/${ig.id}/insights`, { auth: readKey });
  assert.equal(a.json.days.length, 1); assert.equal(a.json.followers_count, 1234);
  const p = await http('GET', `/v1/posts/${post1}/insights`, { auth: readKey });
  assert.ok(p.json.targets[0].metrics);
  const again = await http('POST', '/v1/insights/sync', { auth: writeKey });
  assert.equal(again.json.error.code, 'rate_limited');
});

let oauthAccess, oauthRefresh, oauthReadAccess;
async function oauthFlow(scope) {
  const reg = await http('POST', '/oauth/register', { body: { client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] } });
  const clientId = reg.json.client_id;
  const verifier = crypto.randomBytes(32).toString('base64url');
  const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
  const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', code_challenge: challenge, code_challenge_method: 'S256', state: 'xyz', scope: 'read write' });
  const page = await http('GET', `/oauth/authorize?${q}`);
  assert.equal(page.status, 200); assert.match(page.json, /ingin mengakses LRMsmm/);
  const csrf = page.json.match(/name="csrf" value="([^"]+)"/)[1];
  const form = new URLSearchParams({ client_id: clientId, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', state: 'xyz', code_challenge: challenge, code_challenge_method: 'S256', csrf, scope, decision: 'allow' });
  const res = await fetch(`${B}/oauth/authorize`, { method: 'POST', headers: { cookie, 'content-type': 'application/x-www-form-urlencoded' }, body: form, redirect: 'manual' });
  const loc = new URL(res.headers.get('location'));
  assert.equal(loc.searchParams.get('state'), 'xyz');
  const tok = await fetch(`${B}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: loc.searchParams.get('code'), code_verifier: verifier, client_id: clientId, redirect_uri: 'https://claude.ai/api/mcp/auth_callback' }) });
  return tok.json();
}

await step('OAuth 2.1 + PKCE + DCR flow (as Claude connector)', async () => {
  const t = await oauthFlow('read write');
  assert.ok(t.access_token, JSON.stringify(t)); assert.equal(t.scope, 'read write');
  oauthAccess = t.access_token; oauthRefresh = t.refresh_token;
  const ref = await fetch(`${B}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: oauthRefresh }) }).then((r) => r.json());
  assert.ok(ref.access_token); oauthAccess = ref.access_token;
  const reuse = await fetch(`${B}/oauth/token`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: oauthRefresh }) });
  assert.equal(reuse.status, 400, 'refresh tokens rotate');
  oauthReadAccess = (await oauthFlow('read')).access_token;
});

await step('an OAuth token may not reach admin reads or destructive routes over REST', async () => {
  // The MCP server gives an OAuth principal exactly submit_post_draft,
  // send_message and reply_to_comment. REST honours the same token, so it must
  // not grant more. It used to: the gate denylisted /posts and nothing else, so
  // a connected AI app could disconnect an account and read the whole audit log.
  const oauth = (path, method = 'GET', body) => http(method, path, { auth: oauthAccess, body });

  const audit = await oauth('/v1/admin/audit?limit=1');
  assert.equal(audit.status, 403, 'the cross-member audit log is not an AI surface');
  assert.equal((await oauth('/v1/admin/overview')).status, 403);
  assert.equal((await oauth('/v1/api-keys')).status, 403, 'nor is the API key list');

  const acc = (await oauth('/v1/accounts')).json.data[0];
  assert.ok(acc, 'an account exists to attempt the destructive call against');
  const del = await oauth(`/v1/accounts/${acc.id}`, 'DELETE');
  assert.equal(del.status, 403, 'disconnecting an account is not an AI surface');
  assert.equal((await oauth(`/v1/accounts/${acc.id}`)).status, 200, 'and the account survives');

  // The three capabilities the design does grant stay reachable.
  const draft = await oauth('/v1/agent/drafts', 'POST', {});
  assert.notEqual(draft.status, 403, 'draft submission stays open to an AI app');
});

await step('MCP 401 advertises resource metadata', async () => {
  const r = await fetch(`${B}/mcp`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  assert.equal(r.status, 401); assert.match(r.headers.get('www-authenticate'), /resource_metadata=/);
});

async function mcp(token) {
  const c = new Client({ name: 'test', version: '1' });
  await c.connect(new StreamableHTTPClientTransport(new URL(`${B}/mcp`), { requestInit: { headers: { authorization: `Bearer ${token}` } } }));
  return c;
}

await step('MCP OAuth delivers images and caption as a private draft; only dashboard approval creates a post', async () => {
  const c = await mcp(oauthAccess);
  const names = (await c.listTools()).tools.map(t => t.name);
  for (const name of ['list_accounts','submit_post_draft','reply_to_comment','list_comments']) assert.ok(names.includes(name));
  for (const name of ['create_post','publish_now','retry_post','update_scheduled_post']) assert.ok(!names.includes(name));
  const before = one('SELECT COUNT(*) n FROM posts').n;
  const image = await sharp({ create: { width: 1080, height: 1080, channels: 3, background: '#357' } }).png().toBuffer();
  const args = { request_id: 'oauth-image-fixture', content: 'Final caption from ChatGPT', images: [{ base64: image.toString('base64') }], targets: [{ account_id: ig.id }, { account_id: th.id }] };
  const r1 = JSON.parse((await c.callTool({ name: 'submit_post_draft', arguments: args })).content[0].text);
  assert.equal(r1.draft.status, 'pending'); assert.equal(r1.draft.media.length, 1);
  assert.equal(r1.draft.media[0].mime_type, 'image/jpeg');
  assert.equal(one('SELECT COUNT(*) n FROM posts').n, before);
  assert.match(r1.compose_url, /compose\?ai_draft=/);
  const again = JSON.parse((await c.callTool({ name: 'submit_post_draft', arguments: args })).content[0].text);
  assert.equal(again.draft.id, r1.draft.id);
  const conflict = await c.callTool({ name: 'submit_post_draft', arguments: { ...args, content: 'changed without new request id' } });
  assert.equal(conflict.isError, true);
  assert.equal(JSON.parse(conflict.content[0].text).error.code, 'idempotency_conflict');
  assert.equal((await http('GET', '/v1/ai/drafts/' + r1.draft.id)).status, 200);
  const body = { ai_draft_id: r1.draft.id, content: r1.draft.content, media_ids: r1.draft.media_ids, targets: r1.draft.targets,
    scheduled_at: new Date(Date.now() + 3600000).toISOString() };
  assert.equal((await http('POST', '/v1/posts', { auth: oauthAccess, body })).status, 403);
  const approved = await http('POST', '/v1/posts', { body });
  assert.equal(approved.status, 201); assert.equal(approved.json.status, 'scheduled');
  assert.equal((await http('POST', '/v1/posts', { body })).json.id, approved.json.id);
  assert.equal(one('SELECT COUNT(*) n FROM posts').n, before + 1);
  const bad = await c.callTool({ name: 'submit_post_draft', arguments: { ...args, request_id: 'unsafe-url-fixture', images: [{ url: 'https://127.0.0.1/private' }] } });
  assert.equal(bad.isError, true);
  const beforeFiles = fs.readdirSync(path.join(tmp, 'media')).length;
  const corrupt = await c.callTool({ name: 'submit_post_draft', arguments: { ...args, request_id: 'corrupt-image-fixture', images: [{ base64: Buffer.from([255,216,255,0,0,0,0,0]).toString('base64') }] } });
  assert.equal(corrupt.isError, true);
  assert.equal(fs.readdirSync(path.join(tmp, 'media')).length, beforeFiles, 'Failed imports clean their temporary files');
  await c.close();
});

await step('MCP (OAuth, read-only): write tools hidden', async () => {
  const c = await mcp(oauthReadAccess);
  const names = (await c.listTools()).tools.map((t) => t.name);
  assert.ok(names.includes('list_posts')); assert.ok(!names.includes('create_post')); assert.ok(!names.includes('submit_post_draft'));
  await c.close();
});

await step('personal OAuth isolates AI drafts and images between members and revokes new handoffs', async () => {
  const member = (await http('POST', '/v1/users', { body: { email: 'ai-member@fixture.id', password: 'fixture-password', role: 'rep', account_ids: [ig.id] } })).json;
  const other = (await http('POST', '/v1/users', { body: { email: 'ai-other@fixture.id', password: 'fixture-password', role: 'rep', account_ids: [ig.id] } })).json;
  const ownerCookie = cookie;
  let personalCookie, otherCookie, token, draft, connectionId;
  await asCookie('', async () => { await http('POST', '/auth/login', { body: { email: member.email, password: 'fixture-password' } }); personalCookie = cookie; token = (await oauthFlow('read write')).access_token; });
  await asCookie('', async () => { await http('POST', '/auth/login', { body: { email: other.email, password: 'fixture-password' } }); otherCookie = cookie; });
  const repKey = await asCookie(personalCookie, async () => (await http('POST', '/v1/api-keys', { body: { name: 'not-for-AI', scope: 'write' } })).json.key);
  await assert.rejects(mcp(repKey), 'Representative MCP requires personal OAuth');
  const c = await mcp(token);
  const image = await sharp({ create: { width: 1080, height: 1080, channels: 3, background: '#456' } }).jpeg().toBuffer();
  const args = { request_id: 'member-image-fixture', content: 'Private AI caption', images: [{ base64: image.toString('base64') }], targets: [{ account_id: ig.id }] };
  draft = JSON.parse((await c.callTool({ name: 'submit_post_draft', arguments: args })).content[0].text).draft;
  assert.ok(draft.id); assert.equal(draft.status, 'pending');
  await asCookie(personalCookie, async () => {
    const status = (await http('GET', '/v1/ai/connection')).json;
    assert.equal(status.connected, true); connectionId = status.apps[0].id;
    assert.equal((await http('GET', '/v1/ai/drafts')).json.data.length, 1);
    assert.equal((await http('DELETE', '/v1/media/' + draft.media_ids[0])).status, 409, 'Pending drafts retain their images');
  });
  await asCookie(otherCookie, async () => {
    assert.equal((await http('GET', '/v1/ai/connection')).json.connected, false);
    assert.deepEqual((await http('GET', '/v1/ai/drafts')).json.data, []);
    assert.equal((await http('GET', '/v1/ai/drafts/' + draft.id)).status, 404);
    assert.equal((await http('GET', '/v1/media/' + draft.media_ids[0])).status, 404);
    assert.equal((await http('POST', '/v1/posts', { body: { ai_draft_id: draft.id, content: 'stolen', targets: draft.targets, media_ids: draft.media_ids } })).status, 404);
    assert.equal((await http('POST', '/v1/posts', { body: { content: 'stolen', targets: draft.targets, media_ids: draft.media_ids } })).status, 404);
  });
  const forbidden = await c.callTool({ name: 'submit_post_draft', arguments: { ...args, request_id: 'unassigned-fixture', targets: [{ account_id: th.id }] } });
  assert.equal(forbidden.isError, true);
  await http('PUT', '/v1/users/' + member.id + '/accounts', { body: { account_ids: [] } });
  await asCookie(personalCookie, async () => assert.equal((await http('GET', '/v1/ai/drafts/' + draft.id)).status, 404));
  await asCookie(personalCookie, async () => { await http('DELETE', '/v1/ai/connections/' + connectionId); assert.equal((await http('GET', '/v1/ai/connection')).json.connected, false); });
  await assert.rejects(c.callTool({ name: 'list_accounts', arguments: {} }));
  await c.close();
  assert.equal(cookie, ownerCookie);
});

await step('MCP with API key (Claude Code / Cursor style)', async () => {
  const c = await mcp(writeKey);
  const r = JSON.parse((await c.callTool({ name: 'list_posts', arguments: { limit: 3 } })).content[0].text);
  assert.equal(r.data.length, 3);
  await c.close();
});


// ---------------- roles, messages, realtime, audit ----------------
async function asCookie(c, fn) { const saved = cookie; cookie = c; try { return await fn(); } finally { cookie = saved; } }
let sp, repCookie = '', repId;

await step('roles: Representative only sees and acts on assigned accounts', async () => {
  await followConnect('instagram', 'sunrisepadel');
  sp = (await http('GET', '/v1/accounts')).json.data.find((a) => a.username === 'sunrisepadel');
  const u = await http('POST', '/v1/users', { body: { email: 'rep@hrgroup.id', password: 'rahasia123', name: 'Rep Kopi', role: 'rep', account_ids: [ig.id] } });
  assert.equal(u.status, 201, JSON.stringify(u.json)); assert.deepEqual(u.json.account_ids, [ig.id]); repId = u.json.id;
  const ownerCookie = cookie; cookie = '';
  await http('POST', '/auth/login', { body: { email: 'rep@hrgroup.id', password: 'rahasia123' } });
  repCookie = cookie; cookie = ownerCookie;
  await asCookie(repCookie, async () => {
    const acc = (await http('GET', '/v1/accounts')).json.data;
    assert.deepEqual(acc.map((a) => a.id), [ig.id]);
    const r = await http('POST', '/v1/posts', { body: { content: 'x', media_ids: [imgId], targets: [{ account_id: sp.id }] } });
    assert.equal(r.status, 404, 'cannot post to unassigned account');
    assert.equal((await http('GET', '/v1/users')).status, 403);
    assert.equal((await http('GET', '/v1/admin/audit')).status, 403);
    assert.equal((await http('GET', `/v1/accounts/${sp.id}/insights`)).status, 404);
    const cm = (await http('GET', '/v1/comments?reply_status=all')).json.data;
    assert.ok(cm.every((c) => c.account_id === ig.id));
  });
  const at = new Date(Date.now() + 3600_000).toISOString();
  const both = (await http('POST', '/v1/posts', { body: { content: 'Bareng', media_ids: [imgId], targets: [{ account_id: ig.id }, { account_id: sp.id }], scheduled_at: at } })).json;
  const onlySp = (await http('POST', '/v1/posts', { body: { content: 'Padel only', media_ids: [imgId], targets: [{ account_id: sp.id }], scheduled_at: at } })).json;
  await asCookie(repCookie, async () => {
    assert.equal((await http('GET', `/v1/posts/${both.id}`)).status, 200, 'can view shared post');
    assert.equal((await http('DELETE', `/v1/posts/${both.id}`)).status, 403, 'cannot cancel post touching other accounts');
    assert.equal((await http('GET', `/v1/posts/${onlySp.id}`)).status, 404, 'cannot see other account post');
    const list = (await http('GET', '/v1/posts?limit=100')).json.data.map((p) => p.id);
    assert.ok(list.includes(both.id) && !list.includes(onlySp.id));
    const r = await http('POST', '/v1/posts', { body: { content: 'Rep post', media_ids: [imgId], targets: [{ account_id: ig.id }], scheduled_at: at } });
    assert.equal(r.status, 201);
    assert.equal((await http('DELETE', `/v1/posts/${r.json.id}`)).json.status, 'cancelled');
  });
  await http('DELETE', `/v1/posts/${both.id}`); await http('DELETE', `/v1/posts/${onlySp.id}`);
  const upd = await http('PUT', `/v1/users/${repId}/accounts`, { body: { account_ids: [ig.id, sp.id] } });
  assert.equal(upd.json.account_ids.length, 2);
  await asCookie(repCookie, async () => assert.equal((await http('GET', '/v1/accounts')).json.data.length, 2));
  const last = await http('PATCH', `/v1/users/${(await http('GET', '/v1/me')).json.user.id}`, { body: { role: 'rep' } });
  assert.equal(last.status, 400, 'owner cannot demote self');
});

let rinaConv;
await step('messages: sync Instagram DMs, needs-reply + overdue > 5 min', async () => {
  const s = await http('POST', '/v1/messages/sync', { auth: undefined });
  assert.ok(s.json.new_messages >= 3, JSON.stringify(s.json));
  assert.deepEqual(s.json.errors, []);
  assert.equal(s.json.synced_accounts, 2);
  const list = (await http('GET', `/v1/conversations?account_id=${ig.id}`)).json.data;
  rinaConv = list.find((c) => c.participant.username === 'rina.ardhani');
  assert.ok(rinaConv, JSON.stringify(list)); assert.ok(rinaConv.waiting_minutes >= 11); assert.equal(rinaConv.can_reply, true);
  assert.ok(!list.find((c) => c.participant.username === 'bayu_w'), 'replied conversation not in needs_reply');
  const u = (await http('GET', '/v1/messages/unreplied')).json;
  assert.ok(u.overdue >= 2, JSON.stringify(u)); // one per IG account (kopisenja + sunrisepadel)
  const st = (await http('GET', '/v1/stats')).json; assert.equal(st.messages_overdue, u.overdue);
});

await step('team assignments restrict DM history and sync status immediately across multiple Instagram accounts', async () => {
  const conversations = (await http('GET', `/v1/conversations?filter=all&account_id=${sp.id}`)).json.data;
  const convId = conversations[0].id;
  await asCookie(repCookie, async () => {
    const status = (await http('GET', '/v1/messages/sync-status')).json.data;
    assert.deepEqual(new Set(status.map(a => a.account_id)), new Set([ig.id, sp.id]));
    assert.ok(status.every(a => a.status === 'ok' && a.last_success));
    assert.equal((await http('GET', `/v1/conversations/${convId}`)).status, 200);
    assert.equal((await http('PUT', `/v1/users/${repId}/accounts`, { body: { account_ids: [] } })).status, 403);
  });
  await http('PUT', `/v1/users/${repId}/accounts`, { body: { account_ids: [ig.id] } });
  await asCookie(repCookie, async () => {
    assert.deepEqual((await http('GET', '/v1/messages/sync-status')).json.data.map(a => a.account_id), [ig.id]);
    assert.equal((await http('GET', `/v1/conversations/${convId}`)).status, 404);
    assert.equal((await http('POST', `/v1/conversations/${convId}/messages`, { body: { text: 'must not send' } })).status, 404);
    assert.equal((await http('POST', '/v1/messages/sync', { body: { account_id: sp.id } })).status, 404);
  });
  await http('PUT', `/v1/users/${repId}/accounts`, { body: { account_ids: [ig.id, sp.id] } });
});

await step('messages: reply clears it; Human Agent tag from 24h to 7 days; done/open', async () => {
  const r = await http('POST', `/v1/conversations/${rinaConv.id}/messages`, { body: { text: 'Masih ada Kak, jam 08.00 dan 10.00 ✨' } });
  assert.equal(r.status, 201, JSON.stringify(r.json)); assert.equal(r.json.needs_reply, false);
  assert.equal(r.json.messages.at(-1).direction, 'out'); assert.equal(r.json.messages.at(-1).sent_by, 'Reyner');
  const all2 = (await http('GET', `/v1/conversations?filter=all&account_id=${ig.id}`)).json.data;
  const bayu = all2.find((c) => c.participant.username === 'bayu_w');
  const agentSwitch = (body) => fetch(`${B}/__mock/ig/simulate/human-agent`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((x) => x.json());
  run('UPDATE conversations SET last_inbound_at=? WHERE id=?', new Date(Date.now() - 2 * 864e5).toISOString(), bayu.id);
  const listed = (await http('GET', `/v1/conversations?filter=all&account_id=${ig.id}`)).json.data.find((c) => c.id === bayu.id);
  assert.equal(listed.can_reply, true); assert.equal(listed.reply_mode, 'human_agent');
  assert.ok(Date.parse(listed.reply_window_ends_at) - Date.now() > 4.9 * 864e5, 'the window runs to 7 days after the last customer message');
  // Meta has not enabled the tag: the person learns why and what to do.
  await agentSwitch({ enabled: false });
  const refused = await http('POST', `/v1/conversations/${bayu.id}/messages`, { body: { text: 'halo' } });
  assert.equal(refused.status, 422); assert.equal(refused.json.error.code, 'human_agent_unavailable');
  assert.match(refused.json.error.message, /Human Agent/);
  await agentSwitch({ enabled: true });
  const tagged = await http('POST', `/v1/conversations/${bayu.id}/messages`, { body: { text: 'halo, maaf baru balas' } });
  assert.equal(tagged.status, 201, JSON.stringify(tagged.json));
  assert.equal((await agentSwitch({ enabled: true })).last_tag, 'HUMAN_AGENT');
  run('UPDATE conversations SET last_inbound_at=? WHERE id=?', new Date(Date.now() - 8 * 864e5).toISOString(), bayu.id);
  const late = await http('POST', `/v1/conversations/${bayu.id}/messages`, { body: { text: 'halo' } });
  assert.equal(late.json.error.code, 'messaging_window_closed');
  assert.equal((await http('GET', `/v1/conversations/${bayu.id}`)).json.can_reply, false);
  const spConv = (await http('GET', `/v1/conversations?account_id=${sp.id}`)).json.data[0];
  assert.equal((await http('PATCH', `/v1/conversations/${spConv.id}`, { body: { status: 'done' } })).json.status, 'done');
  assert.equal((await http('GET', '/v1/messages/unreplied')).json.overdue, 0);
});

await step('replies carry the staff signature and land in the Reply Audit with response time', async () => {
  const meId = (await http('GET', '/v1/me')).json.user.id;
  const upd = await http('PATCH', `/v1/users/${meId}`, { body: { name: 'Reyner Liando', branch: 'Daily Dose' } });
  assert.equal(upd.json.signature, '- R.L - Daily Dose');
  assert.equal((await http('GET', '/v1/me')).json.user.signature, '- R.L - Daily Dose');
  // A customer writes, waits, then gets an answer.
  const inAt = new Date(Date.now() - 125_000).toISOString();
  run("UPDATE messages SET sent_at=? WHERE conversation_id=? AND direction='out'", new Date(Date.now() - 600_000).toISOString(), rinaConv.id);
  run("INSERT INTO messages(id,conversation_id,platform_message_id,direction,text,sent_at) VALUES('msg_wait','" + rinaConv.id + "','mid_wait','in','Bisa reschedule?',?)", inAt);
  run('UPDATE conversations SET last_inbound_at=? WHERE id=?', inAt, rinaConv.id);
  const r = await http('POST', `/v1/conversations/${rinaConv.id}/messages`, { body: { text: 'Bisa Kak, kami bantu jadwalkan ulang.' } });
  assert.equal(r.status, 201, JSON.stringify(r.json));
  assert.equal(r.json.messages.at(-1).text, 'Bisa Kak, kami bantu jadwalkan ulang.\n\n- R.L - Daily Dose', 'the signature is added below the message');
  // Sending text that already ends with the signature does not double it.
  run('UPDATE conversations SET last_inbound_at=? WHERE id=?', new Date().toISOString(), rinaConv.id);
  const again = await http('POST', `/v1/conversations/${rinaConv.id}/messages`, { body: { text: 'Siap.\n\n- R.L - Daily Dose' } });
  assert.ok(!/Daily Dose[\s\S]*Daily Dose/.test(again.json.messages.at(-1).text));
  // A comment reply is signed and logged too.
  const cmt = (await http('GET', `/v1/comments?account_id=${ig.id}&reply_status=all`)).json.data.find((c) => c.platform === 'instagram' && !c.from_self);
  const cr = await http('POST', `/v1/comments/${cmt.id}/reply`, { body: { message: 'Terima kasih Kak!' } });
  assert.equal(cr.status, 200, JSON.stringify(cr.json));
  const log = await http('GET', '/v1/reply-log');
  assert.equal(log.status, 200);
  const dm = log.json.data.find((x) => x.kind === 'dm' && x.text.startsWith('Bisa Kak'));
  assert.ok(dm, 'the DM is in the audit');
  assert.equal(dm.user_name, 'Reyner Liando'); assert.equal(dm.branch, 'Daily Dose');
  assert.equal(dm.account_username, ig.username); assert.equal(dm.customer, 'rina.ardhani');
  assert.ok(dm.response_seconds >= 120 && dm.response_seconds < 300, `response time from the first unanswered message (${dm.response_seconds}s)`);
  const c = log.json.data.find((x) => x.kind === 'comment');
  assert.match(c.text, /- R\.L - Daily Dose$/);
  const me = log.json.summary.find((s) => s.name === 'Reyner Liando');
  assert.ok(me && me.replies >= 3 && me.median_response_seconds != null);
  // KPI: the DM answered in ~2 minutes scores 10; the follow-up "Siap." scores nothing.
  assert.equal(dm.kpi_points, 10);
  const follow = log.json.data.find((x) => x.kind === 'dm' && x.text.startsWith('Siap.'));
  assert.equal(follow.response_seconds, null); assert.equal(follow.kpi_points, 0);
  assert.ok(me.kpi_points >= 10 && me.scored_replies < me.replies);
  assert.deepEqual(log.json.kpi_tiers.map((t) => t.points), [10, 7, 4, 2, 1]);
  assert.equal((await http('GET', '/v1/reply-log?kind=sms')).status, 400);
  await http('PATCH', `/v1/users/${meId}`, { body: { name: 'Reyner', branch: '' } });
});

await step('webhooks: verify challenge, reject bad signature', async () => {
  const v = await fetch(`${B}/webhooks/instagram?hub.mode=subscribe&hub.verify_token=lrmsmm-verify&hub.challenge=12345`).then((r) => r.text());
  assert.equal(v, '12345');
  assert.equal((await fetch(`${B}/webhooks/instagram?hub.mode=subscribe&hub.verify_token=salah&hub.challenge=1`)).status, 403);
  const bad = await fetch(`${B}/webhooks/instagram`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-hub-signature-256': 'sha256=00' }, body: '{}' });
  assert.equal(bad.status, 401);
});

await step('real-time: inbound DM via signed webhook is pushed to dashboard (SSE)', async () => {
  const ctrl = new AbortController();
  const res = await fetch(`${B}/v1/events`, { headers: { cookie: repCookie }, signal: ctrl.signal });
  const reader = res.body.getReader(); const dec = new TextDecoder();
  let buf = '';
  const got = (async () => {
    for (;;) { const { value, done } = await reader.read(); if (done) break; buf += dec.decode(value); if (buf.includes('event: message.new')) return true; }
  })();
  await new Promise((r) => setTimeout(r, 100));
  const sim = await fetch(`${B}/__mock/ig/simulate/dm`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ owner: 'kopisenja', owner_id: ig.platform_user_id, from: 'dewi.s', text: 'Bisa booking buat 4 orang?' }) }).then((r) => r.json());
  assert.equal(sim.webhook_status, 200);
  const ok = await Promise.race([got, new Promise((r) => setTimeout(() => r(false), 5000))]);
  ctrl.abort();
  assert.equal(ok, true, 'SSE message.new received');
  const dewi = (await http('GET', `/v1/conversations?account_id=${ig.id}`)).json.data.find((c) => c.participant.username === 'dewi.s');
  assert.ok(dewi?.needs_reply);
  assert.equal((await http('GET', '/v1/messages/unreplied')).json.overdue, 0, 'fresh message not yet overdue');
  assert.ok((await http('GET', '/v1/messages/unreplied?older_than=0')).json.overdue >= 1);
});

await step('MCP: list_conversations + send_message', async () => {
  const c = await mcp(oauthAccess);
  const list = JSON.parse((await c.callTool({ name: 'list_conversations', arguments: {} })).content[0].text);
  assert.match(list._notice, /UNTRUSTED/);
  const dewi = list.data.find((x) => x.participant.username === 'dewi.s');
  const sent = JSON.parse((await c.callTool({ name: 'send_message', arguments: { conversation_id: dewi.id, text: 'Bisa Kak, untuk jam berapa?' } })).content[0].text);
  assert.equal(sent.needs_reply, false);
  await c.close();
});

await step('resumable chunked upload + storage usage', async () => {
  const big = Buffer.concat([await sharp({ create: { width: 1080, height: 1080, channels: 3, background: '#357' } }).jpeg().toBuffer(), Buffer.alloc(9 * 1024 * 1024 - 200000)]);
  const sz = (await sharp({ create: { width: 1080, height: 1080, channels: 3, background: '#357' } }).jpeg().toBuffer()).length;
  const buf = big.subarray(0, Math.min(big.length, 7 * 1024 * 1024)); // < 8MB image limit
  const up = (await http('POST', '/v1/media/uploads', { body: { mime_type: 'image/jpeg', size_bytes: buf.length } })).json;
  assert.equal(up.part_count, 1);
  assert.deepEqual((await http('GET', `/v1/media/${up.id}/parts`)).json.received, []);
  await http('PUT', `/v1/media/${up.id}/parts/1`, { body: buf, raw: true, headers: { 'content-type': 'application/octet-stream' } });
  assert.deepEqual((await http('GET', `/v1/media/${up.id}/parts`)).json.received, [1]);
  assert.ok(sz > 0);
  const u = (await http('GET', '/v1/media/usage')).json;
  assert.ok(u.used_bytes > 0 && u.files > 0);
});

await step('audit log records who did what', async () => {
  const a = (await http('GET', '/v1/admin/audit?limit=200')).json.data;
  const acts = new Set(a.map((x) => x.action));
  for (const k of ['account.connect', 'post.publish', 'post.schedule', 'message.send', 'user.create', 'user.assign', 'comment.reply', 'api_key.create']) assert.ok(acts.has(k), `missing ${k}`);
  assert.ok(a.some((x) => x.action === 'message.send' && x.via === 'oauth'), 'AI actions attributed');
  const ov = (await http('GET', '/v1/admin/overview')).json; assert.ok(ov.webhooks.received >= 1);
  const fp = (await http('GET', '/v1/admin/failed-posts')).json; assert.ok(Array.isArray(fp.data));
});

await step('password change revokes API keys and AI access', async () => {
  const r = await http('POST', '/auth/password', { body: { current: 'rahasia123', next: 'rahasiabaru123' } });
  assert.equal(r.json.ok, true);
  assert.equal((await http('GET', '/v1/me', { auth: writeKey })).status, 401);
  assert.equal((await http('GET', '/v1/me', { auth: oauthAccess })).status, 401);
});

await step('company membership grants multiple accounts, preserves direct grants, and revokes DM/API access immediately', async () => {
  const firstCompany = await http('POST', '/v1/companies', { body: { name: 'Company Alpha' } });
  const secondCompany = await http('POST', '/v1/companies', { body: { name: 'Company Beta' } });
  assert.equal(firstCompany.status, 201); assert.equal(secondCompany.status, 201);
  const alpha = firstCompany.json.id, beta = secondCompany.json.id;
  await http('PUT', `/v1/accounts/${ig.id}/company`, { body: { company_id: alpha } });
  await http('PUT', `/v1/accounts/${th.id}/company`, { body: { company_id: alpha } });
  await http('PUT', `/v1/accounts/${sp.id}/company`, { body: { company_id: beta } });
  const member = await http('POST', '/v1/users', { body: { email: 'companies@fixture.id', password: 'fixture-password', role: 'rep', company_ids: [alpha, beta] } });
  assert.equal(member.status, 201);
  assert.deepEqual(new Set(member.json.company_ids), new Set([alpha, beta]));
  let memberCookie;
  await asCookie('', async () => { await http('POST', '/auth/login', { body: { email: 'companies@fixture.id', password: 'fixture-password' } }); memberCookie = cookie; });
  await asCookie(memberCookie, async () => {
    assert.equal((await http('GET', '/v1/accounts')).json.data.length, 3);
    assert.equal((await http('GET', '/v1/companies')).json.data.length, 2);
    assert.equal((await http('POST', '/v1/companies', { body: { name: 'forbidden' } })).status, 403);
    assert.equal((await http('PUT', `/v1/accounts/${ig.id}/company`, { body: { company_id: beta } })).status, 403);
  });
  const pending = await asCookie(memberCookie, async () => (await http('POST', '/v1/posts', { body: { content: 'Revoked company schedule', targets: [{ account_id: th.id }], scheduled_at: new Date(Date.now() + 3600000).toISOString() } })).json);
  await http('PATCH', `/v1/users/${member.json.id}`, { body: { company_ids: [beta] } });
  await asCookie(memberCookie, async () => {
    assert.deepEqual((await http('GET', '/v1/accounts')).json.data.map(a => a.id), [sp.id]);
    assert.equal((await http('GET', `/v1/accounts/${ig.id}`)).status, 404);
    assert.equal((await http('POST', `/v1/accounts/${ig.id}/profile`)).status, 404);
    assert.equal((await http('POST', '/v1/messages/sync', { body: { account_id: ig.id } })).status, 404);
    assert.deepEqual((await http('GET', '/v1/companies')).json.data.map(c => c.id), [beta]);
  });
  run('UPDATE post_targets SET run_at=? WHERE post_id=?', new Date(Date.now() - 1000).toISOString(), pending.id);
  await tick();
  assert.equal((await http('GET', `/v1/posts/${pending.id}`)).json.targets[0].error_code, 'access_revoked');
  // Existing direct account assignments survive company grouping and moves.
  await asCookie(repCookie, async () => assert.equal((await http('GET', `/v1/accounts/${ig.id}`)).status, 200));
  await http('PUT', `/v1/accounts/${ig.id}/company`, { body: { company_id: beta } });
  await asCookie(memberCookie, async () => assert.equal((await http('GET', `/v1/accounts/${ig.id}`)).status, 200));
  await http('PUT', `/v1/accounts/${ig.id}/company`, { body: { company_id: alpha } });
  const refreshed = await http('POST', `/v1/accounts/${ig.id}/profile`);
  assert.equal(refreshed.status, 200); assert.ok(refreshed.json.name);
  assert.equal(refreshed.json.company_id, alpha);
});

await step('polling without webhooks: new DMs and comments arrive within a minute, no duplicates', async () => {
  const { syncAllMessages } = await import('../src/services/messages.js');
  const { syncRecentComments } = await import('../src/services/engagement.js');
  const mock = (p, body) => fetch(`http://localhost:${PORT}/__mock${p}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then((r) => r.json());
  // A DM Meta does not push (the app is not Live): the 1-minute poll stores it once.
  const sim = await mock('/ig/simulate/dm', { owner: ig.username, owner_id: ig.platform_user_id, from: 'polling_customer', text: 'Halo, masih buka?', webhook: false });
  assert.equal(sim.webhook_status, null);
  await syncAllMessages();
  const count = () => one('SELECT COUNT(*) n FROM messages WHERE platform_message_id=?', sim.mid).n;
  assert.equal(count(), 1, 'the polled DM is in the inbox');
  await syncAllMessages();
  assert.equal(count(), 1, 'a second poll does not duplicate it');
  // A new comment on a published post, also without a webhook.
  const media = one("SELECT platform_post_id FROM post_targets WHERE post_id=? AND account_id=?", post1, ig.id).platform_post_id;
  await syncRecentComments(); // baseline of comment counts
  const c = await mock('/ig/simulate/comment', { media, from: 'polling_follower', text: 'Ada kelas sore?' });
  await syncRecentComments();
  const stored = () => one('SELECT COUNT(*) n FROM comments WHERE platform_comment_id=?', c.id).n;
  assert.equal(stored(), 1, 'the polled comment is in Comments');
  await syncRecentComments();
  assert.equal(stored(), 1, 'no duplicate on the next poll');
  // Replying to our own account's comment (e.g. our earlier reply) earns no KPI points.
  {
    const cust = one('SELECT * FROM comments WHERE platform_comment_id=?', c.id);
    const first = await http('POST', `/v1/comments/${cust.id}/reply`, { body: { message: 'Ada Kak' } });
    assert.equal(first.status, 200, JSON.stringify(first.json));
    const own = one("SELECT id FROM comments WHERE account_id=? AND from_self=1 AND platform_comment_id=?", cust.account_id, first.json.reply_id);
    assert.ok(own, 'our reply is stored as an own comment');
    const r = await http('POST', `/v1/comments/${own.id}/reply`, { body: { message: 'farm' } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    assert.equal(one('SELECT response_seconds FROM reply_log WHERE source_id=? ORDER BY replied_at DESC LIMIT 1', own.id).response_seconds, null, 'no response time, no points');
  }
});

await step('disconnect account cancels its pending posts', async () => {
  const at = new Date(Date.now() + 7200_000).toISOString();
  const p = await http('POST', '/v1/posts', { body: { content: 'nanti', targets: [{ account_id: th.id }], scheduled_at: at } });
  await http('DELETE', `/v1/accounts/${th.id}`);
  assert.equal((await http('GET', `/v1/posts/${p.json.id}`)).json.status, 'cancelled');
  assert.ok(!(await http('GET', '/v1/accounts')).json.data.some((a) => a.id === th.id));
});

await step('Meta data-deletion callback (signed_request) disconnects account', async () => {
  // Direct messages must go too: the Privacy Policy and the deletion page say so.
  const dmsBefore = one('SELECT COUNT(*) n FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE c.account_id=?', ig.id).n;
  assert.ok(dmsBefore >= 1, 'the fixture account has direct messages to delete');
  const payload = Buffer.from(JSON.stringify({ algorithm: 'HMAC-SHA256', user_id: ig.platform_user_id, issued_at: Date.now() / 1000 })).toString('base64url');
  const sig = crypto.createHmac('sha256', 'mock-ig-secret').update(payload).digest('base64url');
  const bad = await fetch(`${B}/meta/instagram/delete`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `signed_request=xx.${payload}` });
  assert.equal(bad.status, 400);
  const r = await fetch(`${B}/meta/instagram/delete`, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: `signed_request=${sig}.${payload}` }).then((x) => x.json());
  assert.ok(r.confirmation_code);
  assert.ok(!(await http('GET', '/v1/accounts')).json.data.some((a) => a.id === ig.id));
  const page = await fetch(r.url).then((x) => x.text());
  assert.match(page, /completed/);
  assert.equal(one('SELECT COUNT(*) n FROM conversations WHERE account_id=?', ig.id).n, 0, 'conversations deleted');
  assert.equal(one('SELECT COUNT(*) n FROM messages m JOIN conversations c ON c.id=m.conversation_id WHERE c.account_id=?', ig.id).n, 0, 'direct messages deleted');
});


await step('Instagram webhook subscription: per account on connect, re-run by owner', async () => {
  const before = (await http('GET', '/v1/admin/webhooks')).json.data;
  assert.ok(before.length >= 1);
  assert.ok(before.every((a) => ['subscribed', 'never', 'failed'].includes(a.status)));
  const r = await http('POST', '/v1/admin/webhooks/subscribe');
  assert.equal(r.status, 200);
  assert.ok(r.json.data.length >= 1);
  assert.ok(r.json.data.every((a) => a.status === 'subscribed'), JSON.stringify(r.json.data));
  const after = (await http('GET', '/v1/admin/webhooks')).json.data;
  assert.ok(after.filter((a) => a.status === 'subscribed').length >= r.json.data.length);
});

await step('Public Privacy Policy and Terms pages for Meta app settings', async () => {
  for (const [p, re] of [['/privacy', /Privacy Policy/], ['/terms', /Terms of Service/], ['/data-deletion', /Data Deletion Instructions[\s\S]*Apps and websites[\s\S]*What is deleted/]]) {
    const r = await fetch(`${B}${p}`);
    assert.equal(r.status, 200);
    assert.match(await r.text(), re);
  }
  for (const p of ['/privacy', '/terms']) assert.match(await fetch(`${B}${p}`).then((x) => x.text()), /TikTok/, `${p} covers TikTok`);
  const sig = await fetch(`${B}/tiktokzkgw7HPkpGln2r0HM9RCDOujpUP8uHez.txt`);
  assert.equal(sig.status, 200);
  assert.match(sig.headers.get('content-type'), /text\/plain/);
  assert.match(await sig.text(), /^tiktok-developers-site-verification=/);
  assert.match(await fetch(`${B}/data-deletion?code=unknown`).then((x) => x.text()), /No deletion request was found/);
  assert.ok(!/<script/i.test(await fetch(`${B}/data-deletion?code=%3Cscript%3E`).then((x) => x.text())), 'the code is never echoed as markup');
});


await step('operator, contact and verify token can change without editing the server .env', async () => {
  // Defaults, and stale setup values in .env are ignored.
  for (const [k, v] of [['PRIVACY_OPERATOR', 'Liando Reyfort Management'], ['PRIVACY_CONTACT_EMAIL', 'EMAIL-BISNIS@domain.com']]) process.env[k] = v;
  for (const p of ['/privacy', '/terms', '/data-deletion']) {
    const html = await fetch(`${B}${p}`).then((r) => r.text());
    assert.match(html, /CV\. SUKMEN SAMAYA PRATAMA/, `${p} names the operator`);
    assert.match(html, /office@lrmcorporation\.com/, `${p} shows the contact`);
    assert.ok(!/Liando Reyfort Management|EMAIL-BISNIS/.test(html), `${p} has no stale value`);
  }
  delete process.env.PRIVACY_OPERATOR; delete process.env.PRIVACY_CONTACT_EMAIL;
  // The verify token saved by the Owner replaces the .env value.
  const bad = await http('PUT', '/v1/admin/webhooks/verify-token', { body: { token: 'short' } });
  assert.equal(bad.status, 400);
  const saved = await http('PUT', '/v1/admin/webhooks/verify-token', { body: { token: 'lrmsmm_test_token_0123456789' } });
  assert.equal(saved.status, 200);
  assert.deepEqual(saved.json.verify_token, { set: true, source: 'app', last4: '6789' });
  assert.equal((await http('GET', '/v1/admin/webhooks')).json.verify_token.source, 'app');
  const ok = await fetch(`${B}/webhooks/instagram?hub.mode=subscribe&hub.verify_token=lrmsmm_test_token_0123456789&hub.challenge=777`);
  assert.equal(await ok.text(), '777');
  assert.equal((await fetch(`${B}/webhooks/instagram?hub.mode=subscribe&hub.verify_token=lrmsmm-verify&hub.challenge=1`)).status, 403, 'the old .env token no longer verifies');
  assert.ok(!JSON.stringify((await http('GET', '/v1/admin/webhooks')).json).includes('lrmsmm_test_token_0123456789'), 'the token is never returned');
  // Unsubscribed accounts are subscribed by the worker job.
  const { subscribePendingWebhooks } = await import('../src/services/accounts.js');
  run("DELETE FROM kv WHERE k LIKE 'webhook-sub:%'");
  const n = await subscribePendingWebhooks();
  assert.ok(n >= 1, 'pending accounts subscribed');
  assert.equal(await subscribePendingWebhooks(), 0, 'already subscribed accounts are skipped');
});

await step('Sign in with HRD: linked by email, starts as Admin with replies only', async () => {
  const { mockHrdTokens } = await import('../src/services/hrd-mock.js');
  assert.equal((await http('GET', '/auth/state')).json.hrd_login, true);
  let dewiCookie = '';
  await asCookie('', async () => {
    assert.equal((await http('POST', '/auth/login', { body: { email: 'dewi.dd', password: 'wrong' } })).status, 401);
    assert.equal((await http('POST', '/auth/login', { body: { email: 'old.staff', password: 'hrd-password' } })).status, 403, 'inactive HRD staff cannot sign in');
    assert.equal((await http('POST', '/auth/login', { body: { email: 'calon', password: 'hrd-password' } })).status, 403, 'candidates cannot sign in');
    const r = await http('POST', '/auth/login', { body: { email: 'dewi.dd', password: 'hrd-password' } });
    assert.equal(r.status, 200);
    assert.equal(r.json.user.role, 'chat_admin');
    assert.equal(r.json.user.branch, 'Daily Dose', 'unit detected from the HRD branch');
    assert.equal(r.json.user.hrd_linked, true);
    dewiCookie = cookie;
  });
  assert.equal(mockHrdTokens.size, 0, 'the HRD token is revoked right after sign-in');
  const dewi = one("SELECT * FROM users WHERE email='dewi@hrgroup.id'");
  assert.equal(dewi.password_hash, '!hrd', 'the HRD password is never stored');
  assert.equal((await asCookie('', () => http('POST', '/auth/login', { body: { email: 'dewi@hrgroup.id', password: 'hrd-password' } }))).json.user.id, dewi.id, 'signing in again reuses the same user');
  // An existing LRMsmm member is linked by email and keeps their role.
  const raka = await http('POST', '/v1/users', { body: { email: 'raka@hrgroup.id', password: 'local-password-1', name: 'Raka', role: 'rep' } });
  const rr = await asCookie('', () => http('POST', '/auth/login', { body: { email: 'raka.padel', password: 'hrd-password' } }));
  assert.equal(rr.json.user.id, raka.json.id);
  assert.equal(rr.json.user.role, 'rep');
  assert.equal(rr.json.user.branch, 'Padel');
  // Admin: messages, comments and stories only.
  const anyAccount = (await http('GET', '/v1/accounts')).json.data[0];
  assert.equal((await http('PUT', `/v1/users/${dewi.id}/accounts`, { body: { account_ids: [anyAccount.id] } })).status, 200);
  await asCookie(dewiCookie, async () => {
    assert.equal((await http('GET', '/v1/accounts')).json.data.length, 1);
    assert.equal((await http('GET', '/v1/conversations')).status, 200);
    assert.equal((await http('GET', '/v1/comments')).status, 200);
    // One post of their account, to show which post a comment is on; nothing to change it.
    const mine = one('SELECT post_id FROM post_targets WHERE account_id=? LIMIT 1', anyAccount.id)?.post_id;
    if (mine) {
      assert.equal((await http('GET', `/v1/posts/${mine}`)).status, 200);
      assert.equal((await http('PATCH', `/v1/posts/${mine}`, { body: { content: 'x' } })).status, 403);
    }
    const other = one('SELECT post_id FROM post_targets WHERE account_id<>? LIMIT 1', anyAccount.id)?.post_id;
    if (other && !one('SELECT 1 FROM post_targets WHERE post_id=? AND account_id=?', other, anyAccount.id)) assert.equal((await http('GET', `/v1/posts/${other}`)).status, 404, 'posts of other accounts stay hidden');
    for (const [m, p] of [['GET', '/v1/posts'], ['POST', '/v1/posts'], ['GET', '/v1/media'], ['GET', '/v1/generator/runs'], ['GET', '/v1/reply-log'], ['POST', '/v1/api-keys'], ['GET', '/v1/users']]) {
      assert.equal((await http(m, p, m === 'GET' ? {} : { body: {} })).status, 403, `${m} ${p} is closed to Admins`);
    }
  });
  // Owners can add an Admin without a password (HRD sign-in only).
  const add = await http('POST', '/v1/users', { body: { email: 'new.admin@hrgroup.id', name: 'New Admin', role: 'chat_admin', account_ids: [] } });
  assert.equal(add.status, 201);
  assert.equal((await http('POST', '/v1/users', { body: { email: 'nopass@hrgroup.id', name: 'X', role: 'rep' } })).status, 400, 'other roles still need a password');
});

await step('Instagram Story: generator Story format and Story reposts', async () => {
  let accs = (await http('GET', '/v1/accounts')).json.data;
  if (accs.filter((a) => a.platform === 'instagram' && a.status !== 'expired').length < 2) { await followConnect('instagram', 'storysister'); accs = (await http('GET', '/v1/accounts')).json.data; }
  const igs = accs.filter((a) => a.platform === 'instagram' && a.status !== 'expired');
  const thr = accs.find((a) => a.platform === 'threads');
  assert.ok(igs.length >= 2, 'two Instagram accounts');
  // Generator: Story drafts are one 9:16 image, Instagram only.
  const base = { request_id: 'st-' + Date.now(), brief: 'Promo kelas pagi', confirm_cost: true, format: 'story' };
  assert.equal((await http('POST', '/v1/generator/runs', { body: { ...base, account_ids: [igs[0].id], slide_count: 2 } })).status, 400);
  if (thr) assert.equal((await http('POST', '/v1/generator/runs', { body: { ...base, request_id: base.request_id + 'b', account_ids: [thr.id], slide_count: 1 } })).status, 400);
  const { approveContent } = await import('../src/services/generator.js');
  const { saveBuffer } = await import('../src/services/media.js');
  const owner = one("SELECT * FROM users WHERE role='owner' ORDER BY created_at LIMIT 1");
  const tall = await saveBuffer(owner.id, await sharp({ create: { width: 1080, height: 1920, channels: 3, background: '#468' } }).png().toBuffer(), { inLibrary: false });
  const rid = 'gen_storytest';
  run("INSERT INTO generator_runs(id,user_id,request_id,request_hash,brief,targets,slide_count,agents,status,caption,media_ids,image_format,created_at,updated_at) VALUES(?,?,?,?,?,?,1,'{}','review','Caption kept for reference',?,'story',?,?)",
    rid, owner.id, 'st-row', 'x', 'b', JSON.stringify([{ account_id: igs[0].id }]), JSON.stringify([tall.id]), new Date().toISOString(), new Date().toISOString());
  const post = approveContent(owner, rid, { scheduled_at: new Date(Date.now() + 3600e3).toISOString() });
  const t = one('SELECT options, content FROM post_targets WHERE post_id=?', post.id);
  assert.equal(JSON.parse(t.options).format, 'story', 'approved Story draft is scheduled as a Story');
  assert.equal(post.content, '', 'Stories carry no caption');
  // A customer mentions the account in their Story.
  const target = igs[0];
  await fetch(`${B}/__mock/ig/simulate/dm`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ owner: target.username, owner_id: target.platform_user_id, from: 'story_fan', story_mention: true, webhook: false }) });
  const { syncAllMessages } = await import('../src/services/messages.js');
  await syncAllMessages();
  const mentions = (await http('GET', '/v1/stories/mentions')).json.data;
  const mine = mentions.find((m) => m.customer === 'story_fan');
  assert.ok(mine, 'the Story mention is listed');
  const bad = await http('POST', '/v1/stories/repost', { body: { request_id: 'r1', source: { type: 'url', url: 'https://example.com/x.jpg' }, account_ids: [target.id] } });
  assert.equal(bad.status, 400, 'arbitrary URLs cannot be reposted');
  const rep = await http('POST', '/v1/stories/repost', { body: { request_id: 'r2', source: mine.source, account_ids: [target.id] } });
  assert.equal(rep.status, 201, JSON.stringify(rep.json));
  assert.equal(JSON.parse(one('SELECT options FROM post_targets WHERE post_id=?', rep.json.post_id).options).format, 'story');
  const again = await http('POST', '/v1/stories/repost', { body: { request_id: 'r2', source: mine.source, account_ids: [target.id] } });
  assert.equal(again.json.replayed, true, 'idempotent ' + JSON.stringify(again.json));
  await tick();
  assert.equal(one('SELECT status FROM post_targets WHERE post_id=?', rep.json.post_id).status, 'published');
  // A customer's Story goes only to the account it mentions; never to another account.
  const otherIg = igs.find((a) => a.id !== target.id);
  const elsewhere = await http('POST', '/v1/stories/repost', { body: { request_id: 'r3', source: mine.source, account_ids: [otherIg.id] } });
  assert.equal(elsewhere.status, 400);
  assert.equal(elsewhere.json.error.code, 'repost_other_account');
  const both = await http('POST', '/v1/stories/repost', { body: { request_id: 'r3b', source: mine.source, account_ids: [target.id, otherIg.id] } });
  assert.equal(both.status, 400, 'not even together with the mentioned account');
  // The same customer Story is reposted once, whoever presses the button.
  const twice = await http('POST', '/v1/stories/repost', { body: { request_id: 'r3d', source: mine.source } });
  assert.equal(twice.status, 409);
  assert.equal(twice.json.error.code, 'already_reposted');
  assert.equal((await http('GET', '/v1/stories/mentions')).json.data.find((x) => x.source.message_id === mine.source.message_id).reposted_post_id, rep.json.post_id);
  // A replayed request_id with another Story is refused.
  const otherSrc = { ...mine.source, index: 7 };
  assert.equal((await http('POST', '/v1/stories/repost', { body: { request_id: 'r2', source: otherSrc } })).status, 409);
  run('DELETE FROM kv WHERE k=?', `story-repost-src:${mine.source.message_id}:${mine.source.index}`);
  const implicit = await http('POST', '/v1/stories/repost', { body: { request_id: 'r3c', source: mine.source } });
  assert.equal(implicit.status, 201, 'with no account given, the mentioned account is used');
  assert.equal(implicit.json.account_id, target.id);
  assert.deepEqual((await import('../src/db.js')).all('SELECT account_id FROM post_targets WHERE post_id=?', implicit.json.post_id).map((r) => r.account_id), [target.id]);
  // When Instagram does not hand over the file, the reason reaches the person (422, not a bare 502).
  {
    const msgId = mine.source.message_id;
    const before = one('SELECT attachments FROM messages WHERE id=?', msgId).attachments;
    run('UPDATE messages SET attachments=? WHERE id=?', JSON.stringify([{ type: 'story_mention', url: `${B}/__mock/ig/cdn/missing` }]), msgId);
    run('DELETE FROM kv WHERE k=?', `story-repost-src:${mine.source.message_id}:${mine.source.index}`);
    const gone = await http('POST', '/v1/stories/repost', { body: { request_id: 'r3e', source: mine.source } });
    run('UPDATE messages SET attachments=? WHERE id=?', before, msgId);
    assert.equal(gone.status, 422);
    assert.equal(gone.json.error.code, 'story_download_failed');
    assert.match(gone.json.error.message, /Instagram did not hand over the Story file/);
  }
  // Sharing our own live Stories to other accounts is gone.
  assert.equal((await http('GET', `/v1/stories/live?account_id=${igs[0].id}`)).status, 404);
  assert.equal((await http('POST', '/v1/stories/repost', { body: { request_id: 'r3d', source: { type: 'own', account_id: igs[0].id, story_id: 'x' }, account_ids: [igs[1].id] } })).status, 400);
  // Admins may repost for their accounts.
  const dewi = one("SELECT id FROM users WHERE email='dewi@hrgroup.id'");
  if (dewi) {
    await http('PUT', `/v1/users/${dewi.id}/accounts`, { body: { account_ids: [target.id] } });
    await asCookie('', async () => {
      await http('POST', '/auth/login', { body: { email: 'dewi.dd', password: 'hrd-password' } });
      assert.equal((await http('GET', '/v1/stories/mentions')).status, 200);
      const r4 = await http('POST', '/v1/stories/repost', { body: { request_id: 'r4', source: mine.source, account_ids: [target.id] } });
      assert.equal(r4.status, 201, JSON.stringify(r4.json));
      assert.equal((await http('POST', '/v1/stories/repost', { body: { request_id: 'r5', source: mine.source, account_ids: [igs.find((a) => a.id !== target.id).id] } })).status, 400, 'only the mentioned account');
    });
  }
});

await step('AI reply drafts from Lorium learn from reply knowledge and staff corrections', async () => {
  // The REST rate limit (120/min per user) is shared by the whole suite: start this step with headroom.
  const me = await http('GET', '/v1/me');
  if (Number(me.headers.get('ratelimit-remaining')) < 60) await new Promise((r) => setTimeout(r, (Number(me.headers.get('ratelimit-reset')) + 1) * 1000));
  const { loriumMock } = await import('../src/services/lorium-mock.js');
  const accs = (await http('GET', '/v1/accounts')).json.data.filter((a) => a.platform === 'instagram' && a.status === 'active');
  const acc = accs[0];
  assert.equal((await http('GET', '/v1/ai-replies/status')).json.configured, false);
  const sim = (from, text) => fetch(`${B}/__mock/ig/simulate/dm`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ owner: acc.username, owner_id: acc.platform_user_id, from, text, webhook: false }) });
  const { syncAllMessages } = await import('../src/services/messages.js');
  await sim('lorium_fan', 'Kak harga paket 10x kelas pilates berapa?');
  await syncAllMessages();
  const cl = await http('GET', `/v1/conversations?account_id=${acc.id}`); assert.ok(cl.json.data, JSON.stringify(cl.json).slice(0, 300));
  const conv = cl.json.data.find((c) => c.participant.username === 'lorium_fan');
  assert.ok(conv);
  assert.equal((await http('POST', `/v1/conversations/${conv.id}/ai-draft`, { body: {} })).json.error.code, 'lorium_not_configured');
  // Owner connects Lorium; the token is never returned.
  assert.equal((await http('PUT', '/v1/admin/lorium', { body: { token: 'short' } })).status, 400);
  const saved = await http('PUT', '/v1/admin/lorium', { body: { token: 'mock-lorium-token-0123456789' } });
  assert.equal(saved.json.configured, true);
  assert.ok(!JSON.stringify((await http('GET', '/v1/admin/lorium')).json).includes('mock-lorium-token-0123456789'));
  assert.equal((await http('POST', '/v1/admin/lorium/test')).json.reply, 'OK');
  // Reply knowledge keeps every revision.
  await http('PUT', `/v1/accounts/${acc.id}/reply-knowledge`, { body: { body: 'Paket 10x Rp1.200.000' } });
  const k = await http('PUT', `/v1/accounts/${acc.id}/reply-knowledge`, { body: { body: 'Paket 10x Rp1.500.000 berlaku 3 bulan' } });
  assert.match(k.json.body, /1\.500\.000/);
  assert.equal((await http('GET', `/v1/accounts/${acc.id}/reply-knowledge/versions`)).json.data.length, 2);
  // Draft: reads the newest knowledge and the conversation.
  const d1 = await http('POST', `/v1/conversations/${conv.id}/ai-draft`, { body: {} });
  assert.equal(d1.status, 200, JSON.stringify(d1.json));
  assert.match(d1.json.draft, /Rp1\.500\.000/);
  const prompt1 = loriumMock.last.messages[0].content;
  assert.match(prompt1, /harga paket 10x/);
  assert.equal(loriumMock.last.agent_id, 'lorium');
  // Staff corrects the draft and sends it: the correction is learned.
  const final = 'Halo Kak! Paket 10x Rp1.500.000, berlaku 3 bulan. Mau dijadwalkan kelas pertamanya?';
  const sent = await http('POST', `/v1/conversations/${conv.id}/messages`, { body: { text: final, ai_draft_text: d1.json.draft } });
  assert.equal(sent.status, 201);
  const learned = one("SELECT * FROM reply_learning WHERE account_id=? ORDER BY created_at DESC LIMIT 1", acc.id);
  assert.equal(learned.edited, 1);
  assert.equal(learned.final_text, final, 'stored without the signature');
  assert.match(learned.customer_text, /harga paket 10x/);
  assert.equal(one("SELECT ai_draft FROM reply_log WHERE kind='dm' AND source_id=? ORDER BY replied_at DESC LIMIT 1", conv.id).ai_draft, 1);
  // A similar question later: the draft request carries the team's correction.
  await sim('another_fan', 'Halo, paket 10x pilates harganya berapa ya?');
  await syncAllMessages();
  const cl2 = await http('GET', `/v1/conversations?account_id=${acc.id}`); assert.ok(cl2.json.data, JSON.stringify(cl2.json).slice(0, 300));
  const conv2 = cl2.json.data.find((c) => c.participant.username === 'another_fan');
  assert.equal((await http('POST', `/v1/conversations/${conv2.id}/ai-draft`, { body: {} })).status, 200);
  const prompt2 = loriumMock.last.messages[0].content;
  assert.match(prompt2, /HOW THE TEAM ANSWERED/);
  assert.ok(prompt2.includes(final), 'the corrected reply is used as an example');
  assert.match(prompt2, /AI draft \(corrected\)/);
  // Admins can draft for their assigned account.
  const dewi = one("SELECT id FROM users WHERE email='dewi@hrgroup.id'");
  if (dewi) {
    await http('PUT', `/v1/users/${dewi.id}/accounts`, { body: { account_ids: [acc.id] } });
    await asCookie('', async () => {
      await http('POST', '/auth/login', { body: { email: 'dewi.dd', password: 'hrd-password' } });
      assert.equal((await http('GET', '/v1/ai-replies/status')).json.configured, true);
      assert.equal((await http('POST', `/v1/conversations/${conv2.id}/ai-draft`, { body: {} })).status, 200);
      assert.equal((await http('GET', `/v1/accounts/${acc.id}/reply-knowledge`)).status, 200);
      assert.equal((await http('GET', '/v1/admin/lorium')).status, 403);
    });
  }
});

await step('Fast-reply KPI points reach HRD through a signed pull', async () => {
  const crypto = await import('node:crypto');
  const dewi = one("SELECT id FROM users WHERE email='dewi@hrgroup.id'");
  const acc = (await http('GET', '/v1/accounts')).json.data.find((a) => a.platform === 'instagram');
  // Two replies by Dewi (HRD id 501 in the mock): 3 minutes -> 10 points, 2 hours -> 2 points.
  run("UPDATE users SET hrd_user_id=501 WHERE id=?", dewi.id);
  const day = new Date(Date.now() + 7 * 3600000).toISOString().slice(0, 10);
  const ins = (secs) => run("INSERT INTO reply_log(id,kind,account_id,user_id,user_name,user_branch,customer,source_id,inbound_at,replied_at,response_seconds,text,ai_draft) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,0)",
    'rl_kpi_' + secs, 'dm', acc.id, dewi.id, 'Dewi', 'Daily Dose', 'fan', 'src_' + secs, new Date(Date.now() - secs * 1000).toISOString(), new Date().toISOString(), secs, 'ok');
  ins(180); ins(7200);
  const path = `/integrations/hrd/reply-kpi?fromDate=${day}&toDate=${day}`;
  const pull = (secret, ts = Math.floor(Date.now() / 1000), p = path) => fetch(B + p, { headers: { 'X-HRG-Timestamp': String(ts), 'X-HRG-Signature': crypto.createHmac('sha256', secret).update(`${ts}.${p}`).digest('hex') } });
  assert.equal((await pull('x'.repeat(20))).status, 503, 'not linked until an Owner creates the secret');
  assert.equal((await http('GET', '/v1/admin/hrd-kpi')).json.configured, false);
  const made = await http('POST', '/v1/admin/hrd-kpi/secret', { body: {} });
  assert.equal(made.status, 200);
  const secret = made.json.secret;
  assert.match(secret, /^hrgkpi_[0-9a-f]{48}$/);
  assert.ok(!JSON.stringify((await http('GET', '/v1/admin/hrd-kpi')).json).includes(secret), 'the secret is shown only once');
  assert.equal((await pull('wrong-secret-0123456789')).status, 401);
  assert.equal((await pull(secret, Math.floor(Date.now() / 1000) - 900)).status, 401, 'old signatures are refused');
  const r = await pull(secret);
  assert.equal(r.status, 200);
  const body = await r.json();
  const e = body.employees.find((x) => x.hris_user_id === 501);
  assert.ok(e, JSON.stringify(body).slice(0, 400));
  assert.equal(e.kpi_points, 12);
  assert.equal(e.scored_replies, 2);
  assert.equal(e.within_5_minutes, 1);
  assert.equal(e.score, 60, 'average 6 of 10 points -> 60');
  assert.equal(e.email, 'dewi@hrgroup.id');
  const bad = `/integrations/hrd/reply-kpi?fromDate=2026-01-01&toDate=2026-12-31`;
  assert.equal((await pull(secret, undefined, bad)).status, 400, 'ranges over 62 days are refused');
  assert.ok((await http('GET', '/v1/admin/hrd-kpi')).json.last_pull_at);
  run("UPDATE users SET hrd_user_id='101' WHERE id=?", dewi.id);
  await asCookie('', async () => {
    await http('POST', '/auth/login', { body: { email: 'dewi.dd', password: 'hrd-password' } });
    assert.equal((await http('POST', '/v1/admin/hrd-kpi/secret', { body: {} })).status, 403);
  });
});

await step('Sign in with HR Group (Keycloak): code flow with PKCE, linked by HRD id, inactive refused', async () => {
  const st = (await http('GET', '/auth/state')).json;
  assert.equal(st.hr_group_login, true);
  const info = (await http('GET', '/v1/admin/hr-group')).json;
  assert.equal(info.redirect_uri, `${B}/api/v1/auth/hr-group/callback`);
  assert.ok(!JSON.stringify(info).includes('mock-keycloak-secret'), 'the client secret is never returned');
  // Browser-like walk through the redirects, carrying cookies.
  const signIn = async (hint) => {
    const jar = {};
    const keep = (r) => { for (const c of r.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const [k, ...v] = kv.split('='); jar[k] = v.join('='); } };
    const cookieHeader = () => Object.entries(jar).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join('; ');
    let r = await fetch(`${B}/auth/hr-group/start?next=%2F%23%2Fmessages`, { redirect: 'manual' }); keep(r);
    const auth = new URL(r.headers.get('location'));
    assert.equal(auth.searchParams.get('code_challenge_method'), 'S256');
    assert.equal(auth.searchParams.get('client_id'), 'lrmsmm');
    auth.searchParams.set('login_hint', hint);
    r = await fetch(auth, { redirect: 'manual' });
    const cb = r.headers.get('location');
    assert.ok(cb.startsWith(`${B}/api/v1/auth/hr-group/callback?`), cb);
    r = await fetch(cb, { redirect: 'manual', headers: { cookie: cookieHeader() } }); keep(r);
    return { location: r.headers.get('location'), cookie: cookieHeader() };
  };
  const ok = await signIn('lim.staff');
  assert.equal(ok.location, '/#/messages');
  const me = await fetch(`${B}/auth/state`, { headers: { cookie: ok.cookie } }).then((x) => x.json());
  assert.equal(me.user.email, 'lim.staff@hrgroup.id');
  assert.equal(me.user.role, 'chat_admin', 'new people start as Admin');
  assert.equal(me.user.branch, 'Limitless');
  assert.equal(one("SELECT hrd_user_id FROM users WHERE email='lim.staff@hrgroup.id'").hrd_user_id, '201', 'linked to the HRD id for KPI');
  // An existing user (Dewi, linked earlier through HRD) is found again, not duplicated.
  const before = one("SELECT COUNT(*) n FROM users").n;
  const dewi = await signIn('dewi.dd');
  assert.equal(dewi.location, '/#/messages');
  assert.equal(one("SELECT COUNT(*) n FROM users").n, before);
  // Inactive HR Group staff are refused with a message on the sign-in page.
  const old = await signIn('old.staff');
  assert.match(old.location, /^\/\?signin_error=/);
  assert.match(decodeURIComponent(old.location), /inactive/);
  // A callback without the flow cookie (other browser, replay) is refused.
  // It starts once more on its own (the person is usually still signed in at
  // akun.hrgroup.id); a second failure shows the message instead of looping.
  const replay = await fetch(`${B}/api/v1/auth/hr-group/callback?code=x&state=y`, { redirect: 'manual' });
  assert.equal(replay.headers.get('location'), '/auth/hr-group/start?next=%2F');
  assert.match(replay.headers.get('set-cookie'), /lrmsmm_hrg_retry=1/);
  const again = await fetch(`${B}/api/v1/auth/hr-group/callback?code=x&state=y`, { redirect: 'manual', headers: { cookie: 'lrmsmm_hrg_retry=1' } });
  assert.match(decodeURIComponent(again.headers.get('location')), /^\/\?signin_error=.*expired or was opened in another browser/);
  // Owner settings: secret saved encrypted, claim names validated, Admins cannot open it.
  assert.equal((await http('PUT', '/v1/admin/hr-group', { body: { claims: { hrd_id: 'bad claim!' } } })).status, 400);
  const saved = await http('PUT', '/v1/admin/hr-group', { body: { client_secret: 'mock-keycloak-secret' } });
  assert.equal(saved.json.secret_set, true);
  assert.equal((await http('POST', '/v1/admin/hr-group/test', { body: {} })).json.ok, true);
  const r = await fetch(`${B}/v1/admin/hr-group`, { headers: { cookie: ok.cookie } });
  assert.equal(r.status, 403);
});

await step('Brand access: HR Group unit opens the brand accounts, follows unit changes, Owner exclusions and grants', async () => {
  const { keycloakMock } = await import('../src/services/keycloak-mock.js');
  const signIn = async (hint) => {
    const jar = {};
    const keep = (r) => { for (const c of r.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const [k, ...v] = kv.split('='); jar[k] = v.join('='); } };
    const cookieHeader = () => Object.entries(jar).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join('; ');
    let r = await fetch(`${B}/auth/hr-group/start`, { redirect: 'manual' }); keep(r);
    const auth = new URL(r.headers.get('location')); auth.searchParams.set('login_hint', hint);
    r = await fetch(auth, { redirect: 'manual' });
    r = await fetch(r.headers.get('location'), { redirect: 'manual', headers: { cookie: cookieHeader() } }); keep(r);
    return cookieHeader();
  };
  const accts = (await http('GET', '/v1/accounts')).json.data;
  assert.ok(accts.length >= 2, 'fixture has at least two accounts');
  const [dd, lim] = accts;
  // Owner marks the accounts; names are normalised to one canonical label.
  assert.equal((await http('PUT', `/v1/accounts/${dd.id}/brand`, { body: { brand: 'DAILY DOSE' } })).json.brand, 'Daily Dose');
  assert.equal((await http('PUT', `/v1/accounts/${lim.id}/brand`, { body: { brand: 'limitless' } })).json.brand, 'Limitless');
  assert.ok((await http('GET', '/v1/brands')).json.data.includes('Sunrise Padel'));
  const lia = one("SELECT id FROM users WHERE email='lim.staff@hrgroup.id'").id;
  run('DELETE FROM user_accounts WHERE user_id=?', lia); run('DELETE FROM user_companies WHERE user_id=?', lia);
  const mine = async (cookie) => (await fetch(`${B}/v1/accounts`, { headers: { cookie } }).then((x) => x.json())).data.map((a) => a.id);
  // Limitless staff open only the Limitless account, with no manual assignment.
  let cookie = await signIn('lim.staff');
  assert.deepEqual(await mine(cookie), [lim.id]);
  const member = (await http('GET', '/v1/users')).json.data.find((u) => u.id === lia);
  assert.deepEqual(member.units, ['Limitless']);
  assert.deepEqual(member.brand_account_ids, [lim.id]);
  // The unit changes in HR Group (list format): access follows on the next sign-in.
  const was = { ...keycloakMock.people['lim.staff'] };
  Object.assign(keycloakMock.people['lim.staff'], { primary_brand: 'Daily Dose', brand_names: ['Daily Dose'], primary_unit: 'Head Office' });
  cookie = await signIn('lim.staff');
  assert.deepEqual(await mine(cookie), [dd.id]);
  // Owner exceptions: exclude the brand account, grant another one by hand.
  await http('PATCH', `/v1/users/${lia}`, { body: { excluded_account_ids: [dd.id], account_ids: [lim.id] } });
  assert.deepEqual(await mine(cookie), [lim.id]);
  assert.equal((await fetch(`${B}/v1/accounts/${dd.id}/brand`, { method: 'PUT', headers: { cookie, 'content-type': 'application/json' }, body: '{"brand":"x"}' })).status, 403, 'staff cannot change brands');
  // Owner from HR Group: the client role "owner" promotes; a later sign-in without it never demotes.
  await signIn('boss.hq');
  assert.equal(one("SELECT role FROM users WHERE email='boss@hrgroup.id'").role, 'owner');
  keycloakMock.people['boss.hq'].resource_access = { lrmsmm: { roles: ['staff'] } };
  await signIn('boss.hq');
  assert.equal(one("SELECT role FROM users WHERE email='boss@hrgroup.id'").role, 'owner', 'sign-in never demotes');
  // Only the superadmin holds several brands, as an Owner; staff keep one brand.
  await signIn('super.admin');
  assert.equal(one("SELECT role FROM users WHERE email='superadmin@hrgroup.id'").role, 'owner', 'superadmin becomes Owner');
  Object.assign(keycloakMock.people['lim.staff'], { primary_brand: 'Limitless', brand_names: ['Limitless', 'Daily Dose'] });
  run("DELETE FROM user_accounts WHERE user_id=?", lia); run("DELETE FROM user_account_denies WHERE user_id=?", lia);
  assert.deepEqual(await mine(await signIn('lim.staff')), [lim.id], 'staff with several units get only the first brand');
  // Server script: promote an existing member to Owner; unknown emails change nothing.
  const script = (email) => { try { return execFileSync(process.execPath, ['--no-warnings', 'scripts/promote-owner.js', email], { env: { ...process.env }, encoding: 'utf8', stdio: 'pipe' }); } catch (e) { return 'ERR ' + e.stderr; } };
  assert.match(script('nobody@hrgroup.id'), /^ERR No LRMsmm member/);
  assert.match(script('LIM.STAFF@hrgroup.id'), /is now an Owner \(was Admin\)/);
  assert.equal(one("SELECT role FROM users WHERE email='lim.staff@hrgroup.id'").role, 'owner');
  assert.match(script('lim.staff@hrgroup.id'), /already an Owner/);
  run("UPDATE users SET role='chat_admin' WHERE email='lim.staff@hrgroup.id'");
  // Clean up for later steps.
  await http('PATCH', `/v1/users/${lia}`, { body: { excluded_account_ids: [], account_ids: [] } });
  keycloakMock.people['lim.staff'] = was;
  // The HR Group org scope is requested, and a primary brand sent as a code maps to its name.
  const start = await fetch(`${B}/auth/hr-group/start`, { redirect: 'manual' });
  assert.ok(new URL(start.headers.get('location')).searchParams.get('scope').split(' ').includes('hrgroup-org'));
  await signIn('dewi.dd');
  assert.deepEqual(JSON.parse(one("SELECT hrd_units FROM users WHERE email='dewi@hrgroup.id'").hrd_units), ['Daily Dose']);
  await http('PUT', `/v1/accounts/${dd.id}/brand`, { body: { brand: null } });
  await http('PUT', `/v1/accounts/${lim.id}/brand`, { body: { brand: null } });
});

await step('App shell pins scripts and styles to the release so a deploy never mixes cached modules', async () => {
  const r = await fetch(`${B}/`);
  assert.equal(r.headers.get('cache-control'), 'no-cache, must-revalidate');
  const html = await r.text();
  const v = html.match(/src="\/app\.js\?v=([0-9a-f]{12})"/)?.[1];
  assert.ok(v, 'app.js carries a version');
  assert.match(html, new RegExp(`href="/app\\.css\\?v=${v}"`));
  const map = JSON.parse(html.match(/<script type="importmap">(.*?)<\/script>/)[1]);
  assert.equal(map.imports['/workspace-pages.js'], `/workspace-pages.js?v=${v}`, 'module imports are versioned too');
  assert.ok(html.indexOf('importmap') < html.indexOf('type="module"'), 'import map comes before the module script');
  assert.equal((await fetch(`${B}/workspace-pages.js?v=${v}`)).status, 200);
});

await step('HR Group portal at /hr: own name, logo and colour, sign-in comes back to /hr, Owner-only settings', async () => {
  // Signed out, /hr goes straight to the HR Group username and password form.
  const straight = await fetch(`${B}/hr`, { redirect: 'manual' });
  assert.equal(straight.status, 302);
  assert.equal(straight.headers.get('location'), '/auth/hr-group/start?next=%2Fhr');
  const html = await fetch(`${B}/hr?signin_error=x`).then((x) => x.text());
  assert.match(html, /<html lang="en" data-portal="hr">/);
  assert.match(html, /<title>HR Group · Social Media<\/title>/);
  assert.match(html, /src="\/app\.js\?v=[0-9a-f]{12}"/, 'same versioned app');
  assert.match(html, /href="\/brand\/hr-group-icon\.png"/);
  const main = await fetch(`${B}/`).then((x) => x.text());
  assert.ok(!main.includes('data-portal'), 'the main address keeps the LRMsmm look');
  const pub = await fetch(`${B}/portal/hr`).then((x) => x.json());
  assert.deepEqual([pub.name, pub.color, pub.logo_url, pub.show_lrm], ['HR Group', '#1e293b', '/brand/hr-group-logo.png', false]);
  assert.equal((await fetch(`${B}${pub.logo_url}`)).status, 200);
  // Owner: colour, name, credit and an uploaded logo; bad values refused.
  assert.equal((await http('PUT', '/v1/admin/portal/hr', { body: { color: 'red' } })).status, 400);
  assert.equal((await http('PUT', '/v1/admin/portal/hr', { body: { logo: 'data:image/svg+xml;base64,PHN2Zz4=' } })).status, 400);
  const png = await sharp({ create: { width: 600, height: 200, channels: 4, background: '#7a1f3d' } }).png().toBuffer();
  const saved = await http('PUT', '/v1/admin/portal/hr', { body: { name: 'HR Group Social', color: '#7A1F3D', show_lrm: true, logo: 'data:image/png;base64,' + png.toString('base64') } });
  assert.equal(saved.status, 200);
  assert.deepEqual([saved.json.name, saved.json.color, saved.json.show_lrm, saved.json.custom_logo], ['HR Group Social', '#7a1f3d', true, true]);
  const logo = await fetch(`${B}${saved.json.logo_url}`);
  assert.equal(logo.headers.get('content-type'), 'image/png');
  assert.equal((await sharp(Buffer.from(await logo.arrayBuffer())).metadata()).height, 160, 'logo normalised to 160px high');
  assert.match(await fetch(`${B}/hr?signin_error=x`).then((x) => x.text()), /<title>HR Group Social · Social Media<\/title>/);
  assert.equal(one("SELECT COUNT(*) n FROM audit_log WHERE action='portal.update'").n, 1);
  const reset = await http('PUT', '/v1/admin/portal/hr', { body: { reset_logo: true } });
  assert.equal(reset.json.logo_url, '/brand/hr-group-logo.png');
  // Sign in with HR Group from /hr lands back on /hr; a refused sign-in too.
  const viaPortal = async (hint) => {
    const jar = {};
    const keep = (r) => { for (const c of r.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const [k, ...v] = kv.split('='); jar[k] = v.join('='); } };
    let r = await fetch(`${B}/auth/hr-group/start?next=${encodeURIComponent('/hr#/messages')}`, { redirect: 'manual' }); keep(r);
    const auth = new URL(r.headers.get('location')); auth.searchParams.set('login_hint', hint);
    r = await fetch(auth, { redirect: 'manual' });
    r = await fetch(r.headers.get('location'), { redirect: 'manual', headers: { cookie: Object.entries(jar).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join('; ') } });
    keep(r);
    return { location: r.headers.get('location'), cookie: Object.entries(jar).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join('; ') };
  };
  // Two sign-ins started side by side (second tab, reload) each keep their own flow.
  {
    const start = () => fetch(`${B}/auth/hr-group/start?next=%2Fhr`, { redirect: 'manual' });
    const [a, b] = [await start(), await start()];
    const ck = (r) => r.headers.get('set-cookie').split(';')[0];
    assert.notEqual(ck(a).split('=')[0], ck(b).split('=')[0], 'one cookie per attempt');
    const finish = async (r) => {
      const auth = new URL(r.headers.get('location')); auth.searchParams.set('login_hint', 'lim.staff');
      const cb = (await fetch(auth, { redirect: 'manual' })).headers.get('location');
      return (await fetch(cb, { redirect: 'manual', headers: { cookie: `${ck(a)}; ${ck(b)}` } })).headers.get('location');
    };
    assert.equal(await finish(a), '/hr', 'the first attempt still completes after a second one started');
    assert.equal(await finish(b), '/hr');
  }
  // A lost flow from the portal retries back into /hr.
  const lost = await fetch(`${B}/api/v1/auth/hr-group/callback?code=x&state=z`, { redirect: 'manual', headers: { cookie: 'lrmsmm_portal=hr' } });
  assert.equal(lost.headers.get('location'), '/auth/hr-group/start?next=%2Fhr');
  const staff = await viaPortal('lim.staff');
  assert.equal(staff.location, '/hr#/messages');
  // Signed in, /hr is the portal page (no redirect loop); a refused sign-in shows it too.
  assert.equal((await fetch(`${B}/hr`, { redirect: 'manual', headers: { cookie: staff.cookie } })).status, 200);
  assert.equal((await fetch(`${B}/hr?signin_error=x`, { redirect: 'manual' })).status, 200);
  // Staff cannot change the portal.
  assert.equal((await fetch(`${B}/v1/admin/portal/hr`, { method: 'PUT', headers: { cookie: staff.cookie, 'content-type': 'application/json' }, body: '{"color":"#000000"}' })).status, 403);
  // Signing out from /hr also ends the HR Group session, then returns to /hr.
  assert.match(staff.cookie, /lrmsmm_hrg_idt=/, 'the id token is kept (encrypted) for sign-out');
  assert.ok(!/lrmsmm_hrg_idt=eyJ/.test(staff.cookie), 'never a clear-text JWT');
  const out = await fetch(`${B}/auth/hr-group/logout`, { redirect: 'manual', headers: { cookie: staff.cookie } });
  const end = new URL(out.headers.get('location'));
  assert.equal(end.pathname, '/__mock/keycloak/realms/hrgroup/protocol/openid-connect/logout');
  assert.equal(end.searchParams.get('post_logout_redirect_uri'), `${B}/hr`);
  assert.equal(end.searchParams.get('client_id'), 'lrmsmm');
  assert.ok(end.searchParams.get('id_token_hint'), 'HR Group ends the session without a confirmation page');
  assert.equal((await fetch(`${B}/auth/state`, { headers: { cookie: staff.cookie } }).then((x) => x.json())).user, null, 'LRMsmm session ended');
  assert.match((await viaPortal('old.staff')).location, /^\/hr\?signin_error=/);
});

await step('HR Group portal on its own host (sm.hrgroup.id): HR look at /, sign-in hands the session back, sign-out returns there', async () => {
  const H = { 'x-forwarded-host': 'sm.hrgroup.id' };
  const jar = {};
  const keep = (r) => { for (const c of r.headers.getSetCookie?.() || []) { const [kv] = c.split(';'); const [k, ...v] = kv.split('='); jar[k] = v.join('='); } };
  const ck = () => Object.entries(jar).filter(([, v]) => v).map(([k, v]) => `${k}=${v}`).join('; ');
  // Signed out: the root goes straight to HR Group sign-in; /hr points to the root.
  let r = await fetch(`${B}/`, { redirect: 'manual', headers: H });
  assert.equal(r.headers.get('location'), '/auth/hr-group/start?next=%2F');
  assert.equal((await fetch(`${B}/hr`, { redirect: 'manual', headers: H })).headers.get('location'), '/');
  const html = await fetch(`${B}/?signin_error=x`, { headers: H }).then((x) => x.text());
  assert.match(html, /<html lang="en" data-portal="hr">/, 'HR Group look at the root of the portal host');
  // The sign-in itself runs on the main address (the one Keycloak returns to).
  r = await fetch(`${B}/auth/hr-group/start?next=%2F`, { redirect: 'manual', headers: H }); keep(r);
  const bindCookie = `lrmsmm_hrg_bind=${jar.lrmsmm_hrg_bind}`;
  assert.ok(jar.lrmsmm_hrg_bind, 'the portal host sets a browser-binding cookie');
  const onMain = new URL(r.headers.get('location'));
  assert.equal(onMain.origin, B);
  assert.equal(onMain.searchParams.get('portal'), 'sm.hrgroup.id');
  r = await fetch(onMain, { redirect: 'manual' }); keep(r);
  const auth = new URL(r.headers.get('location')); auth.searchParams.set('login_hint', 'lim.staff');
  r = await fetch(auth, { redirect: 'manual' });
  r = await fetch(r.headers.get('location'), { redirect: 'manual', headers: { cookie: ck() } });
  const hand = new URL(r.headers.get('location'));
  assert.equal(hand.origin, 'https://sm.hrgroup.id');
  assert.equal(hand.pathname, '/auth/hr-group/handoff');
  assert.ok(!/lrmsmm_sid=/.test(r.headers.get('set-cookie') || ''), 'no session on the main address');
  // The one-time link signs in on the portal host, only there and only once.
  const handPath = hand.pathname + hand.search;
  assert.match((await fetch(`${B}${handPath}`, { redirect: 'manual' })).headers.get('location'), /signin_error=/, 'not valid on another host');
  for (const k of Object.keys(jar)) delete jar[k];
  // Another browser (no binding cookie) cannot use the link.
  assert.match((await fetch(`${B}${handPath}`, { redirect: 'manual', headers: H })).headers.get('location'), /signin_error=/, 'bound to the browser that signed in');
  r = await fetch(`${B}${handPath}`, { redirect: 'manual', headers: { ...H, cookie: bindCookie } }); keep(r);
  assert.equal(r.headers.get('location'), '/');
  assert.equal((await fetch(`${B}/auth/state`, { headers: { cookie: ck() } }).then((x) => x.json())).user.email, 'lim.staff@hrgroup.id');
  const again = await fetch(`${B}${handPath}`, { redirect: 'manual', headers: { ...H, cookie: bindCookie } });
  assert.match(again.headers.get('location'), /signin_error=/, 'the link works once');
  // Signed in, the root of the portal host is the HR Group app.
  const app = await fetch(`${B}/`, { headers: { ...H, cookie: ck() } }).then((x) => x.text());
  assert.match(app, /data-portal="hr"/);
  // Sign-out ends HR Group too and comes back to the portal host.
  r = await fetch(`${B}/auth/hr-group/logout`, { redirect: 'manual', headers: { ...H, cookie: ck() } });
  const back = new URL(new URL(r.headers.get('location')).searchParams.get('post_logout_redirect_uri'));
  assert.equal(back.origin + back.pathname, `${B}/auth/hr-group/portal-return`);
  assert.equal((await fetch(back, { redirect: 'manual' })).headers.get('location'), 'https://sm.hrgroup.id/');
  assert.equal((await fetch(`${B}/auth/hr-group/portal-return?h=evil.example`, { redirect: 'manual' })).headers.get('location'), '/hr', 'no open redirect');
  // Connecting an account from the portal host comes back to the portal host.
  {
    const ownerCk = cookie;
    let c = await fetch(`${B}/connect/instagram`, { redirect: 'manual', headers: { ...H, cookie: ownerCk } });
    c = await fetch(`${c.headers.get('location')}&auto=portalbrand`, { redirect: 'manual' });
    const cb = new URL(c.headers.get('location'));
    assert.equal(cb.origin, B, 'Meta returns to the main address');
    c = await fetch(cb, { redirect: 'manual' });
    assert.match(c.headers.get('location'), /^https:\/\/sm\.hrgroup\.id\/#\/accounts\?connected=%40portalbrand$/);
  }
  // The main address keeps the LRMsmm look.
  assert.ok(!(await fetch(`${B}/`).then((x) => x.text())).includes('data-portal'));
});

await step('page load failures are reported (no session needed, rate limited) and listed for the Owner only', async () => {
  const send = (body) => fetch(`${B}/client-error`, { method: 'POST', headers: { 'content-type': 'text/plain' }, body: JSON.stringify(body) });
  assert.equal((await send({ kind: 'script_load', message: 'https://x/app.js?v=1\nfake line', path: '/hr#/messages', booted: false })).status, 204);
  const list = await http('GET', '/v1/admin/client-errors');
  assert.equal(list.status, 200);
  const e = list.json.data[0];
  assert.deepEqual([e.kind, e.path, e.booted], ['script_load', '/hr#/messages', false]);
  assert.ok(!e.message.includes('\n'), 'one log line per report');
  const html = await fetch(`${B}/`).then((x) => x.text());
  assert.match(html, /class="boot-wait"/, 'the page shows Loading… until the app renders');
  for (let i = 0; i < 25; i++) await send({ kind: 'error', message: 'x' + i });
  assert.ok((await http('GET', '/v1/admin/client-errors')).json.data.length <= 21, 'at most 20 a minute per address');
});

await step('Google Drive source: private folders via service account, 300+ files, subfolders, sync, scope, HEIC, copy kept for scheduled posts, 12-post rule, original-photo mode', async () => {
  const crypto = await import('node:crypto');
  const { driveMock } = await import('../src/services/gdrive-mock.js');
  const gdrive = await import('../src/services/gdrive.js');
  const gen = await import('../src/services/generator.js');
  const { gcMedia } = await import('../src/services/media.js');
  const { composePhotoSlide } = await import('../src/services/photo-compose.js');
  driveMock.reset();
  // An active Instagram account plays Limitless, the other one Sunrise Padel.
  const igs = all("SELECT * FROM accounts WHERE status='active' AND platform='instagram' ORDER BY created_at");
  const lim_acc = igs[0], sp = igs.find((a) => a.id !== lim_acc.id);
  assert.ok(lim_acc && sp, 'two active Instagram accounts');
  // A fresh Representative with the Limitless account only.
  const ownerCookie = cookie; cookie = '';
  cookie = ownerCookie;
  const dr = await http('POST', '/v1/users', { body: { email: 'drive.rep@hrgroup.id', password: 'rahasia123', name: 'Drive Rep', role: 'rep', account_ids: [lim_acc.id] } });
  assert.equal(dr.status, 201, JSON.stringify(dr.json));
  cookie = ''; await http('POST', '/auth/login', { body: { email: 'drive.rep@hrgroup.id', password: 'rahasia123' } });
  const repCookie = cookie; cookie = ownerCookie;
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' });
  const key = (email) => JSON.stringify({ type: 'service_account', project_id: 'lrm-test', private_key_id: 'k1', private_key: pem, client_email: email });
  // Key: Owner only, validated with Google, stored encrypted, never returned.
  assert.equal((await asCookie(repCookie, () => http('PUT', '/v1/drive/settings', { body: { key_json: key('a@b.iam.gserviceaccount.com') } }))).status, 403, 'rep cannot set the key');
  assert.equal((await http('PUT', '/v1/drive/settings', { body: { key_json: '{"type":"user"}' } })).status, 400);
  assert.equal((await http('PUT', '/v1/drive/settings', { body: { key_json: key('rejected@x.iam.gserviceaccount.com') } })).status, 400, 'Google refusal surfaces');
  const saved = await http('PUT', '/v1/drive/settings', { body: { key_json: key('lrmsmm-drive@lrm-test.iam.gserviceaccount.com') } });
  assert.equal(saved.status, 200, JSON.stringify(saved.json));
  assert.equal(saved.json.client_email, 'lrmsmm-drive@lrm-test.iam.gserviceaccount.com');
  assert.ok(!JSON.stringify(saved.json).includes('PRIVATE'), 'key never returned');
  assert.ok(!one("SELECT v FROM kv WHERE k='gdrive:service-account'").v.includes('PRIVATE KEY'), 'stored encrypted');
  // Drive tree: Limitless 300 root + 25 in Studio/2026, incl. HEIC, empty file, video; Padel 4; an unshared folder.
  driveMock.folder('LIMROOT0001', 'Limitless Fitness');
  driveMock.folder('LIMSTUDIO01', 'Studio', 'LIMROOT0001', { shared: false });
  driveMock.folder('LIMSTUDIO26', '2026', 'LIMSTUDIO01', { shared: false });
  for (let i = 0; i < 300; i++) driveMock.file(`LIMF${String(i).padStart(4, '0')}xx`, `limitless-${i}.jpg`, 'LIMROOT0001');
  for (let i = 0; i < 25; i++) driveMock.file(`LIMS${String(i).padStart(4, '0')}xx`, `studio-${i}.jpg`, 'LIMSTUDIO26');
  driveMock.file('LIMHEIC0001', 'IMG_0001.HEIC', 'LIMROOT0001', { mimeType: 'image/heic', width: 4032, height: 3024 });
  driveMock.file('LIMEMPTY001', 'broken.jpg', 'LIMROOT0001', { empty: true });
  driveMock.file('LIMVIDEO001', 'reel.mp4', 'LIMROOT0001', { mimeType: 'video/mp4', size: 3_000_000 });
  driveMock.file('LIMDOC00001', 'notes.pdf', 'LIMROOT0001', { mimeType: 'application/pdf' });
  driveMock.folder('PADROOT0001', 'Sunrise Padel');
  for (let i = 0; i < 4; i++) driveMock.file(`PADF${i}xxxxxx`, `padel-${i}.jpg`, 'PADROOT0001');
  driveMock.folder('SECRET00001', 'Not shared', null, { shared: false });
  assert.equal((await asCookie(repCookie, () => http('POST', '/v1/drive/folders', { body: { account_id: lim_acc.id, link: 'https://drive.google.com/drive/folders/LIMROOT0001' } }))).status, 403, 'only the Owner connects folders');
  const lim = await http('POST', '/v1/drive/folders', { body: { account_id: lim_acc.id, link: 'https://drive.google.com/drive/folders/LIMROOT0001?usp=sharing' } });
  assert.equal(lim.status, 201, JSON.stringify(lim.json));
  assert.equal(lim.json.file_count, 328, 'photos and videos from every subfolder, pdf skipped');
  const pad = await http('POST', '/v1/drive/folders', { body: { account_id: sp.id, link: 'PADROOT0001' } });
  assert.equal(pad.json.file_count, 4);
  const secret = await http('POST', '/v1/drive/folders', { body: { account_id: lim_acc.id, link: 'https://drive.google.com/drive/folders/SECRET00001' } });
  assert.equal(secret.status, 404); assert.match(secret.json.error.message, /lrmsmm-drive@lrm-test/);
  assert.ok(driveMock.calls.filter((c) => c.kind === 'list' && c.parent === 'LIMROOT0001').length >= 4, 'every Drive page read');
  // Listing: all 328 reachable in pages, no duplicates, subfolder path kept.
  const seen = new Map(); let cursor = null, pages = 0;
  do {
    const r = await http('GET', `/v1/drive/files?account_id=${lim_acc.id}${cursor ? '&cursor=' + encodeURIComponent(cursor) : ''}`);
    assert.equal(r.status, 200);
    for (const f of r.json.data) { assert.ok(!seen.has(f.id)); seen.set(f.id, f); }
    cursor = r.json.next_cursor; pages++;
  } while (cursor && pages < 10);
  assert.equal(seen.size, 328); assert.ok(pages >= 4);
  assert.ok([...seen.values()].some((f) => f.path === 'Studio/2026'));
  assert.equal((await http('GET', `/v1/drive/files?account_id=${lim_acc.id}&type=video`)).json.data.length, 1);
  assert.equal((await http('GET', `/v1/drive/files?account_id=${lim_acc.id}&q=studio-1`)).json.data.length, 11, 'search by file name');
  // Scope: the rep (Limitless account only) never sees the Padel folder.
  const padFile = (await http('GET', `/v1/drive/files?account_id=${sp.id}`)).json.data[0];
  await asCookie(repCookie, async () => {
    const f = (await http('GET', '/v1/drive/folders')).json.data;
    assert.deepEqual(f.map((x) => x.name), ['Limitless Fitness']);
    assert.equal((await http('GET', `/v1/drive/files?account_id=${sp.id}`)).status, 404);
    const mine = (await http('GET', '/v1/drive/files?limit=200')).json.data;
    assert.ok(mine.length && mine.every((x) => x.account_id === lim_acc.id));
    assert.equal((await http('GET', `/v1/drive/files/${encodeURIComponent(padFile.id)}/thumb`)).status, 404);
    assert.equal((await http('POST', `/v1/drive/files/${encodeURIComponent(padFile.id)}/use`, { body: {} })).status, 404);
    assert.equal((await http('POST', '/v1/drive/sync', { body: { folder_id: pad.json.id } })).status, 404);
  });
  // Sync: new, replaced and deleted files follow Drive.
  driveMock.file('LIMNEW00001', 'new-today.jpg', 'LIMROOT0001', { modifiedTime: new Date(Date.now() + 1000).toISOString() });
  driveMock.remove('LIMF0007xx');
  assert.equal((await http('POST', '/v1/drive/sync', { body: { account_id: lim_acc.id } })).status, 200);
  const top = (await http('GET', `/v1/drive/files?account_id=${lim_acc.id}&limit=5`)).json.data;
  assert.equal(top[0].name, 'new-today.jpg', 'a new Drive photo appears without importing');
  assert.equal((await http('GET', `/v1/drive/files?account_id=${lim_acc.id}&q=limitless-7.jpg`)).json.data.length, 0, 'deleted in Drive, gone here');
  assert.equal(await gdrive.syncAllFolders(), 2, 'worker syncs every folder');
  // Thumbnails come through the server and are cached.
  const thumbUrl = top[0].thumb_url;
  const t1 = await fetch(B + thumbUrl, { headers: { cookie } });
  assert.equal(t1.status, 200); assert.equal(t1.headers.get('content-type'), 'image/jpeg');
  const thumbsBefore = driveMock.calls.filter((c) => c.kind === 'thumb').length;
  assert.equal((await fetch(B + thumbUrl, { headers: { cookie } })).status, 200);
  assert.equal(driveMock.calls.filter((c) => c.kind === 'thumb').length, thumbsBefore, 'second view served from cache');
  // HEIC becomes a JPG copy; an empty file is refused and leaves nothing behind.
  const heic = await http('POST', `/v1/drive/files/${encodeURIComponent(lim_acc.id ? [...seen.values()].find((f) => f.heic).id : '')}/use`, { body: { account_id: lim_acc.id } });
  assert.equal(heic.status, 201, JSON.stringify(heic.json)); assert.equal(heic.json.mime_type, 'image/jpeg'); assert.ok(heic.json.size_bytes > 1000);
  const mediaCount = one('SELECT COUNT(*) n FROM media').n;
  const empty = await http('POST', `/v1/drive/files/${encodeURIComponent([...seen.values()].find((f) => f.name === 'broken.jpg').id)}/use`, { body: {} });
  assert.equal(empty.status, 422); assert.equal(empty.json.error.code, 'drive_file_unreadable');
  assert.equal(one('SELECT COUNT(*) n FROM media').n, mediaCount, 'no empty file created');
  // A scheduled post keeps its own copy and publishes after the original is moved out of the folder.
  const photo = [...seen.values()].find((f) => f.name === 'limitless-42.jpg');
  const copy = (await http('POST', `/v1/drive/files/${encodeURIComponent(photo.id)}/use`, { body: { account_id: lim_acc.id } })).json;
  const again = (await http('POST', `/v1/drive/files/${encodeURIComponent(photo.id)}/use`, { body: {} })).json;
  assert.equal(again.id, copy.id, 'same Drive version reuses the copy');
  const post = await http('POST', '/v1/posts', { body: { content: 'From Drive', media_ids: [copy.id], targets: [{ account_id: lim_acc.id }], scheduled_at: new Date(Date.now() + 3600_000).toISOString() } });
  assert.equal(post.status, 201, JSON.stringify(post.json));
  driveMock.move(photo.drive_id, 'SECRET00001');
  await http('POST', '/v1/drive/sync', { body: { account_id: lim_acc.id } });
  assert.equal((await http('GET', `/v1/drive/files?account_id=${lim_acc.id}&q=limitless-42.jpg`)).json.data.length, 0);
  run('UPDATE media SET created_at=? WHERE id=?', new Date(Date.now() - 30 * 864e5).toISOString(), copy.id);
  await gcMedia();
  assert.ok(one('SELECT 1 FROM media WHERE id=?', copy.id), 'cleanup keeps the copy of a scheduled post');
  run('UPDATE post_targets SET run_at=? WHERE post_id=?', new Date(Date.now() - 1000).toISOString(), post.json.id);
  run('UPDATE posts SET scheduled_at=? WHERE id=?', new Date(Date.now() - 1000).toISOString(), post.json.id);
  await tick();
  assert.equal(one('SELECT status FROM posts WHERE id=?', post.json.id).status, 'published', 'published from the server copy');
  // 12-post rule: the post counted for the account; the generator skips that photo and photos given to other contents.
  assert.ok(gdrive.recentlyUsed(lim_acc.id).has(photo.drive_id));
  const owner = one("SELECT * FROM users WHERE email='reyner@hrgroup.id'");
  const date = new Date(Date.now() + 3 * 864e5 + 7 * 3600000).toISOString().slice(0, 10);
  const plan = await gen.createPlan(owner, { request_id: 'drive-plan-1', brief: 'Limitless from Drive', account_ids: [lim_acc.id], content_count: 3, slide_count: 2, start_date: date, end_date: date, times: ['08:15', '12:15', '19:15'], manual: true, drive_photos: { mode: 'photo', folder_id: lim.json.id } });
  const runs = all('SELECT id,reference_media_ids,reference_roles FROM generator_runs WHERE plan_id=?', plan.id);
  assert.equal(runs.length, 3);
  const used = [];
  for (const r of runs) {
    const roles = JSON.parse(r.reference_roles); const photos = Object.keys(roles).filter((m) => roles[m] === 'photo');
    assert.equal(photos.length, 2, 'one original photo per slide');
    for (const m of photos) used.push(gdrive.driveIdOfMedia(m));
  }
  assert.equal(new Set(used).size, 6, 'no photo repeated inside the campaign');
  assert.ok(!used.includes(photo.drive_id));
  assert.ok(used.every((d) => gdrive.recentlyUsed(lim_acc.id).has(d)), 'drafts count toward the 12-post rule');
  assert.equal((await http('POST', '/v1/drive/files/x:y/use', { body: {} })).status, 404);
  // Original-photo mode: the photo pixels are kept (only crop + text band + logo), 1:1 for feed.
  const src = await sharp({ create: { width: 1600, height: 1200, channels: 3, background: '#000' } }).composite([{ input: await sharp({ create: { width: 800, height: 600, channels: 3, background: '#d33' } }).png().toBuffer(), left: 0, top: 0 }, { input: await sharp({ create: { width: 800, height: 600, channels: 3, background: '#3a3' } }).png().toBuffer(), left: 800, top: 600 }]).jpeg({ quality: 95 }).toBuffer();
  const slide = await composePhotoSlide(src, { title: 'Train with Limitless' });
  const meta = await sharp(slide.buffer).metadata();
  assert.deepEqual([meta.width, meta.height], [1080, 1080]);
  const expected = await sharp(src).resize(1080, 1080, { fit: 'cover', position: sharp.strategy.attention }).raw().toBuffer();
  const got = await sharp(slide.buffer).removeAlpha().raw().toBuffer();
  const rows = 1080 - slide.text_band; let diff = 0;
  for (let i = 0; i < rows * 1080 * 3; i++) diff += Math.abs(expected[i] - got[i]);
  assert.ok(diff / (rows * 1080 * 3) < 1, 'photo area identical to the photo (not redrawn)');
  // Read-only: nothing ever wrote to Drive, and only the read-only scope was asked.
  assert.equal(driveMock.calls.filter((c) => c.kind === 'write-attempt').length, 0);
  assert.ok(driveMock.calls.filter((c) => c.kind === 'token').every((c) => c.scope === 'https://www.googleapis.com/auth/drive.readonly'));
  // Disconnecting forgets the index only.
  assert.equal((await http('DELETE', `/v1/drive/folders/${pad.json.id}`)).status, 204);
  assert.equal((await http('GET', `/v1/drive/files?account_id=${sp.id}`)).json.data.length, 0);
});

await step('MCP scheduling (OAuth "schedule" permission): Drive imports, feed/reel/story scheduled, calendar, idempotent, connection end, scope, audit, cancel', async () => {
  const { driveMock } = await import('../src/services/gdrive-mock.js');
  const sched = await import('../src/services/mcp-scheduling.js');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-vid-'));
  const ff = (...a) => execFileSync('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...a]);
  ff('-f', 'lavfi', '-i', 'testsrc2=size=1080x1920:rate=30', '-t', '4', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', path.join(dir, 'reel.mp4'));
  ff('-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30', '-t', '4', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', path.join(dir, 'wide.mp4'));
  const photo = await sharp({ create: { width: 1080, height: 1080, channels: 3, background: '#3a7' } }).jpeg().toBuffer();
  // A connected Drive folder (service account, from the Drive step) gets a photo and a vertical video.
  const igs = all("SELECT * FROM accounts WHERE status='active' AND platform='instagram' ORDER BY created_at");
  const acc = igs[0], other = igs[1];
  const folder = one('SELECT * FROM drive_folders WHERE account_id=?', acc.id);
  assert.ok(folder, 'the Drive step connected a folder for this account');
  driveMock.file('MCPPHOTO001', 'promo-feed.jpg', folder.drive_id, { bytes: photo, width: 1080, height: 1080, modifiedTime: new Date(Date.now() + 5000).toISOString() });
  driveMock.file('MCPREEL0001', 'promo-reel.mp4', folder.drive_id, { mimeType: 'video/mp4', bytes: fs.readFileSync(path.join(dir, 'reel.mp4')), width: 1080, height: 1920 });
  driveMock.file('MCPWIDE0001', 'wide.mp4', folder.drive_id, { mimeType: 'video/mp4', bytes: fs.readFileSync(path.join(dir, 'wide.mp4')), width: 1280, height: 720 });
  await http('POST', '/v1/drive/sync', { body: { folder_id: folder.id } });
  // Without the schedule permission the connector stays draft-only.
  const draftOnly = await mcp((await oauthFlow('read write')).access_token);
  const plain = (await draftOnly.listTools()).tools.map((t) => t.name);
  assert.ok(plain.includes('submit_post_draft') && !plain.includes('schedule_post'), 'no scheduling without the permission');
  await draftOnly.close();
  const tok = await oauthFlow('read write schedule');
  assert.equal(tok.scope, 'read write schedule');
  const c = await mcp(tok.access_token);
  const names = (await c.listTools()).tools.map((t) => t.name);
  for (const n of ['list_accounts', 'list_drive_files', 'import_media', 'get_media_status', 'schedule_post', 'list_scheduled', 'update_post', 'cancel_post']) assert.ok(names.includes(n), n);
  assert.ok(!names.includes('create_post') && !names.includes('publish_now'), 'no publish-now path for a connector');
  const call = async (name, args = {}) => { const r = await c.callTool({ name, arguments: args }); const j = JSON.parse(r.content[0].text); return r.isError ? { error: j.error } : j; };
  const accts = await call('list_accounts');
  const mine = accts.find((a) => a.id === acc.id);
  assert.ok(mine.status && 'token_expires_at' in mine && 'connection_expires_wib' in mine);
  assert.ok(!JSON.stringify(accts).match(/access_token|lrma_|EAAB/), 'no tokens in tool answers');
  // Import: photo + vertical video from the connected Drive, one photo from a public Drive link.
  const files = await call('list_drive_files', { account_id: acc.id, q: 'promo-' });
  assert.equal(files.files.length, 2);
  const imp = [];
  for (const f of files.files) imp.push(...(await call('import_media', { drive_file: f.drive_file })).imports);
  const realFetch = global.fetch;
  global.fetch = async (u, o) => String(u).startsWith('https://drive.usercontent.google.com/download') ? new Response(photo, { status: 200, headers: { 'content-type': 'image/jpeg' } }) : realFetch(u, o);
  try { imp.push(...(await call('import_media', { drive_link: 'https://drive.google.com/file/d/1PublicPhotoAbcdef/view?usp=sharing' })).imports); await sched.settleImports(); }
  finally { global.fetch = realFetch; }
  assert.equal(imp.length, 3); assert.ok(imp.every((x) => x.status === 'processing' || x.status === 'ready'));
  const done = []; for (const x of imp) done.push(await call('get_media_status', { import_id: x.import_id }));
  assert.ok(done.every((d) => d.status === 'ready'), JSON.stringify(done));
  const video = done.find((d) => d.media.type === 'video').media, pic = done.find((d) => d.name === 'promo-feed.jpg').media, linkPic = done.find((d) => d.source === 'drive_link').media;
  assert.deepEqual([video.width, video.height, video.mime_type], [1080, 1920, 'video/mp4']);
  const bad = (await call('import_media', { drive_file: `${folder.id}:NOPE` }));
  assert.ok(bad.error);
  const wideImp = (await call('import_media', { drive_file: (await call('list_drive_files', { q: 'wide.mp4' })).files[0].drive_file })).imports[0];
  await sched.settleImports();
  const wide = (await call('get_media_status', { import_id: wideImp.import_id })).media;
  // Schedule feed, reel and story (WIB times); the same request twice creates one post.
  const day = new Date(Date.now() + 2 * 864e5 + 7 * 3600e3).toISOString().slice(0, 10);
  const feed = await call('schedule_post', { idempotency_key: 'chat-feed-0001', type: 'feed', account_ids: [acc.id], media_ids: [pic.media_id, linkPic.media_id], caption: 'Kelas baru minggu depan!', scheduled_at: `${day} 09:00` });
  assert.ok(feed.post, JSON.stringify(feed)); assert.equal(feed.post.type, 'feed'); assert.match(feed.post.scheduled_wib, /09:00 WIB/);
  const again = await call('schedule_post', { idempotency_key: 'chat-feed-0001', type: 'feed', account_ids: [acc.id], media_ids: [pic.media_id, linkPic.media_id], caption: 'Kelas baru minggu depan!', scheduled_at: `${day} 09:00` });
  assert.equal(again.replayed, true); assert.equal(again.post.post_id, feed.post.post_id);
  assert.equal(one('SELECT COUNT(*) n FROM posts WHERE idempotency_key=?', 'mcp:chat-feed-0001').n, 1, 'one post only');
  assert.equal((await call('schedule_post', { idempotency_key: 'chat-feed-0001', type: 'feed', account_ids: [acc.id], media_ids: [pic.media_id], caption: 'Lain', scheduled_at: `${day} 09:00` })).error.code, 'idempotency_conflict');
  const reel = await call('schedule_post', { idempotency_key: 'chat-reel-0001', type: 'reel', account_ids: [acc.id], media_ids: [video.media_id], caption: 'Reel kelas', scheduled_at: `${day} 12:15` });
  assert.equal(reel.post.type, 'reel');
  const story = await call('schedule_post', { idempotency_key: 'chat-story-001', type: 'story', account_ids: [acc.id], media_ids: [video.media_id], scheduled_at: `${day}T19:15:00+07:00` });
  assert.equal(story.post.type, 'story'); assert.equal(story.post.caption, '');
  assert.equal((await call('schedule_post', { idempotency_key: 'chat-reel-wide1', type: 'reel', account_ids: [acc.id], media_ids: [wide.media_id], scheduled_at: `${day} 13:00` })).error.code, 'media_invalid_format', 'landscape reel refused');
  assert.equal((await call('schedule_post', { idempotency_key: 'chat-story-two', type: 'story', account_ids: [acc.id], media_ids: [pic.media_id, video.media_id], scheduled_at: `${day} 13:00` })).error.code, 'too_many_media');
  // Connection end date: a time after it is refused with a clear message.
  run('UPDATE accounts SET token_expires_at=? WHERE id=?', new Date(Date.now() + 864e5).toISOString(), acc.id);
  const late = await call('schedule_post', { idempotency_key: 'chat-late-0001', type: 'feed', account_ids: [acc.id], media_ids: [pic.media_id], caption: 'x', scheduled_at: `${day} 10:00` });
  assert.equal(late.error.code, 'connection_expires_before_post'); assert.match(late.error.message, /Reconnect/);
  run('UPDATE accounts SET token_expires_at=? WHERE id=?', new Date(Date.now() + 50 * 864e5).toISOString(), acc.id);
  // Calendar shows all three for that account and date.
  const cal = await call('list_scheduled', { account_id: acc.id, from: day, to: day });
  for (const p of [feed, reel, story]) assert.ok(cal.posts.some((x) => x.post_id === p.post.post_id), 'in the calendar');
  const restCal = await http('GET', `/v1/calendar?from=${encodeURIComponent(day + 'T00:00:00+07:00')}&to=${encodeURIComponent(day + 'T23:59:59+07:00')}`);
  assert.ok([feed, reel, story].every((p) => restCal.json.data.some((x) => x.id === p.post.post_id)), 'dashboard calendar too');
  // Update while unpublished.
  const moved = await call('update_post', { post_id: feed.post.post_id, caption: 'Kelas baru, daftar sekarang!', scheduled_at: `${day} 10:30` });
  assert.match(moved.scheduled_wib, /10:30 WIB/); assert.equal(moved.caption, 'Kelas baru, daftar sekarang!');
  assert.ok((await call('update_post', { post_id: story.post.post_id, caption: 'no' })).error, 'stories take no caption');
  // Scope: an account not assigned to this user is refused.
  const repTok = await (async () => { const saved = cookie; cookie = ''; await http('POST', '/auth/login', { body: { email: 'drive.rep@hrgroup.id', password: 'rahasia123' } }); const t = await oauthFlow('read write schedule'); cookie = saved; return t; })();
  const rc = await mcp(repTok.access_token);
  const rcall = async (name, args = {}) => { const r = await rc.callTool({ name, arguments: args }); return JSON.parse(r.content[0].text); };
  if (other) assert.ok((await rcall('schedule_post', { idempotency_key: 'rep-other-001', type: 'feed', account_ids: [other.id], media_ids: [pic.media_id], caption: 'x', scheduled_at: `${day} 11:00` })).error, 'other account refused');
  await rc.close();
  // Cancel all three; audit has who, when and which post, without tokens.
  for (const p of [feed, reel, story]) assert.equal((await call('cancel_post', { post_id: p.post.post_id })).status, 'cancelled');
  assert.equal((await call('list_scheduled', { account_id: acc.id, from: day, to: day })).count, 0);
  const log = all("SELECT * FROM audit_log WHERE action LIKE 'mcp.%' ORDER BY id");
  assert.ok(['mcp.media.import', 'mcp.post.schedule', 'mcp.post.update', 'mcp.post.cancel'].every((a) => log.some((l) => l.action === a)));
  assert.ok(log.filter((l) => l.action === 'mcp.post.schedule').length === 3, 'replay not logged twice');
  assert.ok(log.every((l) => l.via === 'oauth' && l.user_email && l.at));
  assert.ok(!JSON.stringify(log).match(/lrma_|lrmr_|access_token|PRIVATE KEY/), 'no tokens in the log');
  await c.close();
});

await step('security: safe redirects, login limit, no KPI farming, audio-only music, safe file names', async () => {
  const { safeLocalPath } = await import('../src/util.js');
  for (const bad of ['/\\evil.com', '//evil.com', 'https://evil.com', '/ x', 'javascript:alert(1)']) assert.equal(safeLocalPath(bad), '/', bad);
  assert.equal(safeLocalPath('/#/messages?x=1'), '/#/messages?x=1');
  // The portal start keeps only local paths.
  const st = await fetch(`${B}/auth/hr-group/start?next=%2F%5Cevil.com`, { redirect: 'manual', headers: { 'x-forwarded-host': 'sm.hrgroup.id' } });
  assert.equal(new URL(st.headers.get('location')).searchParams.get('next'), '/');
  // Sign-in attempts are limited per login name.
  let last;
  for (let i = 0; i < 11; i++) last = await fetch(`${B}/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'nobody-brute@x.id', password: 'wrong' + i }) });
  assert.equal(last.status, 429);
  // A reply sent with an API key is logged without points.
  const apiRows = all("SELECT response_seconds, channel FROM reply_log WHERE channel='api'");
  assert.ok(apiRows.every((x) => x.response_seconds == null));
  // Music uploads must be real audio: a DASH manifest is refused before ffprobe sees it.
  const mpd = '<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011"><Period><AdaptationSet><Representation id="a"><BaseURL>http://127.0.0.1:9/x.mp4</BaseURL></Representation></AdaptationSet></Period></MPD>';
  const up = await fetch(`${B}/v1/video-music`, { method: 'POST', headers: { cookie, 'content-type': 'application/octet-stream', 'x-file-name': '%E0%A4%A' }, body: mpd });
  assert.equal(up.status, 400);
  assert.equal((await up.json()).error.code, 'music_invalid');
  // The OAuth consent page names where access is sent.
  // (covered by the redirect-host line in the page; checked by reading the template)
});

server.close();
fs.rmSync(tmp, { recursive: true, force: true });
const failed = results.filter((r) => r[0] === '✗').length;
console.log(`\n${results.length - failed}/${results.length} passed`);
process.exit(failed ? 1 : 0);
