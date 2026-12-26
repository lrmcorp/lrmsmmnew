// Video editor jobs: raw clips (uploads and public Google Drive links) in, one
// edited 1080x1920 reel out, delivered as a draft in review.
//
// Pipeline: import -> probe -> analyse shots -> (transcribe) -> edit plan
// (model, or a heuristic when no model answers) -> fit to length -> snap to the
// music beat -> captions -> one ffmpeg render -> media + draft.
// One job renders at a time on the whole server: encoding is CPU-bound and the
// VPS is shared. Progress refreshes updated_at so the stale sweep only catches
// jobs whose worker really died.
import fs from 'node:fs/promises';
import fss from 'node:fs';
import path from 'node:path';
import { config } from '../../config.js';
import { all, one, run, id, now, sha256 } from '../../db.js';
import { err, parseJSON } from '../../util.js';
import { assertAccount } from '../scope.js';
import * as media from '../media.js';
import { stageText, savedKeyFor, createReelDraft } from '../generator.js';
import { accountSpecialistContext } from '../account-specialist.js';
import { normalizeLanguage, outputLanguageClause } from '../output-language.js';
import { probe } from './ffmpeg.js';
import { analyseClips } from './analyze.js';
import { transcribeClips } from './transcribe.js';
import { detectBeats } from './beats.js';
import { edlSchema, editorSystem, editorPrompt, normaliseEdl, heuristicEdl, fitToTarget, snapEdlToBeats, outLength } from './edl.js';
import { buildAss, wordsOnTimeline } from './captions.js';
import { render, TRANSITIONS } from './render.js';
import { resolveDriveLinks, importDriveFile } from './drive.js';
import { conformClips } from './footage.js';
import { hyperframesAvailable, buildComposition, renderHyperframes } from './hyperframes.js';
import { normaliseLoudness, reviewVideo } from './qa.js';
import { remotionInstalled, remotionLicensed, serveAssets, buildProps, renderRemotion } from './remotion.js';

export const LIMITS = { clips: 30, stillSeconds: 6, driveLinks: 10, minSeconds: 10, maxSeconds: 90, sourceSeconds: 20 * 60, musicBytes: 30 * 1024 * 1024, musicSeconds: 15 * 60, queuedPerUser: 5 };
const STALE_MS = 15 * 60_000;
const workRoot = () => path.join(config.dataDir, 'video-work');
const musicDir = () => path.join(config.dataDir, 'video-music');

