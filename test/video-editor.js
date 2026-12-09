// Video editor: real ffmpeg on generated clips, provider calls stubbed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'lrmsmm-video-'));
Object.assign(process.env, { DATA_DIR: tmp, META_MOCK: '1', DISABLE_WORKER: '1' });
const { app } = await import('../src/server.js');
const { run, one } = await import('../src/db.js');
const { createUser } = await import('../src/auth.js');
const { encrypt } = await import('../src/util.js');
const { setAssignments } = await import('../src/services/scope.js');
const gen = await import('../src/services/generator.js');
const media = await import('../src/services/media.js');
const video = await import('../src/services/video-editor/jobs.js');
const { probe } = await import('../src/services/video-editor/ffmpeg.js');
const drive = await import('../src/services/video-editor/drive.js');
const beats = await import('../src/services/video-editor/beats.js');
const edl = await import('../src/services/video-editor/edl.js');
const captions = await import('../src/services/video-editor/captions.js');
const analyze = await import('../src/services/video-editor/analyze.js');

const user = createUser({ email: 'video@fixture.id', password: 'fixture-password', name: 'Video member', role: 'rep' });
const nokeys = createUser({ email: 'video-nokeys@fixture.id', password: 'fixture-password', name: 'No keys', role: 'rep' });
run("INSERT INTO accounts(id,platform,platform_user_id,username,token_enc) VALUES('video-account','instagram','video-account','video_account',?)", encrypt('fixture-token'));
setAssignments(user.id, ['video-account']); setAssignments(nokeys.id, ['video-account']);
for (const p of ['openai', 'anthropic', 'gemini']) gen.saveKey(user, p, 'fixture-video-private-key');

// ---- generated media ----
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lrmsmm-video-src-'));
const ff = (...a) => execFileSync('ffmpeg', ['-loglevel', 'error', '-y', ...a]);
ff('-f', 'lavfi', '-i', 'testsrc2=size=720x1280:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=330:sample_rate=48000', '-t', '7', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-shortest', path.join(dir, 'talk.mp4'));
ff('-f', 'lavfi', '-i', 'smptebars=size=1280x720:rate=25', '-t', '6', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', path.join(dir, 'wide.mp4'));
ff('-f', 'lavfi', '-i', "aevalsrc='0.6*sin(2*PI*110*t)*exp(-8*mod(t,0.5))':s=44100", '-t', '40', path.join(dir, 'beat.mp3'));
const talk = await media.saveBuffer(user.id, fs.readFileSync(path.join(dir, 'talk.mp4')), { inLibrary: false, originalName: 'talk.mp4' });
const wide = await media.saveBuffer(user.id, fs.readFileSync(path.join(dir, 'wide.mp4')), { inLibrary: false, originalName: 'wide.mp4' });

// ---- provider stub ----
const real = global.fetch;
const calls = [];
let editorFails = false;
global.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.includes('/audio/transcriptions')) {
    calls.push({ kind: 'transcribe', url: u });
    return Response.json({ text: 'halo semua selamat datang di studio', words: ['halo', 'semua', 'selamat', 'datang', 'di', 'studio'].map((w, i) => ({ word: w, start: 0.4 + i * 0.4, end: 0.75 + i * 0.4 })) });
  }
  if (/openai\.com|anthropic\.com|googleapis\.com|deepseek\.com/.test(u)) {
    const body = JSON.parse(opts.body);
    calls.push({ kind: 'chat', url: u, body });
    if (editorFails) return Response.json({ error: { message: 'down' } }, { status: 500 });
    const prompt = JSON.stringify(body);
    const shots = [...prompt.matchAll(/Shot (\d+): clip (\d+)/g)].map((m) => ({ id: Number(m[1]), clip: Number(m[2]) }));
    const pick = [shots.find((s) => s.clip === 2), ...shots.filter((s) => s.clip === 1)].filter(Boolean);
    const text = JSON.stringify({ title: 'Studio tour', hook: 'Lihat studio baru kami', caption: 'Studio baru.\n\nYuk datang! #pilates', segments: pick.map((s, i) => ({ shot: s.id, trim_start: 0, trim_end: 99, overlay: i === 0 ? 'Studio {baru}' : '', transition: i === 1 ? 'slide' : 'cut' })) });
    return Response.json(u.includes('anthropic') ? { content: [{ type: 'text', text }] } : u.includes('googleapis') ? { candidates: [{ content: { parts: [{ text }] } }] } : { choices: [{ message: { content: text } }] });
  }
  return real(url, opts);
};

