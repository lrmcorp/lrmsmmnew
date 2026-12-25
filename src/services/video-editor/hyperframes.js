// HyperFrames render engine: the edit becomes an HTML + GSAP composition that
// headless Chrome plays frame by frame and FFmpeg encodes. It gives the edit
// what one ffmpeg filter graph does poorly: punch-ins to hide jump cuts, slow
// moves on photos, 3–5 word captions with one emphasised word, a hook card,
// and music ducked under speech. When Chrome or the library is missing, the
// caller falls back to the single-pass ffmpeg render (render.js).
//
// Safety: the browser only sees files hard-linked (or copied) into the job's
// own assets/ folder under generated names; every text is HTML-escaped and
// every id is generated here, never taken from the model or the user.
import fs from 'node:fs/promises';
import fss from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { W, H } from './captions.js';

const FPS = 30;
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const r3 = (n) => Math.round(Number(n) * 1000) / 1000;

/** Chrome headless shell and the render library are both present. */
export async function hyperframesAvailable() {
  const bin = process.env.HYPERFRAMES_BROWSER_PATH;
  if (!bin || !fss.existsSync(bin)) return false;
  try { await import('@hyperframes/producer'); return true; } catch { return false; }
}

// ---------- captions: 3–5 words, one meaningful word emphasised ----------
const STOP = new Set('the a an and or but to of in on at for with is are was were be it this that you your we our i my me so just very really yang dan di ke dari ini itu aku kamu kita kami ya juga untuk dengan ada'.split(' '));
export function captionGroupsHF(words, { min = 3, max = 5, pause = 0.15 } = {}) {
  const groups = [];
  let cur = [];
  const flush = () => { if (cur.length) groups.push(cur); cur = []; };
  for (const w of words) {
    const prev = cur[cur.length - 1];
    if (prev && (cur.length >= max || (w.start - prev.end >= pause && cur.length >= min) || /[.!?]$/.test(prev.word))) flush();
    cur.push(w);
  }
  flush();
  // Merge one-word orphans into their neighbour.
  for (let i = groups.length - 1; i > 0; i--) if (groups[i].length === 1 && groups[i - 1].length < max + 1) { groups[i - 1].push(...groups[i]); groups.splice(i, 1); }
  return groups.map((g) => {
    const scored = g.map((w, i) => ({ i, s: STOP.has(w.word.toLowerCase().replace(/[^\p{L}\p{N}]/gu, '')) ? 0 : w.word.length + (/\d/.test(w.word) ? 4 : 0) }));
    const best = scored.sort((a, b) => b.s - a.s)[0];
    return { start: g[0].start, end: Math.max(g[g.length - 1].end, g[0].start + 0.6), words: g.map((w, i) => ({ text: w.word, start: w.start, emphasis: best.s >= 4 && i === best.i })) };
  });
}

// ---------- music ducking under speech ----------
/** Volume automation points: music sits about 16 dB under speech, rises between. */
export function duckingPoints(speech, total, { bed = 0.55, under = 0.09 } = {}) {
  const spans = [...speech].sort((a, b) => a.start - b.start).reduce((acc, s) => {
    const last = acc[acc.length - 1];
    if (last && s.start - last.end < 0.6) last.end = Math.max(last.end, s.end); else acc.push({ ...s });
    return acc;
  }, []);
  const pts = [{ t: 0, v: 1 }];
  for (const s of spans) {
    const a = Math.max(0, s.start - 0.25), b = Math.min(total, s.end + 0.35);
    pts.push({ t: r3(a), v: 1 }, { t: r3(Math.min(b, a + 0.2)), v: r3(under / bed) }, { t: r3(Math.max(a + 0.2, b - 0.01)), v: r3(under / bed) }, { t: r3(b + 0.3 <= total ? b + 0.3 : total), v: 1 });
  }
  return { volume: bed, points: pts.filter((p, i, a) => i === 0 || p.t >= a[i - 1].t) };
}

/**
 * Write index.html, compositions/captions.html and assets/ for one edit.
 * timeline: [{ file, image, width, height, hasAudio, start, end, outStart, transition }]
 */
