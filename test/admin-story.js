import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lrmsmm-admin-story-'));
const PORT = 41000 + Math.floor(Math.random() * 2000);
Object.assign(process.env, { META_MOCK: '1', DATA_DIR: tmp, DISABLE_WORKER: '1', PUBLIC_URL: `http://127.0.0.1:${PORT}` });
const { app } = await import('../src/server.js');
const { createUser } = await import('../src/auth.js');
const { run, one } = await import('../src/db.js');
const { encrypt } = await import('../src/util.js');
const { setAssignments } = await import('../src/services/scope.js');
const { runPublisherTick } = await import('../src/services/publisher.js');
const { purgePublishedMedia } = await import('../src/services/media.js');
const { replyKpi } = await import('../src/services/hrd-kpi.js');
const story = await import('../src/services/admin-story.js');
const sharp = (await import('sharp')).default;

const admin = createUser({ email: 'story-admin@test.id', password: 'fixture-password', name: 'Dewi Pratiwi', role: 'chat_admin' });
run("UPDATE users SET branch='Green Garden' WHERE id=?", admin.id);
const exp = new Date(Date.now() + 30 * 864e5).toISOString();
run("INSERT INTO accounts(id,platform,platform_user_id,username,token_enc,token_expires_at,brand) VALUES('ig-dd','instagram','p-dd','dailydose.id',?,?,'Daily Dose')", encrypt('iglong_dd'), exp);
run("INSERT INTO accounts(id,platform,platform_user_id,username,token_enc,token_expires_at,brand) VALUES('ig-lim','instagram','p-lim','limitless.id',?,?,'Limitless')", encrypt('iglong_lim'), exp);
setAssignments(admin.id, ['ig-dd']);
const server = app.listen(PORT, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const base = `http://127.0.0.1:${PORT}`;
const login = await fetch(base + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: admin.email, password: 'fixture-password' }) });
const cookie = login.headers.get('set-cookie').split(';')[0];
const http = (method, route, body, extra = {}) => fetch(base + route, { method, headers: { cookie, 'x-requested-with': 'fetch', ...(body && !Buffer.isBuffer(body) ? { 'content-type': 'application/json' } : {}), ...extra }, body: body ? (Buffer.isBuffer(body) ? body : JSON.stringify(body)) : undefined })
  .then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));
const waitJob = async (id) => {
  for (let i = 0; i < 120; i++) {
    const r = await http('GET', '/v1/stories/post-now/' + id);
    if (r.json.status !== 'preparing') return r.json;
    await new Promise((res) => setTimeout(res, 250));
  }
  throw new Error('job did not finish');
};

