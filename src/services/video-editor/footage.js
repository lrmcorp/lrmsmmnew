// Footage check before editing (the video-editor skill's intake step): find
// what would make the edit stutter or look wrong, and conform only those clips
// into a working copy. Originals are never changed.
//
// Conforming is technical only: variable frame rate phone video to a steady
// 30 fps, HDR (PQ/HLG) to SDR Rec.709, HEVC/ProRes/DNxHD to H.264. Nothing is
// cut, retimed or graded here; that is the edit's job.
import path from 'node:path';
import { runFfmpeg } from './ffmpeg.js';

const HDR = new Set(['smpte2084', 'arib-std-b67']);
const HEAVY = new Set(['hevc', 'prores', 'dnxhd', 'vp9', 'av1']);

const rate = (s) => {
  const [a, b] = String(s || '').split('/').map(Number);
  return a > 0 && b > 0 ? a / b : 0;
};

/** Pure: what is wrong with one clip, from ffprobe's JSON. */
export function describeFootage(j) {
  const v = (j?.streams || []).find((s) => s.codec_type === 'video');
  const a = (j?.streams || []).find((s) => s.codec_type === 'audio');
  if (!v) return null;
  const rFps = rate(v.r_frame_rate), avgFps = rate(v.avg_frame_rate);
  const info = {
    codec: v.codec_name || null,
    fps: +(avgFps || rFps).toFixed(3),
    vfr: !!(rFps && avgFps && Math.abs(rFps - avgFps) / rFps > 0.01),
    hdr: HDR.has(v.color_transfer),
    audio: !!a,
  };
  const problems = [];
  if (info.vfr) problems.push('variable frame rate');
  if (info.hdr) problems.push('HDR colour');
  if (HEAVY.has(info.codec)) problems.push(`${String(info.codec).toUpperCase()} codec`);
  return { ...info, problems, conform: problems.length > 0 };
}

export async function inspectFootage(file, { signal } = {}) {
  const { stdout } = await runFfmpeg(['-v', 'error', '-show_entries', 'stream=codec_type,codec_name,r_frame_rate,avg_frame_rate,color_transfer', '-of', 'json', file], { bin: 'ffprobe', signal, timeoutMs: 60_000 });
  try { return describeFootage(JSON.parse(stdout)); } catch { return null; }
}

/** ffmpeg arguments for the working copy (CFR 30 fps, SDR Rec.709, H.264). */
export function conformArgs(input, output, info) {
  const vf = ['fps=30'];
  // PQ/HLG to SDR: linearise, tone-map, back to BT.709. Needs zscale (libzimg),
  // which the production ffmpeg has.
  if (info.hdr) vf.push('zscale=t=linear:npl=100,format=gbrpf32le,zscale=p=bt709,tonemap=tonemap=hable:desat=0,zscale=t=bt709:m=bt709:r=tv');
  vf.push('format=yuv420p');
  return ['-hide_banner', '-loglevel', 'error', '-y', '-i', input, '-map', '0:v:0', '-map', '0:a:0?',
    '-vf', vf.join(','), '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '16', '-g', '30',
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709',
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', output];
}

/**
 * Check every video clip; conform those that need it into workDir. Returns the
 * clips with `file` pointing at the working copy where one was made, plus
 * human-readable notes.
 */
export async function conformClips(clips, workDir, { signal, onStep } = {}) {
  const notes = [];
  const out = [];
  for (const c of clips) {
    if (c.image) { out.push(c); continue; }
    const info = await inspectFootage(c.file, { signal }).catch(() => null);
    if (!info?.conform) { out.push(c); continue; }
    onStep?.(`Preparing clip ${c.index + 1} (${info.problems.join(', ')})`);
    const proxy = path.join(workDir, `conform-${c.index}.mp4`);
    try {
      await runFfmpeg(conformArgs(c.file, proxy, info), { signal, timeoutMs: 20 * 60_000 });
      out.push({ ...c, file: proxy });
      notes.push(`Clip ${c.index + 1}: ${info.problems.join(', ')}, converted to a steady 30 fps H.264 working copy before editing.`);
    } catch (e) {
      if (signal?.aborted) throw e;
      // HDR tone mapping needs zscale; without it the clip is still usable.
      out.push(c);
      notes.push(`Clip ${c.index + 1}: ${info.problems.join(', ')}; it could not be converted, so it was edited as is.`);
    }
  }
  return { clips: out, notes };
}
