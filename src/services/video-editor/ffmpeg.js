// Thin, bounded wrappers around ffmpeg/ffprobe for the video editor.
// Arguments always go through the argument vector (never a shell), and every
// run can be cancelled: a cancelled job kills its encoder instead of leaving it
// holding the CPU on a shared server.
import { spawn } from 'node:child_process';
import { err } from '../../util.js';

const MAX_LOG = 64 * 1024;

/**
 * Run ffmpeg/ffprobe to completion. Resolves { stdout, stderr }; rejects with a
 * readable error (the tail of stderr) on a non-zero exit. onProgress receives
 * the output time in seconds when `-progress pipe:1` is among the arguments.
 */
export function runFfmpeg(args, { bin = 'ffmpeg', signal, onProgress, timeoutMs = 30 * 60_000, captureStdout = true } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '', done = false;
    const finish = (fn) => { if (done) return; done = true; clearTimeout(timer); signal?.removeEventListener('abort', onAbort); fn(); };
    const kill = () => { try { child.kill('SIGKILL'); } catch { /* already gone */ } };
    const onAbort = () => { kill(); finish(() => reject(err(409, 'video_cancelled', 'The video job was stopped.'))); };
    const timer = setTimeout(() => { kill(); finish(() => reject(err(504, 'video_timeout', `${bin} did not finish in time.`))); }, timeoutMs);
    if (signal?.aborted) return onAbort();
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (d) => {
      const s = d.toString();
      if (captureStdout && stdout.length < 8 * MAX_LOG) stdout += s;
      if (onProgress) for (const m of s.matchAll(/out_time_(?:us|ms)=(\d+)/g)) onProgress(Number(m[1]) / 1e6);
    });
    child.stderr.on('data', (d) => { stderr = (stderr + d.toString()).slice(-MAX_LOG); });
    child.on('error', (e) => finish(() => reject(err(503, 'ffmpeg_unavailable', `${bin} could not be started: ${e.message}`))));
    child.on('close', (code) => finish(() => {
      if (code === 0) resolve({ stdout, stderr });
      else {
        const tail = stderr.trim().split('\n').filter((l) => l && !/^\s*(frame|size|Press)/.test(l)).slice(-3).join(' | ').slice(0, 400);
        reject(err(500, 'ffmpeg_failed', `${bin} failed (exit ${code})${tail ? `: ${tail}` : '.'}`));
      }
    }));
  });
}

// Local media containers only; never playlist/manifest demuxers that fetch URLs.
export const FORMATS = 'mov,mp4,m4a,3gp,3g2,mj2,mp3,wav,aac,ogg,flac,matroska,webm,image2,png_pipe,jpeg_pipe';

/** Duration, size, rotation and whether a file has audio/video. */
export async function probe(file, { signal } = {}) {
  const { stdout } = await runFfmpeg(['-v', 'error', '-format_whitelist', FORMATS, '-show_entries', 'format=duration:stream=codec_type,width,height,r_frame_rate:stream_side_data=rotation:stream_tags=rotate', '-of', 'json', file], { bin: 'ffprobe', signal, timeoutMs: 60_000 });
  let j;
  try { j = JSON.parse(stdout); } catch { throw err(400, 'video_unreadable', 'The file could not be read as audio or video.'); }
  const video = (j.streams || []).find((s) => s.codec_type === 'video');
  const audio = (j.streams || []).some((s) => s.codec_type === 'audio');
  const rotation = Math.abs(Number(video?.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ?? video?.tags?.rotate ?? 0)) % 180;
  let width = Number(video?.width) || 0, height = Number(video?.height) || 0;
  // A phone clip stored landscape with a 90° rotation flag plays portrait; ffmpeg
  // auto-rotates on decode, so the frame the filters see is the rotated one.
  if (rotation === 90) [width, height] = [height, width];
  return { duration: Number(j.format?.duration) || 0, width, height, hasVideo: !!video, hasAudio: audio };
}
