// Remotion "motion graphics" render engine: the edit becomes props for the
// React composition in remotion/src (bundled once at image build into
// REMOTION_BUNDLE), rendered by @remotion/renderer with the same Chrome
// headless shell HyperFrames uses. One render at a time, one Chrome tab.
//
// Licence: Remotion needs a paid Company License for companies with more than
// three people. It is only used when REMOTION_LICENSE_KEY is set (the key is
// passed to Remotion so renders are counted), or REMOTION_EVALUATION=1 for
// tests. Without either, the Video Editor uses HyperFrames.
//
// Safety: the browser only sees the job's own files, hard-linked into a
// folder under generated names and served on 127.0.0.1 by a server that
// answers nothing else. Text reaches React as props (escaped by React).
import fs from 'node:fs/promises';
import fss from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { captionGroupsHF, duckingPoints } from './hyperframes.js';

const FPS = 30;
const r3 = (n) => Math.round(Number(n) * 1000) / 1000;
const MIME = { mp4: 'video/mp4', mov: 'video/quicktime', m4v: 'video/mp4', webm: 'video/webm', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg' };

export const remotionLicensed = () => !!process.env.REMOTION_LICENSE_KEY || process.env.REMOTION_EVALUATION === '1';
const browserPath = () => process.env.REMOTION_BROWSER_PATH || process.env.HYPERFRAMES_BROWSER_PATH || '';
const bundleDir = () => process.env.REMOTION_BUNDLE || '';

/** Bundle, browser and renderer are present. Says nothing about the licence. */
export async function remotionInstalled() {
  const b = bundleDir(), bin = browserPath();
  if (!b || !fss.existsSync(path.join(b, 'index.html')) || !bin || !fss.existsSync(bin)) return false;
  try { await import('@remotion/renderer'); return true; } catch { return false; }
}

/** Serve only files in `dir` named a<N>.<ext>, on 127.0.0.1, with byte ranges. */
export async function serveAssets(dir) {
  const server = http.createServer(async (req, res) => {
    const name = decodeURIComponent((req.url || '').split('?')[0]).replace(/^\//, '');
    const ext = name.match(/^a\d+\.([a-z0-9]+)$/)?.[1];
    if ((req.method !== 'GET' && req.method !== 'HEAD') || !ext || !MIME[ext]) { res.writeHead(404).end(); return; }
    const file = path.join(dir, name);
    let st;
    try { st = await fs.stat(file); } catch { res.writeHead(404).end(); return; }
    const headers = { 'content-type': MIME[ext], 'accept-ranges': 'bytes', 'access-control-allow-origin': '*', 'cache-control': 'no-store' };
    const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    let start = 0, end = st.size - 1, code = 200;
    if (m && (m[1] || m[2])) {
      if (m[1]) { start = Number(m[1]); if (m[2]) end = Math.min(end, Number(m[2])); } else start = Math.max(0, st.size - Number(m[2]));
      if (start > end || start >= st.size) { res.writeHead(416, { 'content-range': `bytes */${st.size}` }).end(); return; }
      code = 206; headers['content-range'] = `bytes ${start}-${end}/${st.size}`;
    }
    headers['content-length'] = end - start + 1;
    res.writeHead(code, headers);
    if (req.method === 'HEAD') { res.end(); return; }
    fss.createReadStream(file, { start, end }).on('error', () => res.destroy()).pipe(res);
  });
  await new Promise((ok, bad) => server.once('error', bad).listen(0, '127.0.0.1', ok));
  const { port } = server.address();
  return { base: `http://127.0.0.1:${port}`, close: () => new Promise((ok) => { server.closeAllConnections?.(); server.close(() => ok()); }) };
}

/**
 * Link the edit's files into `dir` and build the composition props.
 * timeline: [{ file, image, width, height, hasAudio, start, end, outStart, transition }]
 */
export async function buildProps(dir, base, { timeline, total, hook = null, overlays = [], words = [], music = null, speech = [] }) {
  await fs.mkdir(dir, { recursive: true });
  const nameOf = new Map();
  // Stored uploads have no extension; the name only sets the served type, and
  // Chrome and the compositor's ffmpeg sniff the real format anyway.
  const FALLBACK = { video: 'mp4', image: 'jpg', audio: 'mp3' };
  const link = async (file, kind) => {
    if (nameOf.has(file)) return nameOf.get(file);
    const ext = (path.extname(file).toLowerCase().match(/^\.(mp4|mov|m4v|webm|jpg|jpeg|png|webp|mp3|m4a|aac|wav|ogg)$/)?.[1]) || FALLBACK[kind];
    const name = `a${nameOf.size}.${ext}`;
    const dest = path.join(dir, name);
    try { await fs.link(file, dest); } catch { await fs.copyFile(file, dest); }
    nameOf.set(file, `${base}/${name}`);
    return `${base}/${name}`;
  };
  const clips = [];
  let prev = null, punch = false;
  for (const [i, s] of timeline.entries()) {
    punch = !s.image && prev === s.file && !punch;
    prev = s.file;
    clips.push({
      src: await link(s.file, s.image ? 'image' : 'video'), kind: s.image ? 'image' : 'video', from: r3(s.outStart), dur: r3(s.end - s.start), mediaStart: r3(s.start),
      landscape: !s.image && s.width > s.height * 1.05, punch, hasAudio: !!s.hasAudio, transition: i && s.transition === 'fade' ? 'fade' : 'cut', pan: i % 2 ? -1 : 1,
    });
  }
  const captions = captionGroupsHF(words).map((g) => ({ start: r3(g.start), end: r3(g.end), words: g.words.map((w) => ({ text: w.text, start: r3(w.start), emphasis: !!w.emphasis })) }));
  let m = null;
  if (music) {
    const duck = speech.length ? duckingPoints(speech, total) : { volume: 0.9, points: [{ t: 0, v: 1 }] };
    m = { src: await link(music.file, 'audio'), offset: r3(music.offset || 0), volume: duck.volume, points: duck.points };
  }
  return {
    total: r3(total), clips, captions, music: m,
    hook: hook?.text ? { text: String(hook.text).slice(0, 120) } : null,
    overlays: overlays.filter((o) => o.end - o.start > 0.3).map((o) => ({ text: String(o.text).slice(0, 140), start: r3(o.start), end: r3(o.end) })),
  };
}

/** Render the props to an H.264 MP4. Throws on any failure (caller falls back). */
export async function renderRemotion(props, output, { signal, onProgress } = {}) {
  const { selectComposition, renderMedia, makeCancelSignal } = await import('@remotion/renderer');
  const serveUrl = bundleDir();
  const browserExecutable = browserPath();
  const common = { serveUrl, inputProps: props, browserExecutable, chromeMode: 'headless-shell', logLevel: 'error', timeoutInMilliseconds: 90_000, chromiumOptions: { gl: 'swiftshader' } }; // CPU rendering; 'swangle' is about 3x slower with this Chrome
  const composition = await selectComposition({ ...common, id: 'Edit' });
  const { cancelSignal, cancel } = makeCancelSignal();
  const stop = () => cancel();
  signal?.addEventListener('abort', stop, { once: true });
  try {
    await renderMedia({
      ...common, composition, codec: 'h264', crf: 18, pixelFormat: 'yuv420p', audioCodec: 'aac', enforceAudioTrack: true,
      outputLocation: output, overwrite: true, concurrency: 1, cancelSignal,
      offthreadVideoCacheSizeInBytes: 256 * 1024 * 1024, offthreadVideoThreads: 1,
      licenseKey: process.env.REMOTION_LICENSE_KEY || null, isProduction: !!process.env.REMOTION_LICENSE_KEY,
      onProgress: ({ progress }) => onProgress?.(Math.max(0, Math.min(1, progress))),
    });
  } finally { signal?.removeEventListener('abort', stop); }
  if (!fss.existsSync(output)) throw new Error('Remotion did not produce a file.');
}

export { FPS as REMOTION_FPS };
