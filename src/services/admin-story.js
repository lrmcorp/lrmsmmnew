// Post an Instagram Story now, with the branch name rendered into the media
// (owner request 2026-12-29): Admins upload the instructor session recordings
// that used to go only to the WhatsApp group. Instagram's API cannot add text
// stickers, so a small bold label ("Daily Dose Green Garden") is drawn into a
// copy of the photo or video. The upload itself is removed once the copy
// exists, and the copy is purged after the Story is live (purgePublishedMedia).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import sharp from 'sharp';
import { one, all, kvGet, kvSet, run, id, now } from '../db.js';
import { err, parseJSON } from '../util.js';
import { assertAccount } from './scope.js';
import { createPost } from './posts.js';
import * as media from './media.js';

export const LABEL_MAX = 40;
export const STORY_TARGET_PER_DAY = 2;

/** Brand + branch, without repeating the brand: "Daily Dose" + "Green Garden". */
export function defaultLabel(user, account) {
  const brand = String(account?.brand || '').trim();
  const branch = String(user?.branch || '').trim();
  if (!branch) return brand;
  if (!brand || branch.toLowerCase().includes(brand.toLowerCase())) return branch;
  return `${brand} ${branch}`;
}

const escapeMarkup = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** A rounded dark pill with white bold text, sized for a frame `width` px wide. */
export async function labelPng(text, width) {
  const size = Math.max(18, Math.round(width * 0.04));
  const glyphs = await sharp({ text: { text: `<span foreground="white" font_weight="bold">${escapeMarkup(text)}</span>`, font: `Inter ${size}px`, rgba: true, dpi: 72 } }).png().toBuffer();
  const g = await sharp(glyphs).metadata();
  const padX = Math.round(size * 0.75), padY = Math.round(size * 0.45);
  const w = Math.min(width - 2 * Math.round(width * 0.05), g.width + 2 * padX), h = g.height + 2 * padY;
  const pill = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}"><rect width="${w}" height="${h}" rx="${Math.round(h / 2)}" fill="rgba(17,17,17,0.55)"/></svg>`);
  const fitted = g.width > w - 2 * padX ? await sharp(glyphs).resize({ width: w - 2 * padX }).png().toBuffer() : glyphs;
  const t = await sharp(fitted).metadata();
  return sharp(pill).composite([{ input: fitted, left: Math.round((w - t.width) / 2), top: Math.round((h - t.height) / 2) }]).png().toBuffer();
}

// Above Instagram's reply bar, centred.
const bottomGap = (height) => Math.round(height * 0.16);

function ffmpeg(args) {
  return new Promise((resolve, reject) => {
    const p = spawn('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args], { stdio: ['ignore', 'ignore', 'pipe'] });
    let e = '';
    p.stderr.on('data', (d) => { e = (e + d).slice(-2000); });
    p.on('error', reject);
    p.on('close', (code) => (code === 0 ? resolve() : reject(new Error(e.trim() || `ffmpeg exited with ${code}`))));
  });
}
function ffprobeSize(file) {
  return new Promise((resolve) => {
    const p = spawn('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height:stream_side_data=rotation', '-of', 'json', file]);
    let o = '';
    p.stdout.on('data', (d) => { o += d; });
    p.on('close', () => {
      try {
        const s = JSON.parse(o).streams[0];
        const rot = Math.abs(Number(s.side_data_list?.find((x) => x.rotation != null)?.rotation || 0)) % 180;
        resolve(rot === 90 ? { width: s.height, height: s.width } : { width: s.width, height: s.height });
      } catch { resolve(null); }
    });
    p.on('error', () => resolve(null));
  });
}

/** Write a labelled copy of `src` (photo or video) and return its path. */
export async function renderLabelled(src, kind, label) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'story-label-'));
  try {
    if (kind === 'image') {
      const img = sharp(src).rotate();
      const meta = await img.metadata();
      const swap = meta.orientation >= 5;
      const W = swap ? meta.height : meta.width, H = swap ? meta.width : meta.height;
      const out = path.join(dir, 'story.jpg');
      if (!label) { await img.jpeg({ quality: 92 }).toFile(out); return { out, dir }; }
      const pill = await labelPng(label, W);
      const p = await sharp(pill).metadata();
      await img.composite([{ input: pill, left: Math.round((W - p.width) / 2), top: Math.max(0, H - p.height - bottomGap(H)) }]).jpeg({ quality: 92 }).toFile(out);
      return { out, dir };
    }
    const size = await ffprobeSize(src);
    if (!size) throw err(422, 'story_video_unreadable', 'This video could not be read. Export it again as MP4 and retry.');
    const outW = Math.min(1080, size.width) & ~1, outH = Math.round((size.height * outW) / size.width / 2) * 2;
    const out = path.join(dir, 'story.mp4');
    const common = ['-map', '0:a?', '-c:a', 'aac', '-b:a', '128k', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '21', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-threads', '2'];
    if (!label) {
      await ffmpeg(['-i', src, '-map', '0:v:0', '-vf', `scale=${outW}:${outH}`, ...common, out]);
      return { out, dir };
    }
    const pngPath = path.join(dir, 'label.png');
    fs.writeFileSync(pngPath, await labelPng(label, outW));
    await ffmpeg(['-i', src, '-i', pngPath, '-filter_complex', `[0:v]scale=${outW}:${outH}[v];[v][1:v]overlay=(W-w)/2:H-h-${bottomGap(outH)}[o]`, '-map', '[o]', ...common, out]);
    return { out, dir };
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    throw e;
  }
}

// ---- job: label, then publish now ----
const jobKey = (jid) => `admin-story:${jid}`;
const reqKey = (uid, rid) => `admin-story-req:${uid}:${rid}`;
const jobs = [];
let busy = false;