const server = app.listen(0, '127.0.0.1'); await new Promise((r) => server.once('listening', r));
const base = 'http://127.0.0.1:' + server.address().port;
const cookie = async (u) => (await real(base + '/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: u.email, password: 'fixture-password' }) })).headers.get('set-cookie').split(';')[0];
const sid = await cookie(user), nokeysSid = await cookie(nokeys);
const http = (method, url, data, credential = sid, headers = {}) => real(base + '/v1' + url, { method, headers: { cookie: credential, ...(Buffer.isBuffer(data) ? {} : { 'content-type': 'application/json' }), ...headers }, body: data === undefined ? undefined : Buffer.isBuffer(data) ? data : JSON.stringify(data) });
async function finish(j) { video.runVideoTick(); await video.waitVideo(); return video.getJob(user, j.id); }
let seq = 0;
const body = (extra = {}) => ({ request_id: 'video-' + (++seq), account_id: 'video-account', brief: 'Tur singkat studio pilates baru kami', target_seconds: 10, language: 'id', clip_media_ids: [talk.id, wide.id], confirm_cost: true, ...extra });

test.after(() => { server.close(); global.fetch = real; fs.rmSync(dir, { recursive: true, force: true }); });

test('Drive links: files, folders and anything else', async () => {
  assert.deepEqual(drive.parseDriveLink('https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/view?usp=sharing'), { kind: 'file', id: '1AbCdEfGhIjKlMnOp' });
  assert.deepEqual(drive.parseDriveLink('https://drive.google.com/open?id=1AbCdEfGhIjKlMnOp'), { kind: 'file', id: '1AbCdEfGhIjKlMnOp' });
  assert.deepEqual(drive.parseDriveLink('https://drive.google.com/drive/folders/1FolderIdAbcdefg?usp=drive_link'), { kind: 'folder', id: '1FolderIdAbcdefg' });
  assert.equal(drive.parseDriveLink('https://evil.example/file/d/1AbCdEfGhIjKlMnOp'), null, 'only Google hosts');
  assert.equal(drive.parseDriveLink('https://drive.google.com/file/d/../../x/view'), null, 'ids are validated');
  const html = '<div class="flip-entry" id="entry-1VideoAbcdefghij"><div class="flip-entry-title">Take 1.MOV</div></div><div class="flip-entry" id="entry-1DocAbcdefghijk"><div class="flip-entry-title">notes.pdf</div></div>';
  let asked = null;
  const files = await drive.listFolder('1FolderIdAbcdefg', { fetchImpl: async (u) => { asked = String(u); return new Response(html, { status: 200 }); } });
  assert.equal(asked, 'https://drive.google.com/embeddedfolderview?id=1FolderIdAbcdefg');
  assert.deepEqual(files, [{ id: '1VideoAbcdefghij', name: 'Take 1.MOV' }], 'only videos are taken from a folder');
  await assert.rejects(drive.listFolder('1FolderIdAbcdefg', { fetchImpl: async () => new Response('', { status: 302 }) }), (e) => e.code === 'drive_not_public');
});

test('edit-plan helpers: beats, repair, length, captions', () => {
  // A click every 0.5 s gives a 0.5 s beat.
  const rate = 11025, s = new Float32Array(rate * 12);
  for (let k = 0; k < 24; k++) for (let i = 0; i < 300; i++) s[Math.round(k * 0.5 * rate) + i] = Math.exp(-i / 60);
  const b = beats.beatsFromOnsets(beats.onsetEnvelope(s));
  assert.ok(b.length > 10 && Math.abs((b.at(-1) - b[0]) / (b.length - 1) - 0.5) < 0.03, 'tempo found');
  assert.deepEqual(beats.snapToBeats([1.1, 3.0], [1.0, 2.0, 3.5], 0.3), [1.0, 3.0]);

  const cands = [{ id: 1, clip: 0, start: 0, end: 4, sound: 1 }, { id: 2, clip: 0, start: 4, end: 8, sound: 1 }, { id: 3, clip: 1, start: 0, end: 3, sound: 0 }];
  const n = edl.normaliseEdl({ title: 't', hook: 'h', caption: 'c', segments: [{ shot: 99, trim_start: 0, trim_end: 1 }, { shot: 1, trim_start: -5, trim_end: 50, overlay: '', transition: 'cut' }, { shot: 2, trim_start: 0, trim_end: 4, overlay: '', transition: 'cut' }, { shot: 3, trim_start: 0.2, trim_end: 0.4, overlay: 'x', transition: 'nope' }] }, cands);
  assert.deepEqual(n.segments.map((x) => [x.clip, x.start, x.end, x.transition]), [[0, 0, 8, 'cut'], [1, 0, 3, 'cut']], 'unknown shots dropped, ranges clamped, a sliver widened, one continuous take merged, bad transition repaired');
  const long = edl.fitToTarget({ segments: [{ clip: 0, start: 0, end: 7, transition: 'cut' }, { clip: 1, start: 0, end: 7, transition: 'cut' }] }, cands, 8);
  assert.ok(edl.outLength(long.segments) <= 8 * 1.1);
  const short = edl.fitToTarget({ segments: [{ clip: 0, start: 0, end: 2, transition: 'cut' }] }, cands, 8);
  assert.ok(short.segments.length > 1, 'extended with unused shots');
  assert.ok(edl.heuristicEdl(cands, { target: 6, brief: 'Hari pertama. Lainnya' }).segments.length >= 2);

  const groups = captions.captionGroups([{ word: 'a', start: 0, end: 0.2 }, { word: 'b', start: 0.2, end: 0.4 }, { word: 'c', start: 1.5, end: 1.7 }]);
  assert.equal(groups.length, 2, 'a pause starts a new line');
  const tl = captions.wordsOnTimeline([{ clip: 1, word: 'x', start: 5.1, end: 5.3 }, { clip: 1, word: 'cut', start: 9, end: 9.2 }], [{ clip: 1, start: 5, end: 6, outStart: 2 }]);
  assert.deepEqual(tl, [{ word: 'x', start: 2.1, end: 2.3 }], 'words move with their segment; cut words go');
  const ass = captions.buildAss({ hook: { text: 'Hi {\\b1}', end: 2 }, overlays: [], words: [], total: 5 });
  assert.ok(!ass.includes('{\\b1}'), 'model text cannot inject ASS overrides');
  assert.deepEqual(analyze.shotsFrom([0.3, 5], 13).map(([a, b]) => [+a.toFixed(2), +b.toFixed(2)]), [[0, 5], [5, 9], [9, 13]], 'slivers merged, long takes split into windows');
});

test('raw clips become one edited 1080x1920 reel draft, with subtitles and beat-cut music', async () => {
  const mp3 = fs.readFileSync(path.join(dir, 'beat.mp3'));
  const up = await http('POST', '/video-music', mp3, sid, { 'x-file-name': encodeURIComponent('Beat track.mp3') });
  assert.equal(up.status, 201);
  const track = await up.json();
  assert.equal(track.name, 'Beat track.mp3');
  assert.equal((await (await http('GET', '/video-music')).json()).data.length, 1);
  assert.equal((await http('POST', '/video-music', Buffer.from('not audio at all, just text'))).status, 400);

  const res = await http('POST', '/video-jobs', body({ subtitles: true, music_id: track.id }));
  assert.equal(res.status, 201);
  const created = await res.json();
  assert.equal((await http('POST', '/video-jobs', body({ request_id: created.request_id, subtitles: true, music_id: track.id, brief: 'Tur singkat studio pilates baru kami' }))).status, 200, 'replay is idempotent');
  assert.throws(() => media.deleteMedia(talk.id), /in use|used by/i, 'clips are kept while the job can run');
  const done = await finish(created);
  assert.equal(done.status, 'done', done.error);
  assert.ok(calls.some((c) => c.kind === 'transcribe'), 'speech transcribed for subtitles');
  const planCall = calls.find((c) => c.kind === 'chat');
  const sent = JSON.stringify(planCall.body);
  assert.match(sent, /Shot 1: clip 1/);
  assert.match(sent, /says: \\"halo semua/, 'the transcript reaches the editor');
  assert.ok((sent.match(/image\/jpeg|"type":"image"|inlineData|image_url/g) || []).length >= 2, 'key frames are sent');

  const out = one('SELECT * FROM media WHERE id=?', done.output.id);
  const p = await probe(out.path);
  assert.equal(p.width, 1080); assert.equal(p.height, 1920);
  assert.ok(p.hasAudio);
  assert.ok(p.duration >= 8 && p.duration <= 13.5, `length near the 10 s target (${p.duration})`);
  assert.equal(done.title, 'Studio tour');
  const draft = gen.getRun(user, done.run_id);
  assert.equal(draft.status, 'review');
  assert.equal(draft.content_type, 'reel');
  assert.deepEqual(draft.media_ids, [done.output.id]);
  assert.match(draft.caption, /Yuk datang/);
  assert.equal(draft.targets[0].account_id, 'video-account');
  // The draft approves into a scheduled post like any other reel.
  const post = gen.approveContent(user, done.run_id, { scheduled_at: new Date(Date.now() + 3 * 864e5).toISOString() });
  assert.equal(post.status, 'scheduled');
});

test('no AI answer still produces a video, and says so', async () => {
  editorFails = true;
  try {
    const done = await finish(video.createJob(user, body()));
    assert.equal(done.status, 'done', done.error);
    assert.ok(done.notes.some((n) => /automatic edit/.test(n)), 'the fallback edit is reported');
    assert.ok(done.output?.id);
  } finally { editorFails = false; }
});

test('validation, scope, cancel and retry', async () => {
  const noKey = await http('POST', '/video-jobs', body({ subtitles: true }), nokeysSid);
  assert.equal(noKey.status, 400, 'subtitles need an OpenAI key');
  const notMine = await http('POST', '/video-jobs', body({ clip_media_ids: [talk.id] }), nokeysSid);
  assert.equal(notMine.status, 400, 'clips must be your own uploads');
  assert.equal((await http('POST', '/video-jobs', body({ confirm_cost: false }))).status, 400);
  assert.equal((await http('POST', '/video-jobs', body({ target_seconds: 600 }))).status, 400);
  assert.equal((await http('POST', '/video-jobs', body({ clip_media_ids: [], drive_links: ['https://example.com/x'] }))).status, 201, 'a link is accepted at creation; it is checked when the job runs');
  const bad = one("SELECT id FROM video_jobs WHERE drive_links LIKE '%example.com%'");
  const failed = await finish({ id: bad.id });
  assert.equal(failed.status, 'failed');
  assert.match(failed.error, /Not a Google Drive/);

  const j = video.createJob(user, body());
  video.runVideoTick();
  video.cancelJob(user, j.id);
  await video.waitVideo();
  assert.equal(video.getJob(user, j.id).status, 'cancelled');
  assert.equal(video.retryJob(user, j.id).status, 'queued');
  const again = await finish(j);
  assert.equal(again.status, 'done', again.error);
  video.deleteJob(user, j.id);
  assert.equal(gen.getRun(user, again.run_id).status, 'review', 'deleting the job keeps its draft');
});
