// Turn raw clips into a list of candidate shots the editor can choose from:
// scene cuts (ffmpeg's scene score), long takes split into windows, how much of
// each window has sound above the noise floor, and one small thumbnail per
// shot for the model to look at.
import fs from 'node:fs/promises';
import path from 'node:path';
import { runFfmpeg } from './ffmpeg.js';

const SCENE_THRESHOLD = 0.3;
const WINDOW = 4;          // seconds: long takes are offered in windows this long
const MIN_SHOT = 0.8;      // shorter shots are merged into their neighbour
export const MAX_CANDIDATES = 36;

/** Scene-cut times (seconds) for one clip. */
export async function sceneCuts(file, workDir, { signal } = {}) {
  const out = path.join(workDir, `scenes-${path.basename(file)}.txt`);
  await runFfmpeg(['-hide_banner', '-nostats', '-threads', '2', '-i', file, '-an', '-vf',
    `scale=256:-2,select='gt(scene,${SCENE_THRESHOLD})',metadata=print:file=${out.replace(/([\\:'])/g, '\\$1')}`, '-f', 'null', '-'], { signal });
  const text = await fs.readFile(out, 'utf8').catch(() => '');
  await fs.rm(out, { force: true });
  return [...text.matchAll(/pts_time:([\d.]+)/g)].map((m) => Number(m[1])).filter(Number.isFinite);
}

/** Intervals [start, end] with sound above -35 dB (speech, action, ambience). */
export async function soundRanges(file, duration, { signal } = {}) {
  const { stderr } = await runFfmpeg(['-hide_banner', '-nostats', '-i', file, '-vn', '-af', 'silencedetect=noise=-35dB:d=0.35', '-f', 'null', '-'], { signal });
  const silences = [];
  let start = null;
  for (const line of stderr.split('\n')) {
    const s = line.match(/silence_start: ([\d.]+)/); if (s) start = Number(s[1]);
    const e = line.match(/silence_end: ([\d.]+)/); if (e && start !== null) { silences.push([start, Number(e[1])]); start = null; }
  }
  if (start !== null) silences.push([start, duration]);
  const sound = []; let t = 0;
  for (const [a, b] of silences) { if (a > t) sound.push([t, a]); t = Math.max(t, b); }
  if (t < duration) sound.push([t, duration]);
  return sound;
}

const overlap = (a0, a1, ranges) => ranges.reduce((n, [b0, b1]) => n + Math.max(0, Math.min(a1, b1) - Math.max(a0, b0)), 0);

/** Scene cuts -> shots; merge slivers; split long takes into windows. */
export function shotsFrom(cuts, duration) {
  const edges = [0, ...cuts.filter((c) => c > 0.05 && c < duration - 0.05).sort((a, b) => a - b), duration];
  let shots = [];
  for (let i = 0; i < edges.length - 1; i++) shots.push([edges[i], edges[i + 1]]);
  // Merge slivers into the previous shot.
  shots = shots.reduce((acc, s) => { if (acc.length && s[1] - s[0] < MIN_SHOT) acc.at(-1)[1] = s[1]; else acc.push([...s]); return acc; }, []);
  if (shots.length > 1 && shots[0][1] - shots[0][0] < MIN_SHOT) { shots[1][0] = 0; shots.shift(); }
  const out = [];
  for (const [a, b] of shots) {
    const n = Math.max(1, Math.round((b - a) / WINDOW));
    const len = (b - a) / n;
    for (let k = 0; k < n; k++) out.push([a + k * len, a + (k + 1) * len]);
  }
  return out.filter(([a, b]) => b - a >= 0.5);
}

/** Evenly thin a candidate list to `max`, keeping order. */
export function thin(list, max) {
  if (list.length <= max) return list;
  const step = list.length / max;
  return Array.from({ length: max }, (_, i) => list[Math.floor(i * step)]);
}

/**
 * Analyse every clip. clips: [{ index, file, duration, hasAudio }].
 * Returns candidates: [{ id, clip, start, end, sound, thumb }].
 */
export async function analyseClips(clips, workDir, { signal, onStep } = {}) {
  let candidates = [];
  for (const c of clips) {
    if (c.image) { candidates.push({ clip: c.index, start: 0, end: c.duration, sound: 0, photo: true }); continue; }
    onStep?.(`Analysing clip ${c.index + 1} of ${clips.length}`);
    const cuts = c.duration > 2 ? await sceneCuts(c.file, workDir, { signal }) : [];
    const sound = c.hasAudio ? await soundRanges(c.file, c.duration, { signal }) : [];
    for (const [start, end] of shotsFrom(cuts, c.duration)) {
      candidates.push({ clip: c.index, start: +start.toFixed(2), end: +end.toFixed(2), sound: +(overlap(start, end, sound) / (end - start)).toFixed(2) });
    }
  }
  candidates = thin(candidates, MAX_CANDIDATES).map((c, i) => ({ id: i + 1, ...c }));
  onStep?.('Picking key frames');
  for (const c of candidates) {
    const file = clips.find((x) => x.index === c.clip).file;
    const thumb = path.join(workDir, `thumb-${c.id}.jpg`);
    await runFfmpeg(['-hide_banner', '-loglevel', 'error', ...(c.photo ? [] : ['-ss', String(((c.start + c.end) / 2).toFixed(2))]), '-i', file, '-frames:v', '1', '-vf', 'scale=320:320:force_original_aspect_ratio=decrease', '-q:v', '6', '-y', thumb], { signal, timeoutMs: 60_000 });
    c.thumb = thumb;
  }
  return candidates;
}