function save(job) { kvSet(jobKey(job.id), JSON.stringify(job)); return job; }
export function getJob(user, jid) {
  const job = parseJSON(kvGet(jobKey(jid)), null);
  if (!job || job.user_id !== user.id) throw err(404, 'not_found', 'Story not found.');
  if (job.post_id) {
    const t = one('SELECT status,error_message FROM post_targets WHERE post_id=?', job.post_id);
    if (t?.status === 'published') job.status = 'published';
    else if (t?.status === 'failed') { job.status = 'failed'; job.error = t.error_message || 'Instagram rejected this Story.'; }
    else if (t) job.status = 'publishing';
  }
  const { user_id, ...pub } = job;
  return pub;
}

/** Validate and queue. Returns the job; the same request_id returns the same job. */
export function startStory(user, body = {}) {
  const rid = typeof body.request_id === 'string' ? body.request_id.trim() : '';
  if (!rid || rid.length > 100) throw err(400, 'validation_failed', 'request_id is required.');
  const existing = kvGet(reqKey(user.id, rid));
  if (existing) return getJob(user, existing);
  assertAccount(user, body.account_id);
  const account = one('SELECT id,platform,brand,username FROM accounts WHERE id=?', body.account_id);
  if (account.platform !== 'instagram') throw err(400, 'validation_failed', 'Stories can only be posted to an Instagram account.');
  const m = one('SELECT * FROM media WHERE id=? AND user_id=?', body.media_id, user.id);
  if (!m || m.status !== 'ready' || !m.path) throw err(404, 'not_found', 'Upload the photo or video first.');
  if (m.kind === 'video') {
    const s = (m.duration_ms || 0) / 1000;
    if (s && (s < 3 || s > 60)) throw err(400, 'story_video_length', `A Story video must be 3–60 seconds. This one is ${Math.round(s)} seconds.`);
  }
  const label = String(body.label ?? defaultLabel(user, account)).replace(/\s+/g, ' ').trim();
  if (label.length > LABEL_MAX) throw err(400, 'validation_failed', `Keep the label to ${LABEL_MAX} characters.`);
  const job = save({ id: id('sty'), user_id: user.id, account_id: account.id, media_id: m.id, label, request_id: rid, status: 'preparing', created_at: now() });
  kvSet(reqKey(user.id, rid), job.id);
  jobs.push(job.id);
  setImmediate(drain);
  return getJob(user, job.id);
}

async function drain() {
  if (busy) return;
  busy = true;
  try {
    while (jobs.length) await process1(jobs.shift());
  } finally { busy = false; }
}

async function process1(jid) {
  const job = parseJSON(kvGet(jobKey(jid)), null);
  if (!job || job.status !== 'preparing') return;
  const user = one('SELECT * FROM users WHERE id=?', job.user_id);
  const src = one('SELECT * FROM media WHERE id=?', job.media_id);
  let tmp = null;
  try {
    if (!user || !src?.path) throw err(404, 'not_found', 'The upload is no longer available. Upload it again.');
    tmp = await renderLabelled(src.path, src.kind, job.label);
    const copy = await media.registerFile(user.id, tmp.out, { inLibrary: false, originalName: `story-${job.id}${src.kind === 'video' ? '.mp4' : '.jpg'}` });
    // The upload is not needed once the labelled copy exists.
    try { media.deleteMedia(src.id); } catch { /* still referenced elsewhere: purge removes it later */ }
    const { post } = createPost(user, { content: '', media_ids: [copy.id], targets: [{ account_id: job.account_id, options: { format: 'story' } }] },
      { source: 'admin_story', idempotencyKey: 'admin-story-' + job.request_id });
    run('UPDATE posts SET source=? WHERE id=?', 'admin_story', post.id);
    save({ ...job, status: 'publishing', post_id: post.id, media_id: copy.id });
  } catch (e) {
    console.warn(`[admin-story] ${jid} failed: ${e.code || ''} ${e.message}`);
    save({ ...job, status: 'failed', error: e.code === 'story_video_unreadable' || e.status < 500 ? e.message : 'The Story could not be prepared. Try again, or export the video as MP4.' });
  } finally {
    if (tmp?.dir) fs.rmSync(tmp.dir, { recursive: true, force: true });
  }
}

/** Jobs left mid-way by a restart cannot resume: mark them so the Admin can retry. */
export function failInterrupted() {
  for (const r of all("SELECT k,v FROM kv WHERE k LIKE 'admin-story:%'")) {
    const job = parseJSON(r.v, null);
    if (job?.status === 'preparing') save({ ...job, status: 'failed', error: 'The server restarted while preparing this Story. Post it again.' });
  }
}

// ---- KPI: published Stories per person per WIB day ----
const wibDay = (iso) => new Date(Date.parse(iso) + 7 * 3600e3).toISOString().slice(0, 10);

/** { [user_id]: { stories, days: {date: n}, days_met } } for Stories published in [fromIso, toIso). */
export function storyCounts(fromIso, toIso) {
  const rows = all(`SELECT p.created_by uid, t.published_at FROM post_targets t JOIN posts p ON p.id=t.post_id
    WHERE t.status='published' AND t.platform='instagram' AND t.options LIKE '%"format":"story"%'
      AND p.source='admin_story' AND t.published_at >= ? AND t.published_at < ?`, fromIso, toIso);
  const out = {};
  for (const r of rows) {
    const o = (out[r.uid] ||= { stories: 0, days: {} });
    o.stories++;
    const d = wibDay(r.published_at);
    o.days[d] = (o.days[d] || 0) + 1;
  }
  for (const o of Object.values(out)) o.counted = Object.values(o.days).reduce((s, n) => s + Math.min(STORY_TARGET_PER_DAY, n), 0);
  return out;
}