// ---------- music library (separate from post media: audio is never published) ----------
export function audioMagic(b) {
  if (!b || b.length < 12) return false;
  const s = (i, n) => b.subarray(i, i + n).toString('latin1');
  return s(0, 3) === 'ID3'                                   // MP3 with ID3 tag
    || (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)               // MPEG frame / ADTS AAC
    || (s(0, 4) === 'RIFF' && s(8, 4) === 'WAVE')               // WAV
    || s(4, 4) === 'ftyp'                                       // M4A / MP4
    || s(0, 4) === 'OggS' || s(0, 4) === 'fLaC';               // Ogg, FLAC
}
export async function saveMusic(user, buf, name = 'music') {
  if (!buf?.length) throw err(400, 'validation_failed', 'The music file is empty.');
  if (buf.length > LIMITS.musicBytes) throw err(400, 'music_too_large', 'Music files are limited to 30 MB.');
  // Only real audio containers reach ffprobe: a playlist or manifest (DASH,
  // HLS) would make ffmpeg fetch URLs from inside the server.
  if (!audioMagic(buf)) throw err(400, 'music_invalid', 'That file is not an audio file. Use MP3, M4A, AAC or WAV.');
  await fs.mkdir(musicDir(), { recursive: true });
  const mid = id('mus');
  const file = path.join(musicDir(), mid);
  await fs.writeFile(file, buf);
  try {
    const p = await probe(file).catch(() => ({ hasAudio: false, duration: 0 }));
    if (!p.hasAudio || !(p.duration > 3)) throw err(400, 'music_invalid', 'That file has no usable audio. Use MP3, M4A, AAC or WAV, at least 3 seconds long.');
    if (p.duration > LIMITS.musicSeconds) throw err(400, 'music_too_long', 'Music tracks are limited to 15 minutes.');
    run('INSERT INTO video_music(id,user_id,name,path,duration_ms,size_bytes,created_at) VALUES(?,?,?,?,?,?,?)', mid, user.id, String(name).replace(/[^\p{L}\p{N} ._()-]/gu, '').slice(0, 120) || 'music', file, Math.round(p.duration * 1000), buf.length, now());
  } catch (e) { await fs.rm(file, { force: true }); throw e; }
  return publicMusic(one('SELECT * FROM video_music WHERE id=?', mid));
}
const publicMusic = (m) => m && { id: m.id, name: m.name, duration_ms: m.duration_ms, size_bytes: m.size_bytes, created_at: m.created_at };
export const listMusic = (user) => all('SELECT * FROM video_music WHERE user_id=? ORDER BY created_at DESC LIMIT 100', user.id).map(publicMusic);
export async function deleteMusic(user, mid) {
  const m = one('SELECT * FROM video_music WHERE id=? AND user_id=?', mid, user.id);
  if (!m) throw err(404, 'not_found', 'Music not found.');
  if (one("SELECT 1 FROM video_jobs WHERE music_id=? AND status IN ('queued','running')", mid)) throw err(409, 'music_in_use', 'A video job that is still running uses this track.');
  await fs.rm(m.path, { force: true });
  run('DELETE FROM video_music WHERE id=?', mid);
}

// ---------- jobs ----------
function publicJob(j) {
  const out = j.output_media_id ? media.publicMedia(one('SELECT * FROM media WHERE id=?', j.output_media_id)) : null;
  const edl = parseJSON(j.edl, null);
  return {
    id: j.id, request_id: j.request_id, account_id: j.account_id, brief: j.brief, target_seconds: j.target_seconds, language: j.language,
    subtitles: !!j.subtitles, style: j.style || 'clean', clip_media_ids: parseJSON(j.clip_media_ids, []), drive_links: parseJSON(j.drive_links, []), music_id: j.music_id,
    status: j.status, stage: j.stage, progress: Math.round(j.progress * 100) / 100, notes: parseJSON(j.notes, []), error: j.error,
    output: out, run_id: j.run_id, title: edl?.title || null, caption: edl?.caption || null, duration_seconds: edl?.duration || null,
    engine: edl?.engine || null, review: edl?.review || null,
    created_at: j.created_at, updated_at: j.updated_at,
  };
}
const rawJob = (user, jid) => {
  const j = one('SELECT * FROM video_jobs WHERE id=? AND user_id=?', jid, user.id);
  if (!j) throw err(404, 'not_found', 'Video job not found.');
  return j;
};
export const getJob = (user, jid) => publicJob(rawJob(user, jid));
export const listJobs = (user) => all('SELECT * FROM video_jobs WHERE user_id=? ORDER BY created_at DESC LIMIT 50', user.id).map(publicJob);

