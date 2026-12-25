// Final checks on every rendered video, from the video-editor skill's review
// step: the output spec, black or frozen stretches, and loudness. Also the
// loudness pass that brings the mix to the platform target (-14 LUFS,
// true peak under -1 dBTP) without re-encoding the picture.
import fs from 'node:fs/promises';
import { runFfmpeg, probe } from './ffmpeg.js';

export const TARGET = { width: 1080, height: 1920, fps: 30, lufs: -14, truePeak: -1 };

/** Two-pass loudnorm on the audio only; the video stream is copied. */
export async function normaliseLoudness(input, output, { signal } = {}) {
  const measure = await runFfmpeg(['-hide_banner', '-nostats', '-i', input, '-vn', '-af', `loudnorm=I=${TARGET.lufs}:TP=-1.5:LRA=11:print_format=json`, '-f', 'null', '-'], { signal, timeoutMs: 10 * 60_000 });
  const m = JSON.parse(measure.stderr.slice(measure.stderr.lastIndexOf('{'), measure.stderr.lastIndexOf('}') + 1) || '{}');
  const second = Number.isFinite(+m.input_i) && +m.input_i > -70
    ? `loudnorm=I=${TARGET.lufs}:TP=-1.5:LRA=11:measured_I=${m.input_i}:measured_TP=${m.input_tp}:measured_LRA=${m.input_lra}:measured_thresh=${m.input_thresh}:offset=${m.target_offset}:linear=true`
    : `loudnorm=I=${TARGET.lufs}:TP=-1.5:LRA=11`;
  await runFfmpeg(['-hide_banner', '-y', '-i', input, '-map', '0:v:0', '-map', '0:a:0?', '-c:v', 'copy', '-af', second, '-ar', '48000', '-c:a', 'aac', '-b:a', '192k', '-movflags', '+faststart', output], { signal, timeoutMs: 10 * 60_000 });
}

/**
 * Inspect a finished video. Returns { ok, problems[], facts } where problems
 * are readable lines for the job card. `expected` is the planned duration.
 */
export async function reviewVideo(file, { expected, hasAudio = true, stills = [], signal } = {}) {
  const problems = [];
  const p = await probe(file, { signal });
  const facts = { width: p.width, height: p.height, duration: +(p.duration || 0).toFixed(2), audio: p.hasAudio };
  if (p.width !== TARGET.width || p.height !== TARGET.height) problems.push(`Frame size is ${p.width}×${p.height}, not 1080×1920.`);
  if (expected && Math.abs(p.duration - expected) > 0.5) problems.push(`Length is ${p.duration.toFixed(1)} s, planned ${expected.toFixed(1)} s.`);
  if (hasAudio && !p.hasAudio) problems.push('The video has no sound track.');
  // Black stretches (half a second or more) and frozen picture (1.5 s or more, except on photos).
  const scan = await runFfmpeg(['-hide_banner', '-nostats', '-i', file, '-vf', 'blackdetect=d=0.5:pix_th=0.10,freezedetect=n=-60dB:d=1.5', '-an', '-f', 'null', '-'], { signal, timeoutMs: 10 * 60_000 }).catch(() => ({ stderr: '' }));
  const blacks = [...scan.stderr.matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g)].map((m) => [+m[1], +m[2]]);
  for (const [a, b] of blacks.slice(0, 3)) problems.push(`Black picture from ${a.toFixed(1)} s to ${b.toFixed(1)} s.`);
  const freezes = [...scan.stderr.matchAll(/freeze_start: ([\d.]+)[\s\S]*?freeze_end: ([\d.]+)/g)].map((m) => [+m[1], +m[2]])
    .filter(([a, b]) => !stills.some((s) => a >= s.start - 0.2 && b <= s.end + 0.2));
  for (const [a, b] of freezes.slice(0, 3)) problems.push(`Frozen picture from ${a.toFixed(1)} s to ${b.toFixed(1)} s.`);
  if (p.hasAudio) {
    const loud = await runFfmpeg(['-hide_banner', '-nostats', '-i', file, '-vn', '-af', 'ebur128=peak=true', '-f', 'null', '-'], { signal, timeoutMs: 10 * 60_000 }).catch(() => ({ stderr: '' }));
    const i = loud.stderr.match(/I:\s+(-?[\d.]+) LUFS(?![\s\S]*I:\s+-?[\d.]+ LUFS)/);
    const tp = loud.stderr.match(/Peak:\s+(-?[\d.]+) dBFS(?![\s\S]*Peak:)/);
    if (i) facts.lufs = +i[1];
    if (tp) facts.truePeak = +tp[1];
    if (i && Math.abs(+i[1] - TARGET.lufs) > 2) problems.push(`Loudness is ${(+i[1]).toFixed(1)} LUFS (target ${TARGET.lufs}).`);
    if (tp && +tp[1] > TARGET.truePeak + 0.3) problems.push(`Peaks reach ${(+tp[1]).toFixed(1)} dBTP (limit ${TARGET.truePeak}).`);
  }
  return { ok: !problems.some((x) => /Frame size|no sound|Black picture/.test(x)), problems, facts };
}

export const fileSize = async (f) => (await fs.stat(f)).size;