test('Admin posts a labelled Story now; it counts toward the daily target', async (t) => {
  try {
    await t.test('the default label is brand plus branch, without repeating the brand', () => {
      assert.equal(story.defaultLabel({ branch: 'Green Garden' }, { brand: 'Daily Dose' }), 'Daily Dose Green Garden');
      assert.equal(story.defaultLabel({ branch: 'Daily Dose Surabaya' }, { brand: 'Daily Dose' }), 'Daily Dose Surabaya');
      assert.equal(story.defaultLabel({ branch: '' }, { brand: 'Limitless' }), 'Limitless');
    });

    await t.test('Admins still cannot open the library or post to the feed', async () => {
      assert.equal((await http('GET', '/v1/media')).status, 403);
      assert.equal((await http('POST', '/v1/posts', { content: 'x', targets: [{ account_id: 'ig-dd' }] })).status, 403);
      const d = await http('GET', '/v1/stories/post-now/defaults');
      assert.equal(d.status, 200);
      assert.deepEqual(d.json.accounts.map((a) => a.username), ['dailydose.id']);
      assert.equal(d.json.accounts[0].label, 'Daily Dose Green Garden');
      assert.equal(d.json.target_per_day, 2);
    });

    await t.test('photo: uploaded outside the library, labelled, published, then removed', async () => {
      const photo = await sharp({ create: { width: 1080, height: 1920, channels: 3, background: '#e8e2d6' } }).jpeg().toBuffer();
      const up = await http('POST', '/v1/media/upload?in_library=true', photo, { 'content-type': 'image/jpeg', 'x-file-name': 'session.jpg' });
      assert.equal(up.status, 201);
      assert.equal(one('SELECT in_library FROM media WHERE id=?', up.json.id).in_library, 0, 'Admin uploads never go to the team library');
      const started = await http('POST', '/v1/stories/post-now', { request_id: 'r-photo', account_id: 'ig-dd', media_id: up.json.id, label: 'Daily Dose Green Garden' });
      assert.equal(started.status, 202);
      const again = await http('POST', '/v1/stories/post-now', { request_id: 'r-photo', account_id: 'ig-dd', media_id: up.json.id });
      assert.equal(again.json.id, started.json.id, 'the same request_id returns the same job');
      const job = await waitJob(started.json.id);
      assert.equal(job.status, 'publishing', job.error);
      assert.equal(one('SELECT 1 FROM media WHERE id=?', up.json.id), undefined, 'the unlabelled upload is deleted');
      const post = one('SELECT * FROM posts WHERE id=?', job.post_id);
      assert.equal(post.source, 'admin_story');
      const copy = one('SELECT * FROM media WHERE id=?', JSON.parse(post.media_ids)[0]);
      // The label is drawn into the bottom part of the copy: those pixels are darker than the plain background.
      const { data, info } = await sharp(copy.path).raw().toBuffer({ resolveWithObject: true });
      const at = (x, y) => data[(y * info.width + x) * info.channels];
      assert.ok(at(540, 1920 - Math.round(1920 * 0.16) - 20) < 200, 'label pill drawn above the reply bar');
      assert.ok(at(540, 300) > 220, 'the rest of the photo is unchanged');
      for (let i = 0; i < 6 && one('SELECT status FROM posts WHERE id=?', post.id).status !== 'published'; i++) await runPublisherTick();
      const target = one('SELECT status,options FROM post_targets WHERE post_id=?', post.id);
      assert.equal(target.status, 'published');
      assert.equal(JSON.parse(target.options).format, 'story');
      assert.equal((await http('GET', '/v1/stories/post-now/' + started.json.id)).json.status, 'published');
      purgePublishedMedia();
      assert.equal(fs.existsSync(copy.path), false, 'the file is removed once the Story is live');
    });

    await t.test('video: labelled and re-encoded as H.264 MP4', async () => {
      const src = path.join(tmp, 'clip.mp4');
      execFileSync('ffmpeg', ['-loglevel', 'error', '-y', '-f', 'lavfi', '-i', 'color=c=0xe8e2d6:s=720x1280:d=4', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', src]);
      const out = await story.renderLabelled(src, 'video', 'Sunrise Padel Sunrise Garden');
      try {
        const probe = JSON.parse(execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=codec_name,width,height', '-of', 'json', out.out]).toString()).streams[0];
        assert.deepEqual([probe.codec_name, probe.width, probe.height], ['h264', 720, 1280]);
      } finally { fs.rmSync(out.dir, { recursive: true, force: true }); }
    });

    await t.test('other brands, long labels and long videos are refused', async () => {
      const photo = await sharp({ create: { width: 1080, height: 1920, channels: 3, background: '#ffffff' } }).jpeg().toBuffer();
      const up = await http('POST', '/v1/media/upload', photo, { 'content-type': 'image/jpeg' });
      assert.equal((await http('POST', '/v1/stories/post-now', { request_id: 'r-other', account_id: 'ig-lim', media_id: up.json.id })).status, 404);
      assert.equal((await http('POST', '/v1/stories/post-now', { request_id: 'r-long', account_id: 'ig-dd', media_id: up.json.id, label: 'x'.repeat(41) })).status, 400);
      run('UPDATE media SET kind=?, duration_ms=? WHERE id=?', 'video', 75000, up.json.id);
      const long = await http('POST', '/v1/stories/post-now', { request_id: 'r-75s', account_id: 'ig-dd', media_id: up.json.id });
      assert.equal(long.status, 400);
      assert.match(long.json.error.message, /3–60 seconds/);
    });

    await t.test('KPI: Stories per WIB day, capped at 2 a day, for every Admin', async () => {
      const today = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
      const kpi = replyKpi({ fromDate: today, toDate: today });
      assert.equal(kpi.story_target_per_day, 2);
      const me = kpi.employees.find((e) => e.email === admin.email);
      assert.equal(me.stories_published, 1);
      assert.equal(me.story_target, 2);
      assert.equal(me.story_score, 50);
      // Three on one day still count as two.
      const yesterday = new Date(Date.now() + 7 * 3600e3 - 864e5).toISOString().slice(0, 10);
      const pid = one("SELECT post_id FROM post_targets WHERE status='published'").post_id;
      const tpl = one('SELECT * FROM post_targets WHERE post_id=?', pid);
      for (let i = 0; i < 3; i++) run("INSERT INTO post_targets(id,post_id,account_id,platform,options,status,published_at) VALUES(?,?,?,?,?,'published',?)", 'tx' + i, pid, tpl.account_id, 'instagram', tpl.options, `${yesterday}T05:00:00.000Z`);
      const two = replyKpi({ fromDate: yesterday, toDate: today }).employees.find((e) => e.email === admin.email);
      assert.equal(two.stories_published, 4);
      assert.equal(two.story_target, 4);
      assert.equal(two.story_days_met, 1);
      assert.equal(two.story_score, 75);
    });
  } finally {
    await new Promise((r) => server.close(r));
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});