export function createJob(user, body = {}) {
  if (body.confirm_cost !== true) throw err(400, 'cost_confirmation_required', 'Confirm AI usage before starting: the edit plan uses your AI agents, and subtitles use OpenAI transcription.');
  if (typeof body.request_id !== 'string' || !body.request_id || body.request_id.length > 100) throw err(400, 'validation_failed', 'request_id is required (max 100 characters).');
  if (typeof body.account_id !== 'string') throw err(400, 'validation_failed', 'Choose the account this video is for.');
  assertAccount(user, body.account_id);
  const brief = typeof body.brief === 'string' ? body.brief.trim() : '';
  if (brief.length > 4000) throw err(400, 'validation_failed', 'The brief must not exceed 4,000 characters.');
  const target = Number(body.target_seconds ?? 30);
  if (!Number.isInteger(target) || target < LIMITS.minSeconds || target > LIMITS.maxSeconds) throw err(400, 'validation_failed', `Target length must be ${LIMITS.minSeconds}–${LIMITS.maxSeconds} seconds.`);
  const clips = Array.isArray(body.clip_media_ids) ? body.clip_media_ids : [];
  const links = (Array.isArray(body.drive_links) ? body.drive_links : []).map((l) => String(l).trim()).filter(Boolean);
  if (!clips.length && !links.length) throw err(400, 'validation_failed', 'Upload at least one photo or video, or paste a Google Drive link.');
  if (clips.length > LIMITS.clips || new Set(clips).size !== clips.length) throw err(400, 'validation_failed', `Choose up to ${LIMITS.clips} different photos and clips.`);
  if (links.length > LIMITS.driveLinks) throw err(400, 'validation_failed', `Paste up to ${LIMITS.driveLinks} Google Drive links.`);
  for (const mid of clips) if (!one("SELECT 1 FROM media WHERE id=? AND user_id=? AND kind IN ('video','image') AND status='ready'", mid, user.id)) throw err(400, 'validation_failed', 'Each clip must be a photo or video you uploaded yourself.');
  if (body.music_id != null && !one('SELECT 1 FROM video_music WHERE id=? AND user_id=?', body.music_id, user.id)) throw err(400, 'validation_failed', 'Music track not found.');
  const subtitles = body.subtitles === true;
  if (subtitles && !savedKeyFor(user, 'openai')) throw err(400, 'provider_key_missing', 'Subtitles use OpenAI transcription: add your OpenAI API key in personal settings, or turn subtitles off.');
  if (body.style != null && !['motion', 'clean'].includes(body.style)) throw err(400, 'validation_failed', "style must be 'motion' (motion graphics) or 'clean' (clean cuts).");
  const style = body.style || 'motion';
  // style joins the request hash only when it is not the default, so replays of
  // requests made before it existed still match.
  const payload = { account: body.account_id, brief, target, language: normalizeLanguage(body.language), subtitles, clips, links, music: body.music_id || null, ...(style !== 'motion' ? { style } : {}) };
  const hash = sha256(JSON.stringify(payload));
  const existing = one('SELECT * FROM video_jobs WHERE user_id=? AND request_id=?', user.id, body.request_id);
  if (existing) {
    if (existing.request_hash !== hash) throw err(409, 'idempotency_conflict', 'This request_id was used for a different video.');
    return { ...publicJob(existing), replayed: true };
  }
  if (one("SELECT COUNT(*) n FROM video_jobs WHERE user_id=? AND status IN ('queued','running')", user.id).n >= LIMITS.queuedPerUser) throw err(409, 'video_limit', `Wait for your videos in progress to finish (max ${LIMITS.queuedPerUser}).`);
  const jid = id('vid');
  run('INSERT INTO video_jobs(id,user_id,request_id,request_hash,account_id,brief,target_seconds,language,subtitles,style,clip_media_ids,drive_links,music_id,status,stage,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    jid, user.id, body.request_id, hash, body.account_id, brief, target, payload.language, subtitles ? 1 : 0, style, JSON.stringify(clips), JSON.stringify(links), payload.music, 'queued', 'Waiting to start', now(), now());
  return publicJob(one('SELECT * FROM video_jobs WHERE id=?', jid));
}

const controllers = new Map();
let active = null;

export function cancelJob(user, jid) {
  rawJob(user, jid);
  if (!run("UPDATE video_jobs SET status='cancelled',stage='Stopped',updated_at=? WHERE id=? AND status IN ('queued','running')", now(), jid).changes) throw err(409, 'video_state', 'Only waiting or running videos can be stopped.');
  controllers.get(jid)?.abort();
  return getJob(user, jid);
}
export function retryJob(user, jid) {
  const j = rawJob(user, jid);
  if (!['failed', 'cancelled'].includes(j.status)) throw err(409, 'video_state', 'Only failed or stopped videos can be retried.');
  run("UPDATE video_jobs SET status='queued',stage='Waiting to start',progress=0,error=NULL,updated_at=? WHERE id=?", now(), jid);
  return getJob(user, jid);
}
export function deleteJob(user, jid) {
  const j = rawJob(user, jid);
  if (['queued', 'running'].includes(j.status)) throw err(409, 'video_state', 'Stop the video before deleting it.');
  // The finished reel lives on in its draft; only the job record goes.
  run('DELETE FROM video_jobs WHERE id=?', jid);
}

const update = (jid, fields) => {
  const keys = Object.keys(fields);
  run(`UPDATE video_jobs SET ${keys.map((k) => `${k}=?`).join(',')},updated_at=? WHERE id=?`, ...keys.map((k) => fields[k]), now(), jid);
};

export function runVideoTick() {
  const stale = new Date(Date.now() - STALE_MS).toISOString();
  for (const j of all("SELECT id FROM video_jobs WHERE status='running' AND updated_at < ?", stale)) {
    if (j.id !== active?.id) update(j.id, { status: 'failed', error: 'The worker was interrupted. Retry to render again; imported clips are kept.' });
  }
  if (active) return;
  const next = one("SELECT * FROM video_jobs WHERE status='queued' ORDER BY created_at LIMIT 1");
  if (!next || !run("UPDATE video_jobs SET status='running',stage='Starting',updated_at=? WHERE id=? AND status='queued'", now(), next.id).changes) return;
  const user = one('SELECT * FROM users WHERE id=?', next.user_id);
  const ctl = new AbortController();
  controllers.set(next.id, ctl);
  const promise = processJob(user, next.id, ctl.signal)
    .catch((e) => {
      if (one('SELECT status FROM video_jobs WHERE id=?', next.id)?.status !== 'running') return;
      update(next.id, { status: 'failed', error: String(e?.message || e).slice(0, 1000), stage: 'Failed' });
    })
    .finally(() => { controllers.delete(next.id); active = null; });
  active = { id: next.id, promise };
}
export const waitVideo = async () => { while (active) await active.promise; };

async function processJob(user, jid, signal) {
  const job = one('SELECT * FROM video_jobs WHERE id=?', jid);
  const notes = [];
  const step = (stage, progress) => { if (signal.aborted) throw err(409, 'video_cancelled', 'The video job was stopped.'); update(jid, { stage, progress, notes: JSON.stringify(notes) }); };
  const workDir = path.join(workRoot(), jid);
  await fs.rm(workDir, { recursive: true, force: true });
  await fs.mkdir(workDir, { recursive: true });
  try {
    // 1. Import Drive links. Links are first resolved into a queue of files,
    // which is saved; each imported file leaves the queue and joins
    // clip_media_ids. A retry after a failed download resumes the queue
    // instead of downloading everything again or forgetting the rest.
    let clipIds = parseJSON(job.clip_media_ids, []);
    let pending = parseJSON(job.drive_links, []);
    if (pending.some((x) => typeof x === 'string')) {
      step('Reading Google Drive links', 0.02);
      const { files, skipped } = await resolveDriveLinks(pending.filter((x) => typeof x === 'string'), { max: LIMITS.clips });
      pending = [...pending.filter((x) => typeof x === 'object'), ...files];
      for (const x of skipped.slice(0, 5)) notes.push(`Skipped ${x.name}: ${x.reason}.`);
      update(jid, { drive_links: JSON.stringify(pending) });
    }
    for (let i = 0; pending.length; i++) {
      if (clipIds.length >= LIMITS.clips) { notes.push(`Only the first ${LIMITS.clips} photos and clips were used.`); pending = []; update(jid, { drive_links: '[]' }); break; }
      const f = pending[0];
      step(`Downloading from Google Drive: ${f.name || 'file ' + (i + 1)}`, 0.02 + Math.min(0.08, 0.01 * i));
      const m = await importDriveFile(user.id, f);
      clipIds.push(m.id); pending.shift();
      update(jid, { clip_media_ids: JSON.stringify(clipIds), drive_links: JSON.stringify(pending) });
    }
    // 2. Probe. Photos become still shots with a slow zoom.
    step('Reading clips', 0.1);
    const clips = [];
    for (const [index, mid] of clipIds.entries()) {
      const m = one("SELECT * FROM media WHERE id=? AND user_id=? AND kind IN ('video','image') AND status='ready'", mid, user.id);
      if (!m?.path || !fss.existsSync(m.path)) throw err(400, 'clip_missing', `Item ${index + 1} is no longer available; upload it again.`);
      if (m.kind === 'image') { clips.push({ index, file: m.path, image: true, duration: LIMITS.stillSeconds, width: m.width || 1080, height: m.height || 1350, hasVideo: true, hasAudio: false }); continue; }
      const p = await probe(m.path, { signal });
      if (!p.hasVideo || p.duration < 0.8) { notes.push(`Clip ${index + 1} has no usable video and was skipped.`); continue; }
      clips.push({ index, file: m.path, ...p });
    }
    if (!clips.length) throw err(400, 'no_clips', 'None of the photos or clips is usable.');
    // Footage intake: variable frame rate, HDR, HEVC/ProRes or rotated clips get
    // a steady 30 fps H.264 SDR working copy; uploaded originals stay untouched.
    {
      const conformed = await conformClips(clips, workDir, { signal, onStep: (s) => step(s, 0.12) });
      clips.splice(0, clips.length, ...conformed.clips);
      notes.push(...conformed.notes);
    }
    if (clips.filter((c) => !c.image).reduce((n, c) => n + c.duration, 0) > LIMITS.sourceSeconds) throw err(400, 'clips_too_long', 'Raw clips are limited to 20 minutes in total per video.');
    // 3. Shots and key frames.
    const candidates = await analyseClips(clips, workDir, { signal, onStep: (s) => step(s, 0.15) });
    // 4. Words.
    let words = [];
    if (job.subtitles) {
      step('Transcribing speech', 0.35);
      const lang = normalizeLanguage(job.language);
      words = await transcribeClips(clips, savedKeyFor(user, 'openai'), workDir, { language: lang === 'en' || lang === 'id' ? lang : undefined, signal, onStep: (s) => step(s, 0.38) });
      if (!words.length) notes.push('No speech was found, so the video has no subtitles.');
    }
    // 5. Edit plan.
    step('Planning the edit', 0.45);
    const music = job.music_id ? one('SELECT * FROM video_music WHERE id=? AND user_id=?', job.music_id, user.id) : null;
    if (job.music_id && !music) notes.push('The chosen music track was deleted; the video uses its own sound.');
    let edl;
    try {
      const images = await Promise.all(candidates.map(async (c) => ({ mime: 'image/jpeg', data: (await fs.readFile(c.thumb)).toString('base64') })));
      const brand = JSON.stringify(accountSpecialistContext(user, [{ account_id: job.account_id }])).slice(0, 6000);
      const result = await stageText(user, 'concept', {
        sessionId: `video:${jid}`, images, jsonSchema: edlSchema, maxTokens: 4000,
        system: editorSystem({ target: job.target_seconds, languageClause: outputLanguageClause(job.language), brandContext: brand, hasMusic: !!music, subtitles: !!job.subtitles }),
        prompt: editorPrompt({ brief: job.brief, candidates, words }),
      });
      let raw;
      try { raw = JSON.parse(String(result.text).replace(/^\s*```(?:json)?\s*/i, '').replace(/\s*```\s*$/, '')); } catch { raw = null; }
      edl = normaliseEdl(raw, candidates);
      if (result.usage?.served_by) notes.push(`Edit planned by ${result.usage.served_by} (fallback).`);
      if (!edl.segments.length) throw err(422, 'edl_empty', 'The AI editor returned no usable shots.');
    } catch (e) {
      if (signal.aborted) throw e;
      notes.push(`AI editor unavailable (${String(e?.message || e).slice(0, 160)}); an automatic edit was used.`);
      edl = heuristicEdl(candidates, { target: job.target_seconds, brief: job.brief });
    }
    edl = fitToTarget(edl, candidates, job.target_seconds);
    const durations = Object.fromEntries(clips.map((c) => [c.index, c.duration]));
    let segments = edl.segments;
    let beats = [];
    if (music) {
      step('Finding the beat', 0.52);
      beats = await detectBeats(music.path, workDir, { seconds: job.target_seconds + 30, signal }).catch(() => []);
      segments = snapEdlToBeats(segments, beats, durations);
    }
    // 6. Captions on the output timeline.
    let t = 0;
    const timeline = segments.map((s, i) => {
      const td = i ? TRANSITIONS[s.transition].d : 0;
      const outStart = t - td; t = outStart + (s.end - s.start);
      return { ...s, outStart: Math.max(0, outStart) };
    });
    const total = t;
    const overlays = timeline.filter((s) => s.overlay).map((s) => ({ text: s.overlay, start: s.outStart + 0.15, end: s.outStart + (s.end - s.start) - 0.1 }));
    const assFile = path.join(workDir, 'text.ass');
    await fs.writeFile(assFile, buildAss({ hook: edl.hook ? { text: edl.hook, end: Math.min(2.6, total) } : null, overlays, words: wordsOnTimeline(words, timeline), total }));
    // 7. Render: HyperFrames (HTML + GSAP in headless Chrome) when available,
    // else the single-pass ffmpeg render. Both end with the same final check.
    step('Rendering', 0.55);
    const output = path.join(workDir, 'output.mp4');
    let lastWrite = 0;
    const withClip = (s) => { const c = clips.find((x) => x.index === s.clip); return { ...s, file: c.file, width: c.width, height: c.height, hasAudio: c.hasAudio, image: !!c.image }; };
    const progress = (from, span) => (f) => { if (Date.now() - lastWrite > 2000) { lastWrite = Date.now(); step('Rendering', from + span * f); } };
    let engine = 'ffmpeg', finalTotal = total, review = null;
    // Hard cuts (no transition soup): pieces follow each other; "fade" dips in.
    // Shared by the Remotion and HyperFrames renders.
    let at = 0;
    const hfTimeline = segments.map((s) => { const x = { ...withClip(s), outStart: at }; at += s.end - s.start; return x; });
    const hfTotal = at;
    const hfWords = wordsOnTimeline(words, hfTimeline);
    const speech = hfWords.length ? hfWords : hfTimeline.filter((s) => s.hasAudio).map((s) => ({ start: s.outStart, end: s.outStart + (s.end - s.start) }));
    const hfOverlays = hfTimeline.filter((s) => s.overlay).map((s) => ({ text: s.overlay, start: s.outStart + 0.15, end: s.outStart + (s.end - s.start) - 0.1 }));
    const hfMusic = music ? { file: music.path, offset: beats.length ? beats[0] : 0 } : null;
    const hfStills = hfTimeline.filter((s) => s.image).map((s) => ({ start: s.outStart, end: s.outStart + (s.end - s.start) }));
    // Motion graphics (Remotion): only with its licence key, and only when installed.
    if ((job.style || 'clean') === 'motion') {
      if (!(await remotionInstalled())) notes.push('Motion graphics are not installed on this server; clean cuts were used.');
      else if (!remotionLicensed()) notes.push('Motion graphics need the Remotion company licence key on the server; clean cuts were used.');
      else {
        let assets = null;
        try {
          const rmDir = path.join(workDir, 'rm');
          assets = await serveAssets(rmDir);
          const props = await buildProps(rmDir, assets.base, { timeline: hfTimeline, total: hfTotal, hook: edl.hook ? { text: edl.hook } : null, overlays: hfOverlays, words: hfWords, music: hfMusic, speech });
          const raw = path.join(workDir, 'rm-raw.mp4');
          await renderRemotion(props, raw, { signal, onProgress: progress(0.55, 0.33) });
          await assets.close(); assets = null;
          step('Balancing sound', 0.9);
          await normaliseLoudness(raw, output, { signal });
          step('Checking the video', 0.93);
          review = await reviewVideo(output, { expected: hfTotal, hasAudio: true, stills: hfStills, signal });
          if (!review.ok) throw new Error(review.problems.join(' '));
          engine = 'remotion'; finalTotal = hfTotal; segments = hfTimeline;
        } catch (e) {
          if (signal.aborted) throw e;
          notes.push(`Motion graphics render unavailable (${String(e?.message || e).slice(0, 160)}); clean cuts were used.`);
          review = null;
        } finally { await assets?.close(); }
      }
    }
    if (engine === 'ffmpeg' && await hyperframesAvailable()) {
      try {
        const hfDir = path.join(workDir, 'hf');
        await buildComposition(hfDir, {
          timeline: hfTimeline, total: hfTotal,
          hook: edl.hook ? { text: edl.hook } : null,
          overlays: hfOverlays, words: hfWords, music: hfMusic, speech,
        });
        const raw = path.join(workDir, 'hf-raw.mp4');
        await renderHyperframes(hfDir, raw, { signal, onProgress: progress(0.55, 0.33) });
        step('Balancing sound', 0.9);
        await normaliseLoudness(raw, output, { signal });
        step('Checking the video', 0.93);
        review = await reviewVideo(output, { expected: hfTotal, hasAudio: true, stills: hfStills, signal });
        if (!review.ok) throw new Error(review.problems.join(' '));
        engine = 'hyperframes'; finalTotal = hfTotal; segments = hfTimeline;
      } catch (e) {
        if (signal.aborted) throw e;
        notes.push(`HyperFrames render unavailable (${String(e?.message || e).slice(0, 160)}); the standard render was used.`);
        review = null;
      }
    }
    if (engine === 'ffmpeg') {
      await render({
        segments: segments.map(withClip),
        music: music ? { file: music.path, offset: beats.length ? beats[0] : 0 } : null,
        assFile, output, workDir, signal,
        onProgress: progress(0.55, 0.38),
      });
      step('Checking the video', 0.94);
      review = await reviewVideo(output, { expected: total, hasAudio: true, stills: timeline.filter((s) => clips.find((c) => c.index === s.clip)?.image).map((s) => ({ start: s.outStart, end: s.outStart + (s.end - s.start) })), signal }).catch(() => null);
    }
    for (const p of review?.problems || []) notes.push(`Check: ${p}`);
    // 8. Media + draft.
    step('Saving', 0.98);
    const m = await media.registerFile(user.id, output, { originalName: `${(edl.title || 'edited-video').replace(/[^\p{L}\p{N} _-]/gu, '').slice(0, 60) || 'edited-video'}.mp4`, inLibrary: false });
    const runId = createReelDraft(user, {
      requestId: `video-${jid}`, accountId: job.account_id, title: edl.title || 'Edited video', caption: edl.caption || job.brief, brief: job.brief, mediaId: m.id, language: job.language,
      note: `Edited automatically from ${clips.length} photo(s)/clip(s) into ${finalTotal.toFixed(1)} s${music ? ' with your music' : ''}${words.length ? ' and subtitles' : ''}. Watch the whole video before approving publication.`,
    });
    update(jid, { status: 'done', stage: 'Done', progress: 1, output_media_id: m.id, run_id: runId, edl: JSON.stringify({ title: edl.title, hook: edl.hook, caption: edl.caption, duration: +finalTotal.toFixed(2), engine, review: review?.facts || null, segments: engine !== 'ffmpeg' ? segments.map(({ file, ...s }) => s) : timeline }), notes: JSON.stringify(notes), error: null });
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}

/** Remove leftovers of jobs interrupted mid-render (called at start-up). */
export function cleanWorkDirs() {
  fss.rmSync(workRoot(), { recursive: true, force: true });
}
