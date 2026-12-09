// Every piece of on-screen text is one ASS file rendered by libass in the same
// ffmpeg pass: the opening hook, per-segment overlay lines, and word-by-word
// captions. The caption model follows fframes' "highlight" mode: in the line
// being read, spoken words are white, the active word pops in the accent
// colour, upcoming words are dimmed.
export const W = 1080, H = 1920;
const ACCENT = '&H0000D4FF&';   // ASS is &HAABBGGRR: #FFD400
const WHITE = '&H00FFFFFF&';

const pad = (n, w = 2) => String(n).padStart(w, '0');
export function assTime(t) {
  const cs = Math.max(0, Math.round(t * 100));
  return `${Math.floor(cs / 360000)}:${pad(Math.floor(cs / 6000) % 60)}:${pad(Math.floor(cs / 100) % 60)}.${pad(cs % 100)}`;
}
// User and model text never becomes ASS markup.
export const escapeAss = (s) => String(s ?? '').replace(/\\/g, '⧵').replace(/[{}]/g, '').replace(/\r?\n/g, ' ').trim();

/** Break a line of display text into at most `maxLines` lines of ~maxChars. */
export function wrap(text, maxChars = 18, maxLines = 3) {
  const words = escapeAss(text).split(/\s+/).filter(Boolean);
  const lines = [];
  for (const w of words) {
    if (lines.length && (lines.at(-1) + ' ' + w).length <= maxChars) lines[lines.length - 1] += ' ' + w;
    else lines.push(w);
  }
  if (lines.length > maxLines) lines.splice(maxLines - 1, lines.length, lines.slice(maxLines - 1).join(' '));
  return lines.join('\\N');
}

/** Group timed words into short caption lines: ≤3 words, ≤20 chars, split on pauses. */
export function captionGroups(words, { maxWords = 3, maxChars = 20, pause = 0.45 } = {}) {
  const groups = [];
  for (const w of words) {
    const g = groups.at(-1);
    const text = g ? g.map((x) => x.word).join(' ') + ' ' + w.word : w.word;
    if (g && g.length < maxWords && text.length <= maxChars && w.start - g.at(-1).end < pause) g.push(w);
    else groups.push([w]);
  }
  return groups;
}

const header = (fontsize) => `[Script Info]
ScriptType: v4.00+
PlayResX: ${W}
PlayResY: ${H}
WrapStyle: 2
ScaledBorderAndShadow: yes

[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Hook,Inter,${fontsize.hook},${WHITE},${WHITE},&H00000000&,&H64000000&,-1,0,0,0,100,100,0,0,1,7,3,8,90,90,300,1
Style: Overlay,Inter,${fontsize.overlay},${WHITE},${WHITE},&H00000000&,&H64000000&,-1,0,0,0,100,100,0,0,1,6,2,8,90,90,300,1
Style: Caption,Inter,${fontsize.caption},${WHITE},${WHITE},&H00000000&,&H80000000&,-1,0,0,0,100,100,0,0,1,7,2,2,70,70,520,1

[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

const dialogue = (layer, start, end, style, text) => `Dialogue: ${layer},${assTime(start)},${assTime(end)},${style},,0,0,0,,${text}\n`;

/**
 * Build the ASS script.
 * hook: { text, end } | null
 * overlays: [{ text, start, end }]  (output-timeline seconds)
 * words: [{ word, start, end }]     (output-timeline seconds)
 */
export function buildAss({ hook = null, overlays = [], words = [], total }) {
  let out = header({ hook: 96, overlay: 72, caption: 82 });
  if (hook?.text) {
    // Pops in slightly larger and settles, then fades.
    out += dialogue(2, 0, Math.min(hook.end, total), 'Hook', `{\\fad(120,220)\\fscx112\\fscy112\\t(0,180,\\fscx100\\fscy100)}${wrap(hook.text.toUpperCase(), 16, 3)}`);
  }
  for (const o of overlays) {
    if (!o.text || o.end - o.start < 0.6) continue;
    out += dialogue(1, o.start, Math.min(o.end, total), 'Overlay', `{\\fad(150,150)}${wrap(o.text, 20, 3)}`);
  }
  for (const g of captionGroups(words)) {
    const lineEnd = Math.min(g.at(-1).end + 0.15, total);
    g.forEach((w, i) => {
      const start = w.start, end = i < g.length - 1 ? g[i + 1].start : lineEnd;
      if (end - start < 0.04) return;
      const text = g.map((x, k) => {
        const word = escapeAss(x.word).toUpperCase();
        if (k === i) return `{\\c${ACCENT}\\fscx108\\fscy108}${word}{\\c${WHITE}\\fscx100\\fscy100}`;
        if (k > i) return `{\\alpha&H70&}${word}{\\alpha&H00&}`;
        return word;
      }).join(' ');
      out += dialogue(0, start, end, 'Caption', text);
    });
  }
  return out;
}

/**
 * Map source-clip word timings onto the edited timeline. segments carry
 * { clip, start, end, outStart }; words carry { clip, word, start, end } in
 * clip time. A word is kept when its middle falls inside a kept segment.
 */
export function wordsOnTimeline(words, segments) {
  const out = [];
  for (const w of words) {
    const mid = (w.start + w.end) / 2;
    const s = segments.find((x) => x.clip === w.clip && mid >= x.start && mid < x.end);
    if (!s) continue;
    const start = Math.max(s.outStart, s.outStart + (w.start - s.start));
    const end = Math.min(s.outStart + (s.end - s.start), s.outStart + (w.end - s.start));
    if (end > start) out.push({ word: w.word, start: +start.toFixed(3), end: +end.toFixed(3) });
  }
  return out.sort((a, b) => a.start - b.start);
}
