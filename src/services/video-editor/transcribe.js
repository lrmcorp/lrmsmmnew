// Word-timed transcription for burned-in captions: each clip's audio, mono
// 16 kHz, sent to OpenAI's transcription endpoint with word timestamps. Uses
// the Owner's own OpenAI key; nothing else leaves the server.
import fs from 'node:fs/promises';
import path from 'node:path';
import { runFfmpeg } from './ffmpeg.js';
import { err } from '../../util.js';
import { providerDetail } from '../../llm/providers.js';

export const TRANSCRIBE_MODEL = 'whisper-1';
const MAX_BYTES = 24 * 1024 * 1024;

async function transcribeFile(file, key, { language, signal } = {}) {
  const buf = await fs.readFile(file);
  if (buf.length > MAX_BYTES) throw err(400, 'transcription_too_long', 'A clip has too much audio to transcribe in one request (over about 90 minutes).');
  const form = new FormData();
  form.append('file', new Blob([buf], { type: 'audio/mpeg' }), 'audio.mp3');
  form.append('model', TRANSCRIBE_MODEL);
  form.append('response_format', 'verbose_json');
  form.append('timestamp_granularities[]', 'word');
  if (language) form.append('language', language);
  let res;
  try {
    res = await fetch('https://api.openai.com/v1/audio/transcriptions', { method: 'POST', headers: { Authorization: `Bearer ${key}` }, body: form, signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(300_000)]) : AbortSignal.timeout(300_000) });
  } catch (e) {
    if (signal?.aborted) throw err(409, 'video_cancelled', 'The video job was stopped.');
    throw err(502, 'provider_unavailable', 'OpenAI transcription did not respond.');
  }
  const text = await res.text();
  if (!res.ok) {
    const detail = providerDetail(text);
    throw err(502, 'transcription_failed', `OpenAI transcription failed (HTTP ${res.status})${detail ? `: ${detail}` : '.'}`);
  }
  let j; try { j = JSON.parse(text); } catch { throw err(502, 'transcription_failed', 'OpenAI transcription returned an unreadable answer.'); }
  return (j.words || []).filter((w) => typeof w.word === 'string' && Number.isFinite(w.start) && Number.isFinite(w.end))
    .map((w) => ({ word: w.word.trim(), start: +w.start, end: +Math.max(w.end, w.start + 0.05) })).filter((w) => w.word);
}

/** clips: [{ index, file, hasAudio }] -> words with clip index, in clip time. */
export async function transcribeClips(clips, key, workDir, { language, signal, onStep } = {}) {
  const words = [];
  for (const c of clips) {
    if (!c.hasAudio) continue;
    onStep?.(`Transcribing clip ${c.index + 1}`);
    const audio = path.join(workDir, `audio-${c.index}.mp3`);
    await runFfmpeg(['-hide_banner', '-loglevel', 'error', '-i', c.file, '-vn', '-ac', '1', '-ar', '16000', '-b:a', '32k', '-y', audio], { signal, timeoutMs: 300_000 });
    for (const w of await transcribeFile(audio, key, { language, signal })) words.push({ clip: c.index, ...w });
    await fs.rm(audio, { force: true });
  }
  return words;
}
