// Beat grid for a music track, so cuts can land on the beat (hyperframes'
// "beats" idea, done with plain ffmpeg + a few lines of signal processing).
// Onset strength = rise in log energy per hop; tempo = strongest
// autocorrelation lag between 60 and 180 BPM; phase = offset whose beats sit
// on the most onset energy.
import fs from 'node:fs/promises';
import path from 'node:path';
import { runFfmpeg } from './ffmpeg.js';

const RATE = 11025, HOP = 256;

export function onsetEnvelope(samples) {
  const frames = Math.floor(samples.length / HOP);
  const energy = new Float64Array(frames);
  for (let f = 0; f < frames; f++) {
    let s = 0;
    for (let i = f * HOP; i < (f + 1) * HOP; i++) s += samples[i] * samples[i];
    energy[f] = Math.log1p(s / HOP);
  }
  const onset = new Float64Array(frames);
  for (let f = 1; f < frames; f++) onset[f] = Math.max(0, energy[f] - energy[f - 1]);
  return onset;
}

/** Beat times (seconds) from an onset envelope; [] when no steady pulse. */
export function beatsFromOnsets(onset, { rate = RATE, hop = HOP } = {}) {
  const fps = rate / hop;
  const minLag = Math.round(fps * 60 / 180), maxLag = Math.round(fps * 60 / 60);
  if (onset.length < maxLag * 4) return [];
  // A beat period rarely falls on a whole number of hops; smoothing the
  // envelope keeps a 21.5-hop beat from losing to its 43-hop double.
  const sm = new Float64Array(onset.length);
  for (let i = 0; i < onset.length; i++) sm[i] = (2 * onset[i] + (onset[i - 1] || 0) + (onset[i + 1] || 0) + 0.5 * ((onset[i - 2] || 0) + (onset[i + 2] || 0))) / 5;
  const mean = sm.reduce((a, b) => a + b, 0) / sm.length;
  const score = (lag) => {
    let s = 0;
    for (let i = 0; i + lag < sm.length; i++) s += (sm[i] - mean) * (sm[i + lag] - mean);
    s /= sm.length - lag;
    // Mild preference for tempos near 120 BPM, as listeners hear them.
    return s * Math.exp(-0.5 * Math.pow(Math.log2((60 * fps / lag) / 120), 2));
  };
  let best = 0, bestLag = 0;
  for (let lag = minLag; lag <= maxLag; lag++) { const s = score(lag); if (s > best) { best = s; bestLag = lag; } }
  if (!bestLag || best <= 0) return [];
  // Parabolic refinement: the true period is usually between two hops, and a
  // rounded period drifts by a whole beat within a minute.
  const a = score(bestLag - 1), c = score(bestLag + 1), denom = a - 2 * best + c;
  const period = bestLag + (denom < 0 ? Math.max(-0.5, Math.min(0.5, 0.5 * (a - c) / denom)) : 0);
  let bestPhase = 0, bestPhaseScore = -1;
  for (let p = 0; p < period; p += 0.25) {
    let s = 0;
    for (let x = p; x < onset.length; x += period) s += onset[Math.round(x)] || 0;
    if (s > bestPhaseScore) { bestPhaseScore = s; bestPhase = p; }
  }
  // Follow the music: each predicted beat locks onto the strongest onset within
  // a few hops, and the next prediction starts from there, so tempo error
  // cannot accumulate over a minute.
  const peak = onset.reduce((m, v) => Math.max(m, v), 0);
  const beats = [];
  for (let x = bestPhase; x < onset.length; x += period) {
    // The first beat may search half a period either way; later ones a few hops.
    const reach = beats.length ? 3 : Math.floor(period / 2);
    let at = Math.round(x), v = -1;
    for (let i = Math.max(0, at - reach); i <= Math.min(onset.length - 1, at + reach); i++) if (onset[i] > v) { v = onset[i]; at = i; }
    if (v >= 0.3 * peak) x = at;
    beats.push(+(x / fps).toFixed(3));
  }
  return beats;
}

/** Decode a music file and return its beat times within the first `seconds`. */
export async function detectBeats(file, workDir, { seconds = 120, signal } = {}) {
  const raw = path.join(workDir, 'music.pcm');
  await runFfmpeg(['-hide_banner', '-loglevel', 'error', '-t', String(seconds), '-format_whitelist', 'mp3,mov,mp4,m4a,wav,aac,ogg,flac', '-i', file, '-ac', '1', '-ar', String(RATE), '-f', 's16le', '-y', raw], { signal, timeoutMs: 120_000 });
  const buf = await fs.readFile(raw);
  await fs.rm(raw, { force: true });
  const samples = new Float32Array(buf.length / 2);
  for (let i = 0; i < samples.length; i++) samples[i] = buf.readInt16LE(i * 2) / 32768;
  return beatsFromOnsets(onsetEnvelope(samples));
}

/** Move each cut to the nearest beat within `tolerance` seconds. */
export function snapToBeats(cuts, beats, tolerance = 0.3) {
  if (!beats.length) return cuts;
  return cuts.map((t) => {
    let best = t, d = tolerance;
    for (const b of beats) { const x = Math.abs(b - t); if (x < d) { d = x; best = b; } }
    return best;
  });
}
