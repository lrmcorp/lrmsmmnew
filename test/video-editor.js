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
const photo = execFileSync('ffmpeg', ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=1600x1200', '-frames:v', '1', '-f', 'mjpeg', '-']);
const talk = await media.saveBuffer(user.id, fs.readFileSync(path.join(dir, 'talk.mp4')), { inLibrary: false, originalName: 'talk.mp4' });
const wide = await media.saveBuffer(user.id, fs.readFileSync(path.join(dir, 'wide.mp4')), { inLibrary: false, originalName: 'wide.mp4' });

// ---- provider stub ----
const real = global.fetch;
const calls = [];
let editorFails = false, driveFlaky = false;
global.fetch = async (url, opts = {}) => {
  const u = String(url);
  if (u.includes('/audio/transcriptions')) {
    calls.push({ kind: 'transcribe', url: u });
    return Response.json({ text: 'halo semua selamat datang di studio', words: ['halo', 'semua', 'selamat', 'datang', 'di', 'studio'].map((w, i) => ({ word: w, start: 0.4 + i * 0.4, end: 0.75 + i * 0.4 })) });
  }
  const driveId = u.match(/[?&]id=([A-Za-z0-9_-]+)/)?.[1];
  if (u.startsWith('https://drive.google.com/embeddedfolderview')) {
    calls.push({ kind: 'drive-folder', id: driveId });
    return new Response('<div class="flip-entry" id="entry-1DriveVideoAbc"><div class="flip-entry-title">clip.mp4</div></div><div class="flip-entry" id="entry-1DrivePhotoAbc"><div class="flip-entry-title">cover.HEIC</div></div><div class="flip-entry" id="entry-1DriveFlakyAbc"><div class="flip-entry-title">late.mov</div></div>', { status: 200 });
  }
  if (u.startsWith('https://drive.usercontent.google.com/download') || u.startsWith('https://drive.google.com/thumbnail')) {
    const thumb = u.includes('/thumbnail');
    calls.push({ kind: thumb ? 'drive-thumb' : 'drive-download', id: driveId });
    if (driveId === '1DriveFlakyAbc' && driveFlaky) { driveFlaky = false; return new Response('busy', { status: 503 }); }
    if (/Video|Flaky/.test(driveId) && !thumb) return new Response(fs.readFileSync(path.join(dir, 'talk.mp4')), { status: 200 });
    if (/Photo|Jpeg/.test(driveId)) return new Response(photo, { status: 200 });
    return new Response('<html>Sign in</html>', { status: 200, headers: { 'content-type': 'text/html' } });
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
  const html = '<div class="flip-entry" id="entry-1VideoAbcdefghij"><div class="flip-entry-title">Take 1.MOV</div></div><div class="flip-entry" id="entry-1PhotoAbcdefghi"><div class="flip-entry-title">IMG_0001.HEIC</div></div><div class="flip-entry" id="entry-1DocAbcdefghijk"><div class="flip-entry-title">notes.pdf</div></div>';
  let asked = null;
  const fetchImpl = async (u) => { asked = String(u); return new Response(html, { status: 200 }); };
  const files = await drive.listFolder('1FolderIdAbcdefg', { fetchImpl });
  assert.equal(asked, 'https://drive.google.com/embeddedfolderview?id=1FolderIdAbcdefg');
  assert.deepEqual(files, [{ id: '1VideoAbcdefghij', name: 'Take 1.MOV', kind: 'video' }, { id: '1PhotoAbcdefghi', name: 'IMG_0001.HEIC', kind: 'image' }], 'photos and videos are taken from a folder, documents are not');
  const both = await drive.resolveDriveLinks(['https://drive.google.com/drive/folders/1FolderIdAbcdefg'], { fetchImpl });
  assert.equal(both.files.length, 2);
  assert.deepEqual(both.skipped, [{ name: 'notes.pdf', reason: 'Not a photo or video' }]);
  const videosOnly = await drive.resolveDriveLinks(['https://drive.google.com/drive/folders/1FolderIdAbcdefg'], { fetchImpl, kinds: ['video'] });
  assert.deepEqual(videosOnly.files.map((f) => f.kind), ['video']);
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
  // Default style is motion graphics. In the production image (Chrome and the
  // Remotion bundle present; CI sets REMOTION_EVALUATION) it renders with
  // Remotion; otherwise HyperFrames, else the ffmpeg render, with a note.
  assert.equal(done.style, 'motion');
  const rm = await import('../src/services/video-editor/remotion.js');
  if (await rm.remotionInstalled() && rm.remotionLicensed()) {
    assert.equal(done.engine, 'remotion', JSON.stringify(done.notes));
    assert.ok(Math.abs(done.review.lufs + 14) < 2.5, JSON.stringify(done.review));
  } else {
    assert.ok(done.notes.some((n) => /Motion graphics/.test(n)), 'says why motion graphics were not used');
    if (await (await import('../src/services/video-editor/hyperframes.js')).hyperframesAvailable()) {
      assert.equal(done.engine, 'hyperframes', JSON.stringify(done.notes));
      assert.ok(Math.abs(done.review.lufs + 14) < 2.5, JSON.stringify(done.review));
    } else assert.equal(done.engine, 'ffmpeg');
  }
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

test('photos from Google Drive and uploads: JPG originals, HEIC via Drive\'s rendition, private files refused', async () => {
  const jpg = await drive.importDriveFile(user.id, { id: '1DriveJpegAbcde', name: 'shot.jpg', kind: 'image' });
  assert.equal(jpg.type, 'image');
  assert.equal(jpg.original_name, 'shot.jpg');
  assert.equal(calls.filter((c) => c.id === '1DriveJpegAbcde').map((c) => c.kind).join(), 'drive-download', 'a JPEG comes as the original');
  const heic = await drive.importDriveFile(user.id, { id: '1DrivePhotoAbc', name: 'cover.HEIC', kind: 'image' });
  assert.equal(heic.type, 'image');
  assert.deepEqual(calls.filter((c) => c.id === '1DrivePhotoAbc').map((c) => c.kind), ['drive-thumb'], 'HEIC goes straight to the JPEG rendition');
  await assert.rejects(drive.importDriveFile(user.id, { id: '1DrivePrivateAb', name: '', kind: null }), (e) => e.code === 'drive_not_public');
  await assert.rejects(drive.importDriveFile(user.id, { id: '1DriveJpegAbcde', name: 'x.jpg', kind: 'image' }, { kinds: ['video'] }), (e) => e.code === 'drive_wrong_kind');

  // The Media Library endpoints: resolve, then one file per request.
  const r = await http('POST', '/media/drive/resolve', { links: ['https://drive.google.com/drive/folders/1DriveFolderAbcd'] });
  assert.equal(r.status, 200);
  const resolved = await r.json();
  assert.deepEqual(resolved.files.map((f) => f.kind), ['video', 'image', 'video']);
  const imp = await http('POST', '/media/drive/import', resolved.files[1]);
  assert.equal(imp.status, 201);
  const m = await imp.json();
  assert.equal(m.type, 'image'); assert.equal(m.in_library, true); assert.equal(m.original_name, 'cover.HEIC');
  assert.equal((await http('POST', '/media/drive/import', { id: '../../etc' })).status, 400);
  assert.equal((await http('POST', '/media/drive/resolve', { links: [] })).status, 400);
});

test('a reel from photos and a clip; Drive folders resume after a failed download', async () => {
  const still = await media.saveBuffer(user.id, photo, { inLibrary: false, originalName: 'still.jpg' });
  const mixed = await finish(video.createJob(user, body({ clip_media_ids: [still.id, talk.id], style: 'clean' })));
  assert.equal(mixed.status, 'done', mixed.error);
  assert.equal(mixed.style, 'clean');
  assert.ok(!mixed.notes.some((n) => /Motion graphics/.test(n)), 'clean cuts never try Remotion');
  if (await (await import('../src/services/video-editor/hyperframes.js')).hyperframesAvailable()) assert.equal(mixed.engine, 'hyperframes', JSON.stringify(mixed.notes));
  const p = await probe(one('SELECT path FROM media WHERE id=?', mixed.output.id).path);
  assert.equal(p.width, 1080); assert.equal(p.height, 1920);
  const planned = calls.filter((c) => c.kind === 'chat').at(-1);
  assert.match(JSON.stringify(planned.body), /photo \(item 1\), still image shown with a slow zoom/, 'the editor is told which shots are photos');

  driveFlaky = true;
  const before = calls.filter((c) => c.kind === 'drive-download').length;
  const j = video.createJob(user, body({ clip_media_ids: [], drive_links: ['https://drive.google.com/drive/folders/1DriveFolderAbcd'] }));
  const failed = await finish(j);
  assert.equal(failed.status, 'failed', 'the third file failed to download');
  assert.equal(failed.clip_media_ids.length, 2, 'the two files before it were imported');
  assert.equal(failed.drive_links.length, 1, 'the failed file stays queued');
  video.retryJob(user, j.id);
  const done = await finish(j);
  assert.equal(done.status, 'done', done.error);
  assert.equal(done.clip_media_ids.length, 3);
  assert.deepEqual(done.drive_links, []);
  const downloads = calls.filter((c) => c.kind === 'drive-download').slice(before).map((c) => c.id);
  assert.deepEqual(downloads, ['1DriveVideoAbc', '1DriveFlakyAbc', '1DriveFlakyAbc'], 'nothing downloaded twice except the file that failed');
});

test('HyperFrames composition: safe markup, 3-5 word captions with one emphasis, ducking, punch-in on jump cuts', async () => {
  const hf = await import('../src/services/video-editor/hyperframes.js');
  const words = 'this is the only pilates trick you really need for a stronger core today'.split(' ').map((w, i) => ({ word: w, start: i * 0.35, end: i * 0.35 + 0.3 }));
  const groups = hf.captionGroupsHF(words);
  assert.ok(groups.every((g) => g.words.length >= 2 && g.words.length <= 6), JSON.stringify(groups.map((g) => g.words.length)));
  assert.ok(groups.every((g) => g.words.filter((w) => w.emphasis).length <= 1), 'at most one emphasised word per caption');
  const duck = hf.duckingPoints([{ start: 1, end: 3 }], 8);
  assert.ok(duck.points.some((p) => p.v < 0.2), 'music drops under speech');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'lrmsmm-hf-'));
  const talkFile = one('SELECT path FROM media WHERE id=?', talk.id).path;
  const wideFile = one('SELECT path FROM media WHERE id=?', wide.id).path;
  const r = await hf.buildComposition(work, {
    total: 6,
    timeline: [
      { file: talkFile, width: 720, height: 1280, hasAudio: true, start: 0, end: 2, outStart: 0 },
      { file: talkFile, width: 720, height: 1280, hasAudio: true, start: 3, end: 5, outStart: 2 },
      { file: wideFile, width: 1280, height: 720, hasAudio: false, start: 0, end: 2, outStart: 4, transition: 'fade' },
    ],
    hook: { text: 'Kelas <script>alert(1)</script> pagi' },
    overlays: [{ text: 'Rp 150rb & gratis "mat"', start: 4.2, end: 5.8 }],
    words: words.slice(0, 8), speech: [{ start: 0, end: 4 }], music: { file: path.join(dir, 'beat.mp3') },
  });
  const html = fs.readFileSync(path.join(work, 'index.html'), 'utf8');
  assert.ok(!html.includes('<script>alert'), 'text is escaped');
  assert.match(html, /Kelas &lt;script&gt;/);
  assert.ok(!html.includes(tmp) && !html.includes(dir), 'no server paths reach the page');
  assert.match(html, /tl\.set\("#s1w",\{scale:1\.12\}/, 'the jump cut back into the same take is punched in');
  assert.match(html, /id="s2b"[^>]*blur\(40px\)/, 'landscape footage sits on a blurred copy');
  assert.match(html, /data-automation=/);
  assert.equal(r.assets.length, 3);
  assert.equal(fs.statSync(path.join(work, 'assets', 'a0.mp4')).ino, fs.statSync(talkFile).ino, 'uploads are hard-linked, not copied');
  assert.ok(fs.existsSync(path.join(work, 'compositions', 'captions.html')));
  if (!(await hf.hyperframesAvailable())) { fs.rmSync(work, { recursive: true, force: true }); return; }
  // With Chrome present (the production image), render it and run the final check.
  const qa = await import('../src/services/video-editor/qa.js');
  const raw = path.join(work, 'raw.mp4'), out = path.join(work, 'out.mp4');
  let last = 0;
  await hf.renderHyperframes(work, raw, { onProgress: (f) => { last = f; } });
  assert.ok(last > 0.5, 'progress is reported');
  await qa.normaliseLoudness(raw, out);
  const review = await qa.reviewVideo(out, { expected: 6, hasAudio: true });
  assert.equal(review.facts.width, 1080); assert.equal(review.facts.height, 1920);
  assert.ok(Math.abs(review.facts.duration - 6) < 0.2, String(review.facts.duration));
  assert.ok(review.ok, review.problems.join(' '));
  assert.ok(Math.abs(review.facts.lufs + 14) < 2.5, `loudness near -14 LUFS (${review.facts.lufs})`);
  fs.rmSync(work, { recursive: true, force: true });
});

test('Remotion motion graphics: style choice, licence gate, local-only asset server, safe props', async () => {
  const rm = await import('../src/services/video-editor/remotion.js');
  // Style: validated; the default keeps the old request hash so old replays still match.
  assert.equal((await http('POST', '/video-jobs', body({ style: 'fancy' }))).status, 400);
  const plain = video.createJob(user, body({ request_id: 'video-style-1' }));
  assert.equal(plain.style, 'motion');
  assert.equal(video.createJob(user, body({ request_id: 'video-style-1', style: 'motion' })).replayed, true, 'explicit default replays the same request');
  assert.throws(() => video.createJob(user, body({ request_id: 'video-style-1', style: 'clean' })), /different video/);
  video.cancelJob(user, plain.id);
  // Licence gate: only with the company licence key, or evaluation mode for tests.
  const saved = { key: process.env.REMOTION_LICENSE_KEY, ev: process.env.REMOTION_EVALUATION };
  delete process.env.REMOTION_LICENSE_KEY; delete process.env.REMOTION_EVALUATION;
  assert.equal(rm.remotionLicensed(), false);
  process.env.REMOTION_LICENSE_KEY = 'fixture-licence';
  assert.equal(rm.remotionLicensed(), true);
  if (saved.key === undefined) delete process.env.REMOTION_LICENSE_KEY; else process.env.REMOTION_LICENSE_KEY = saved.key;
  if (saved.ev !== undefined) process.env.REMOTION_EVALUATION = saved.ev;

  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'lrmsmm-rm-'));
  const assetsDir = path.join(work, 'assets');
  const srv = await rm.serveAssets(assetsDir);
  const talkFile = one('SELECT path FROM media WHERE id=?', talk.id).path;
  const wideFile = one('SELECT path FROM media WHERE id=?', wide.id).path;
  const words = 'kelas pilates pagi ini bikin semangat seharian penuh'.split(' ').map((w, i) => ({ word: w, start: 0.2 + i * 0.4, end: 0.5 + i * 0.4 }));
  const props = await rm.buildProps(assetsDir, srv.base, {
    total: 6,
    timeline: [
      { file: talkFile, width: 720, height: 1280, hasAudio: true, start: 0, end: 2, outStart: 0 },
      { file: talkFile, width: 720, height: 1280, hasAudio: true, start: 3, end: 5, outStart: 2 },
      { file: wideFile, width: 1280, height: 720, hasAudio: false, start: 0, end: 2, outStart: 4, transition: 'fade' },
    ],
    hook: { text: 'Kelas <script>alert(1)</script> pagi' },
    overlays: [{ text: 'Rp 150rb & gratis "mat"', start: 4.2, end: 5.8 }, { text: 'too short', start: 1, end: 1.2 }],
    words, speech: [{ start: 0, end: 4 }], music: { file: path.join(dir, 'beat.mp3'), offset: 0.5 },
  });
  const json = JSON.stringify(props);
  assert.ok(!json.includes(tmp) && !json.includes(dir), 'no server paths reach the browser');
  assert.ok(props.clips.every((c) => c.src.startsWith(srv.base + '/a')), 'media only from the local asset server');
  assert.equal(props.clips[1].punch, true, 'the jump cut back into the same take is punched in');
  assert.equal(props.clips[2].landscape, true);
  assert.equal(props.clips[2].transition, 'fade');
  assert.equal(props.hook.text, 'Kelas <script>alert(1)</script> pagi', 'text stays plain: React renders it as text');
  assert.equal(props.overlays.length, 1, 'overlays too short to read are dropped');
  assert.ok(props.captions.length >= 2 && props.captions.every((g) => g.words.filter((w) => w.emphasis).length <= 1));
  assert.ok(props.music.points.some((p) => p.v < 0.2), 'music drops under speech');
  assert.equal(fs.statSync(path.join(assetsDir, 'a0.mp4')).ino, fs.statSync(talkFile).ino, 'uploads are hard-linked, not copied');
  // The asset server answers only generated names, with byte ranges.
  const ok = await real(srv.base + '/a0.mp4', { headers: { range: 'bytes=0-99' } });
  assert.equal(ok.status, 206); assert.equal((await ok.arrayBuffer()).byteLength, 100);
  for (const bad of ['/..%2Fsecret', '/a0.mp4/../../etc/passwd', '/index.html', '/a9.mp4', '/b0.mp4']) assert.equal((await real(srv.base + bad)).status, 404, bad);
  assert.equal((await real(srv.base + '/a0.mp4', { method: 'POST' })).status, 404);
  if (!(await rm.remotionInstalled()) || !rm.remotionLicensed()) { await srv.close(); fs.rmSync(work, { recursive: true, force: true }); return; }
  // In the production image (bundle + Chrome; CI sets REMOTION_EVALUATION): render and check.
  const qa = await import('../src/services/video-editor/qa.js');
  const raw = path.join(work, 'raw.mp4'), out = path.join(work, 'out.mp4');
  let last = 0;
  await rm.renderRemotion(props, raw, { onProgress: (f) => { last = f; } });
  await srv.close();
  assert.ok(last > 0.5, 'progress is reported');
  await qa.normaliseLoudness(raw, out);
  const review = await qa.reviewVideo(out, { expected: 6, hasAudio: true });
  assert.equal(review.facts.width, 1080); assert.equal(review.facts.height, 1920);
  assert.ok(Math.abs(review.facts.duration - 6) < 0.2, String(review.facts.duration));
  assert.ok(review.ok, review.problems.join(' '));
  fs.rmSync(work, { recursive: true, force: true });
});

test('the image bundles Remotion with the same versions the server renders with', { skip: !fs.existsSync(new URL('../Dockerfile', import.meta.url)) }, () => {
  const docker = fs.readFileSync(new URL('../Dockerfile', import.meta.url), 'utf8');
  const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const all = { ...pkg.dependencies, ...pkg.devDependencies };
  for (const name of ['remotion', '@remotion/bundler', 'react', 'react-dom']) assert.ok(docker.includes(`${name}@${all[name]}`), `${name}@${all[name]} in the Dockerfile bundle stage`);
  assert.equal(all['@remotion/renderer'], all.remotion, 'renderer and bundle are the same Remotion release');
  assert.match(docker, /ENV REMOTION_BUNDLE=\/app\/remotion-bundle/);
  assert.ok(!/REMOTION_EVALUATION/.test(docker), 'production never runs in evaluation mode');
});