export async function buildComposition(dir, { timeline, total, hook = null, overlays = [], words = [], music = null, speech = [] }) {
  await fs.mkdir(path.join(dir, 'assets'), { recursive: true });
  await fs.mkdir(path.join(dir, 'compositions'), { recursive: true });
  const assetOf = new Map();
  const link = async (file) => {
    if (assetOf.has(file)) return assetOf.get(file);
    const ext = (path.extname(file).toLowerCase().match(/^\.(mp4|mov|m4v|webm|jpg|jpeg|png|webp|mp3|m4a|aac|wav|ogg)$/)?.[1]) || 'bin';
    const name = `a${assetOf.size}.${ext}`;
    const dest = path.join(dir, 'assets', name);
    try { await fs.link(file, dest); } catch { await fs.copyFile(file, dest); }
    assetOf.set(file, `assets/${name}`);
    return `assets/${name}`;
  };
  const els = [];
  const tweens = [];
  let prevClip = null, punch = false;
  for (const [i, s] of timeline.entries()) {
    const src = await link(s.file);
    const dur = r3(s.end - s.start);
    const at = r3(s.outStart);
    const id = `s${i}`;
    // A cut back into the same clip is a jump cut: alternate a 112% punch-in to hide it.
    punch = !s.image && prevClip === s.file && !punch ? true : false;
    prevClip = s.file;
    const landscape = !s.image && s.width > s.height * 1.05;
    const z = 10 + i;
    const media = s.image
      ? `<img id="${id}" class="clip" src="${src}" data-start="${at}" data-duration="${dur}" data-track-index="0" alt="" style="position:absolute;inset:0;width:${W}px;height:${H}px;object-fit:cover;z-index:${z}" />`
      : `<video id="${id}" class="clip" src="${src}" data-start="${at}" data-duration="${dur}" data-media-start="${r3(s.start)}" data-track-index="0" ${s.hasAudio ? 'data-has-audio="true"' : 'muted'} playsinline style="position:absolute;inset:0;width:${W}px;height:${H}px;object-fit:${landscape ? 'contain' : 'cover'};z-index:${z}"></video>`;
    // Landscape footage sits on a blurred, darkened copy of itself instead of black bars.
    const backdrop = landscape
      ? `<video id="${id}b" class="clip" src="${src}" data-start="${at}" data-duration="${dur}" data-media-start="${r3(s.start)}" data-track-index="4" muted playsinline style="position:absolute;inset:-80px;width:${W + 160}px;height:${H + 160}px;object-fit:cover;filter:blur(40px) brightness(.55);z-index:${z - 1}"></video>`
      : '';
    els.push(`<div id="${id}w" class="cam" style="z-index:${z}">${backdrop}${media}</div>`);
    if (s.image) tweens.push(`tl.fromTo("#${id}w",{scale:1},{scale:1.1,duration:${dur},ease:"none"},${at});`);
    else if (punch) tweens.push(`tl.set("#${id}w",{scale:1.12},${at});`);
    if (i && s.transition === 'fade') tweens.push(`tl.fromTo("#${id}w",{opacity:0},{opacity:1,duration:0.3,ease:"none"},${at});`);
  }
  if (hook?.text) {
    els.push(`<div id="hook" class="clip" data-start="0.05" data-duration="${r3(Math.min(2.6, total - 0.05))}" data-track-index="1" style="position:absolute;left:0;top:330px;width:${W}px;text-align:center;z-index:200"><span id="hook-text">${esc(hook.text)}</span></div>`);
    tweens.push(`tl.fromTo("#hook-text",{opacity:0,y:40},{opacity:1,y:0,duration:0.3,ease:"power4.out"},0.05);`, `tl.to("#hook-text",{opacity:0,y:-20,duration:0.2,ease:"power2.in"},${r3(Math.min(2.4, total - 0.25))});`);
  }
  for (const [i, o] of overlays.entries()) {
    const d = r3(o.end - o.start); if (d <= 0.3) continue;
    els.push(`<div id="ov${i}" class="clip ov" data-start="${r3(o.start)}" data-duration="${d}" data-track-index="5" style="z-index:190"><span>${esc(o.text)}</span></div>`);
  }
  const groups = captionGroupsHF(words);
  if (groups.length) els.push(`<div id="captions" data-composition-id="captions" data-composition-src="compositions/captions.html" data-start="0" data-duration="${r3(total)}" data-track-index="2" data-track-kind="captions" data-width="${W}" data-height="${H}" style="z-index:300"></div>`);
  if (music) {
    const src = await link(music.file);
    const duck = speech.length ? duckingPoints(speech, total) : { volume: 0.9, points: [{ t: 0, v: 1 }] };
    const automation = JSON.stringify({ version: 1, lanes: [{ target: 'volume', points: duck.points }] });
    els.push(`<audio id="music" class="clip" src="${src}" data-start="0" data-duration="${r3(total)}" data-media-start="${r3(music.offset || 0)}" data-track-index="3" data-volume="${duck.volume}" data-fade-in="0.3" data-fade-out="1" data-automation="${esc(automation)}"></audio>`);
  }
  const index = `<!doctype html>
<html lang="en" data-resolution="portrait">
<head>
<meta charset="UTF-8" />
<meta name="viewport" content="width=${W}, height=${H}" />
<script src="https://cdn.jsdelivr.net/npm/gsap@3.15.0/dist/gsap.min.js"></script>
<style>
* { margin: 0; padding: 0; box-sizing: border-box; }
html, body { width: ${W}px; height: ${H}px; overflow: hidden; background: #000; }
#root { position: relative; width: 100%; height: 100%; overflow: hidden; font-family: "Inter", sans-serif; }
.cam { position: absolute; inset: 0; transform-origin: 50% 42%; overflow: hidden; }
#hook-text { display: inline-block; max-width: 800px; padding: 18px 30px; border-radius: 24px; background: rgba(0,0,0,.66); color: #fff; font-size: 84px; font-weight: 900; line-height: 1.04; letter-spacing: -0.02em; }
.ov { position: absolute; left: 0; top: 520px; width: ${W}px; text-align: center; }
.ov span { display: inline-block; max-width: 820px; padding: 12px 24px; border-radius: 18px; background: rgba(0,0,0,.62); color: #fff; font-size: 58px; font-weight: 800; line-height: 1.08; }
</style>
</head>
<body>
<div id="root" data-composition-id="main" data-start="0" data-duration="${r3(total)}" data-fps="${FPS}" data-width="${W}" data-height="${H}">
${els.join('\n')}
</div>
<script>
const tl = gsap.timeline({ paused: true });
${tweens.join('\n')}
window.__timelines["main"] = tl;
</script>
</body>
</html>
`;
  await fs.writeFile(path.join(dir, 'index.html'), index);
  if (groups.length) {
    const data = groups.map((g, gi) => ({ id: `cg${gi}`, start: r3(g.start), end: r3(g.end), words: g.words.map((w, wi) => ({ id: `cg${gi}w${wi}`, start: r3(w.start), emphasis: w.emphasis })) }));
    const markup = groups.map((g, gi) => `<div id="cg${gi}" class="cap-group">${g.words.map((w, wi) => `<span id="cg${gi}w${wi}" class="cap-word${w.emphasis ? ' cap-em' : ''}">${esc(w.text)}</span>`).join(' ')}</div>`).join('\n');
    await fs.writeFile(path.join(dir, 'compositions', 'captions.html'), `<template>
<style>
#root { position: absolute; inset: 0; }
.cap-group { position: absolute; left: 110px; width: 680px; top: 1030px; height: 210px; display: flex; align-items: flex-end; justify-content: center; flex-wrap: wrap; gap: 8px 16px; opacity: 0; visibility: hidden; font-family: "Inter", sans-serif; font-weight: 900; font-size: 64px; line-height: 1.06; color: #fff; }
.cap-word { display: inline-block; padding: 2px 12px; border-radius: 12px; background: rgba(0,0,0,.64); }
.cap-em { color: #ffd84d; }
</style>
<div id="root" data-composition-id="captions" data-width="${W}" data-height="${H}">
${markup}
</div>
<script>
const groups = ${JSON.stringify(data)};
const tl = gsap.timeline({ paused: true });
for (const g of groups) {
  const el = "#" + g.id;
  tl.set(el, { visibility: "visible" }, Math.max(0, g.start - 0.06));
  tl.fromTo(el, { opacity: 0 }, { opacity: 1, duration: 0.08, ease: "none" }, Math.max(0, g.start - 0.06));
  tl.to(el, { opacity: 0, duration: 0.08, ease: "none" }, g.end - 0.08);
  tl.set(el, { opacity: 0, visibility: "hidden" }, g.end);
}
window.__timelines["captions"] = tl;
</script>
</template>
`);
  }
  return { assets: [...assetOf.values()], captionGroups: groups.length };
}

