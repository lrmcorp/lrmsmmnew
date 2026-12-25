// One ffmpeg pass from an edit decision list to a finished 1080x1920 reel.
//
// Per segment: trim, 30 fps, framing (vertical clips fill the frame; landscape
// and square clips sit on a blurred, darkened copy of themselves), a light
// grade. Segments are joined with short transitions (xfade + acrossfade). All
// text comes from one ASS file. Music is trimmed, faded, ducked under the
// clips' own sound (sidechain compression with a long release, so it does not
// pump between phrases, after fframes' ducking), then everything is normalised
// to -14 LUFS, the loudness Instagram plays at.
import fs from 'node:fs/promises';
import path from 'node:path';
import { runFfmpeg } from './ffmpeg.js';
import { W, H } from './captions.js';

export const TRANSITIONS = {
  cut: { type: 'fade', d: 0.06 },
  fade: { type: 'fade', d: 0.3 },
  slide: { type: 'smoothleft', d: 0.3 },
  zoom: { type: 'zoomin', d: 0.3 },
  flash: { type: 'fadewhite', d: 0.25 },
};

const r3 = (n) => Number(n).toFixed(3);
const quotePath = (p) => p.replace(/\\/g, '/').replace(/([:'\[\],;])/g, '\\$1');

/**
 * Build the ffmpeg argument vector and filtergraph.
 * segments: [{ file, start, end, width, height, hasAudio, voice (0..1), transition }]
 * music: { file, offset } | null
 */
export function buildRender({ segments, music = null, assFile, output, progress = true }) {
  const n = segments.length;
  const args = ['-hide_banner', '-y', '-nostats'];
  for (const s of segments) {
    if (s.image) args.push('-loop', '1', '-framerate', '30', '-t', r3(s.end - s.start), '-i', s.file);
    else args.push('-ss', r3(s.start), '-t', r3(s.end - s.start), '-i', s.file);
  }
  if (music) args.push('-stream_loop', '-1', '-ss', r3(music.offset || 0), '-format_whitelist', 'mp3,mov,mp4,m4a,wav,aac,ogg,flac', '-i', music.file);
  const f = [];
  const durations = segments.map((s) => s.end - s.start);
  segments.forEach((s, i) => {
    const d = r3(durations[i]);
    const grade = 'eq=contrast=1.05:saturation=1.10:gamma=0.98';
    const tail = `setsar=1,format=yuv420p,trim=duration=${d},setpts=PTS-STARTPTS`;
    const aspect = s.width && s.height ? s.width / s.height : 9 / 16;
    // Photos get a slow push in (even shots) or pull out (odd shots), applied
    // after framing at double resolution so the zoom does not judder.
    const frames = Math.max(1, Math.round(durations[i] * 30));
    const zoom = s.image ? `,scale=${W * 2}:${H * 2},zoompan=z='${i % 2 ? `1.08-0.08*on/${frames}` : `1+0.08*on/${frames}`}':x='iw/2-(iw/zoom/2)':y='ih/2-(ih/zoom/2)':d=1:s=${W}x${H}:fps=30` : '';
    if (aspect <= 0.8) {
      f.push(`[${i}:v]fps=30,scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},${grade}${zoom},${tail}[v${i}]`);
    } else {
      f.push(`[${i}:v]fps=30,split[b${i}][f${i}]`);
      f.push(`[b${i}]scale=270:480:force_original_aspect_ratio=increase,crop=270:480,gblur=sigma=14,eq=brightness=-0.10:saturation=1.15,scale=${W}:${H}[bg${i}]`);
      f.push(`[f${i}]scale=${W}:${H}:force_original_aspect_ratio=decrease,${grade}[fg${i}]`);
      f.push(`[bg${i}][fg${i}]overlay=(W-w)/2:(H-h)/2${zoom},${tail}[v${i}]`);
    }
    // Clips without much sound sit lower under music; a clip without audio gets silence.
    const vol = music ? (s.voice >= 0.5 ? 1 : 0.35) : 1;
    if (s.hasAudio) f.push(`[${i}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=duration=${d},asetpts=PTS-STARTPTS,volume=${vol},afade=t=in:d=0.04,afade=t=out:st=${r3(Math.max(0, durations[i] - 0.06))}:d=0.06[a${i}]`);
    else f.push(`anullsrc=r=48000:cl=stereo,aformat=sample_fmts=fltp,atrim=duration=${d}[a${i}]`);
  });
  // Join: xfade offsets accumulate the shortened timeline.
  let vPrev = 'v0', aPrev = 'a0', elapsed = durations[0];
  for (let i = 1; i < n; i++) {
    const t = TRANSITIONS[segments[i].transition] || TRANSITIONS.fade;
    const td = Math.min(t.d, durations[i - 1] / 2, durations[i] / 2);
    const offset = elapsed - td;
    f.push(`[${vPrev}][v${i}]xfade=transition=${t.type}:duration=${r3(td)}:offset=${r3(offset)}[vx${i}]`);
    f.push(`[${aPrev}][a${i}]acrossfade=d=${r3(td)}:c1=tri:c2=tri[ax${i}]`);
    vPrev = `vx${i}`; aPrev = `ax${i}`; elapsed = offset + durations[i];
  }
  const total = elapsed;
  f.push(`[${vPrev}]ass=filename='${quotePath(assFile)}'[vout]`);
  if (music) {
    const m = n;
    f.push(`[${m}:a]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,atrim=duration=${r3(total)},asetpts=PTS-STARTPTS,volume=0.32,afade=t=in:d=0.5,afade=t=out:st=${r3(Math.max(0, total - 1.6))}:d=1.6[mus]`);
    f.push(`[${aPrev}]asplit[voice][key]`);
    f.push(`[mus][key]sidechaincompress=threshold=0.025:ratio=8:attack=40:release=600:makeup=1[duck]`);
    f.push(`[voice][duck]amix=inputs=2:duration=first:normalize=0,loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[aout]`);
  } else {
    f.push(`[${aPrev}]loudnorm=I=-14:TP=-1.5:LRA=11,aresample=48000[aout]`);
  }
  args.push('-filter_complex_script', '%FILTER%', '-map', '[vout]', '-map', '[aout]',
    '-c:v', 'libx264', '-preset', 'medium', '-crf', '20', '-profile:v', 'high', '-pix_fmt', 'yuv420p', '-r', '30',
    '-c:a', 'aac', '-b:a', '192k', '-ar', '48000', '-t', r3(total), '-movflags', '+faststart');
  if (progress) args.push('-progress', 'pipe:1');
  args.push(output);
  return { args, filter: f.join(';\n'), total };
}

/** Render to `output`; onProgress gets a 0..1 fraction. */
export async function render({ segments, music, assFile, output, workDir, signal, onProgress }) {
  const { args, filter, total } = buildRender({ segments, music, assFile, output });
  const script = path.join(workDir, 'filter.txt');
  await fs.writeFile(script, filter);
  args[args.indexOf('%FILTER%')] = script;
  await runFfmpeg(args, { signal, captureStdout: false, timeoutMs: 40 * 60_000, onProgress: (t) => onProgress?.(Math.min(1, t / total)) });
  return { total };
}