/** Render a composition directory to an MP4 with the HyperFrames producer. */
export async function renderHyperframes(dir, output, { signal, onProgress, quality = 'high' } = {}) {
  const { createRenderJob, executeRenderJob } = await import('@hyperframes/producer');
  const warnings = [];
  const logger = { error: (m) => warnings.push(String(m)), warn: (m) => warnings.push(String(m)), info: () => {}, debug: () => {}, isLevelEnabled: () => false };
  // strict: a clip that fails to load stops the render instead of leaving black frames.
  const job = createRenderJob({ fps: FPS, quality, strictness: 'strict', entryFile: 'index.html', logger, hdrMode: 'force-sdr', workers: Number(process.env.HYPERFRAMES_WORKERS) || 1, expectedOutputDimensions: { width: W, height: H } });
  try {
    await executeRenderJob(job, dir, output, (j) => onProgress?.(Math.max(0, Math.min(1, (j.progress || 0) / 100))), signal);
  } finally {
    await cleanCaches();
  }
  return { warnings: (job.warnings || []).map((w) => w.code || String(w)) };
}

/** Frame caches and temp folders HyperFrames leaves behind: removed after every render (disk on the shared server). */
export async function cleanCaches() {
  for (const d of [process.env.HYPERFRAMES_EXTRACT_CACHE_DIR, process.env.PRODUCER_RENDERS_DIR].filter(Boolean)) await fs.rm(d, { recursive: true, force: true }).catch(() => {});
  const tmp = os.tmpdir();
  for (const name of await fs.readdir(tmp).catch(() => [])) {
    if (/^(hf-ffmpeg-cwd-|hyperframes-extract-cache-)/.test(name)) await fs.rm(path.join(tmp, name), { recursive: true, force: true }).catch(() => {});
  }
}
