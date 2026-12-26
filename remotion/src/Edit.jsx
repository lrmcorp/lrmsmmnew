// Motion patterns adapted from claude-remotion-skill (MIT, Copyright (c) 2025 haidrrrry); see remotion/NOTICE.
// The LRMsmm edit as a Remotion composition, built to the claude-remotion-skill
// rules: spring entrances that move 2-3 properties, staggered words, exits
// faster than entrances, Ken Burns on photos, breathing idle text, a theme
// object, and the five-layer stack (mesh, footage, type, grade, grain+vignette).
// All timing derives from fps. Props come only from the server (jobs.js), all
// text is rendered as React text (escaped), media URLs point at the job's own
// local asset server.
import React from 'react';
import { AbsoluteFill, Audio, Img, OffthreadVideo, Sequence, interpolate, spring, useCurrentFrame, useVideoConfig } from 'remotion';
import { theme, clamp } from './theme.js';
import { BgMesh, Grade, Grain, Vignette } from './Layers.jsx';

const sec = (s, fps) => Math.max(0, Math.round(s * fps));

// Exit: ~10 frames, faster than the ~20-frame entrance (rule 4).
const exitOf = (frame, dur, fps) => {
  const len = Math.round(fps / 3);
  const p = interpolate(frame, [dur - len, dur - 1], [0, 1], { ...clamp, easing: theme.ease.in });
  return { opacity: 1 - p, y: -36 * p };
};
// Anything on screen for more than 2 s breathes a little (rule 7).
const breathe = (frame, fps) => 1 + Math.sin((frame / fps) * Math.PI * 0.8) * 0.012;

const Clip = ({ clip }) => {
  const frame = useCurrentFrame();
  const { fps, width, height } = useVideoConfig();
  const dur = sec(clip.dur, fps);
  let scale = 1, x = 0;
  if (clip.kind === 'image') {
    // Ken Burns: slow scale 1 -> 1.08 with a small pan (rule 6).
    const p = interpolate(frame, [0, dur], [0, 1], { ...clamp, easing: theme.ease.inOut });
    scale = 1 + 0.08 * p; x = (clip.pan || 1) * 24 * p;
  } else if (clip.punch) scale = 1.12; // hides a jump cut back into the same take
  const opacity = clip.transition === 'fade' ? interpolate(frame, [0, Math.round(fps * 0.3)], [0, 1], { ...clamp, easing: theme.ease.out }) : 1;
  const fill = { position: 'absolute', inset: 0, width, height };
  const media = clip.kind === 'image'
    ? <Img src={clip.src} style={{ ...fill, objectFit: 'cover' }} />
    : <OffthreadVideo src={clip.src} trimBefore={sec(clip.mediaStart, fps)} muted={!clip.hasAudio} style={{ ...fill, objectFit: clip.landscape ? 'contain' : 'cover' }} />;
  return (
    <AbsoluteFill style={{ opacity, transform: `scale(${scale}) translateX(${x}px)` }}>
      {clip.landscape ? (
        // Blurred backdrop drawn at a quarter size and scaled up: the same look
        // for a fraction of the blur cost.
        <div style={{ position: 'absolute', left: 0, top: 0, width: width / 4, height: height / 4, transform: 'scale(4.3)', transformOrigin: '12% 12%', overflow: 'hidden' }}>
          <OffthreadVideo src={clip.src} trimBefore={sec(clip.mediaStart, fps)} muted style={{ width: width / 4, height: height / 4, objectFit: 'cover', filter: 'blur(8px) brightness(.55)' }} />
        </div>
      ) : null}
      {media}
    </AbsoluteFill>
  );
};

// Hook: word-by-word reveal, 3-frame stagger, one hero word in the hero colour.
const Hook = ({ text, dur }) => {
  const frame = useCurrentFrame();
  const { fps, width } = useVideoConfig();
  const words = text.split(/\s+/).filter(Boolean);
  const hero = [...words].sort((a, b) => b.length - a.length)[0];
  const out = exitOf(frame, dur, fps);
  return (
    <AbsoluteFill style={{ top: 300, height: 'auto', alignItems: 'center', opacity: out.opacity, transform: `translateY(${out.y}px) scale(${breathe(frame, fps)})` }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', columnGap: 22, rowGap: 6, maxWidth: width - 140, fontFamily: theme.fonts.display, fontWeight: 900, fontSize: 92, lineHeight: 1.05, letterSpacing: -1.5, color: theme.colors.text, textAlign: 'center', textShadow: `0 6px 30px ${theme.colors.shadow}` }}>
        {words.map((w, i) => {
          const p = spring({ frame: frame - i * 3, fps, config: theme.spring.snappy });
          const isHero = w === hero && words.length > 1;
          return <span key={i} style={{ display: 'inline-block', opacity: p, transform: `translateY(${interpolate(p, [0, 1], [34, 0])}px) scale(${interpolate(p, [0, 1], [0.9, 1])})`, color: isHero ? theme.colors.primary : undefined }}>{w}</span>;
        })}
      </div>
    </AbsoluteFill>
  );
};

// On-screen text from the edit plan: a lower-third card that rises in.
const Overlay = ({ text, dur }) => {
  const frame = useCurrentFrame();
  const { fps, width } = useVideoConfig();
  const p = spring({ frame, fps, config: theme.spring.smooth });
  const bar = spring({ frame: frame - 4, fps, config: theme.spring.snappy });
  const out = exitOf(frame, dur, fps);
  const idle = dur > 2 * fps ? breathe(frame, fps) : 1;
  return (
    <AbsoluteFill style={{ justifyContent: 'flex-end', alignItems: 'flex-start', padding: '0 70px 520px' }}>
      <div style={{ opacity: p * out.opacity, transform: `translateY(${interpolate(p, [0, 1], [40, 0]) + out.y}px) scale(${interpolate(p, [0, 1], [0.94, 1]) * idle})`, transformOrigin: 'left bottom', maxWidth: width - 140, display: 'flex', alignItems: 'stretch', gap: 18 }}>
        <div style={{ width: 10, borderRadius: 6, background: theme.colors.accent, transform: `scaleY(${bar})`, transformOrigin: 'bottom' }} />
        <div style={{ background: 'rgba(11,13,18,0.72)', borderRadius: 18, padding: '18px 26px', fontFamily: theme.fonts.display, fontWeight: 800, fontSize: 56, lineHeight: 1.12, color: theme.colors.text }}>{text}</div>
      </div>
    </AbsoluteFill>
  );
};

// Captions: 3-5 words, each word pops in on its own timing; one emphasised word.
const Caption = ({ group, dur }) => {
  const frame = useCurrentFrame();
  const { fps, width } = useVideoConfig();
  const out = exitOf(frame, dur, fps);
  return (
    <AbsoluteFill style={{ justifyContent: 'flex-end', alignItems: 'center', paddingBottom: 380, opacity: out.opacity }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', columnGap: 16, rowGap: 4, maxWidth: width - 160, fontFamily: theme.fonts.display, fontWeight: 900, fontSize: 74, lineHeight: 1.08, textTransform: 'uppercase', color: theme.colors.text, textAlign: 'center', WebkitTextStroke: '2px rgba(0,0,0,0.55)', textShadow: `0 5px 22px ${theme.colors.shadow}` }}>
        {group.words.map((w, i) => {
          const p = spring({ frame: frame - sec(w.at, fps), fps, config: theme.spring.snappy });
          return <span key={i} style={{ display: 'inline-block', opacity: p, transform: `translateY(${interpolate(p, [0, 1], [22, 0])}px) scale(${interpolate(p, [0, 1], [0.86, w.emphasis ? 1.08 : 1])})`, color: w.emphasis ? theme.colors.primary : undefined }}>{w.text}</span>;
        })}
      </div>
    </AbsoluteFill>
  );
};

// Music: fades in and out, and dips under speech using the server's points.
const Music = ({ music, total }) => {
  const { fps } = useVideoConfig();
  const pts = music.points?.length ? music.points : [{ t: 0, v: 1 }];
  const volume = (f) => {
    const t = f / fps;
    let v = pts[0].v;
    for (let i = 1; i < pts.length; i++) {
      if (t <= pts[i].t) { const a = pts[i - 1], b = pts[i]; v = b.t > a.t ? a.v + (b.v - a.v) * ((t - a.t) / (b.t - a.t)) : b.v; break; }
      v = pts[i].v;
    }
    const fade = Math.min(interpolate(t, [0, 0.3], [0, 1], clamp), interpolate(t, [total - 1, total], [1, 0], clamp));
    return Math.max(0, Math.min(1, music.volume * v * fade));
  };
  return <Audio src={music.src} trimBefore={sec(music.offset || 0, fps)} volume={volume} />;
};

export const Edit = ({ clips = [], hook = null, overlays = [], captions = [], music = null, total = 1 }) => {
  const { fps } = useVideoConfig();
  return (
    <AbsoluteFill style={{ background: theme.colors.bg }}>
      <BgMesh />
      {clips.map((c, i) => (
        <Sequence key={`c${i}`} from={sec(c.from, fps)} durationInFrames={Math.max(1, sec(c.dur, fps))} premountFor={fps}>
          <Clip clip={c} />
        </Sequence>
      ))}
      {overlays.map((o, i) => (
        <Sequence key={`o${i}`} from={sec(o.start, fps)} durationInFrames={Math.max(1, sec(o.end - o.start, fps))}>
          <Overlay text={o.text} dur={Math.max(1, sec(o.end - o.start, fps))} />
        </Sequence>
      ))}
      {captions.map((g, i) => (
        <Sequence key={`k${i}`} from={sec(g.start, fps)} durationInFrames={Math.max(1, sec(g.end - g.start, fps))}>
          <Caption group={{ ...g, words: g.words.map((w) => ({ ...w, at: Math.max(0, w.start - g.start) })) }} dur={Math.max(1, sec(g.end - g.start, fps))} />
        </Sequence>
      ))}
      {hook?.text ? (
        <Sequence from={sec(0.05, fps)} durationInFrames={Math.max(1, sec(Math.min(2.6, total - 0.05), fps))}>
          <Hook text={hook.text} dur={Math.max(1, sec(Math.min(2.6, total - 0.05), fps))} />
        </Sequence>
      ) : null}
      <Grade />
      <Grain />
      <Vignette />
      {music?.src ? <Music music={music} total={total} /> : null}
    </AbsoluteFill>
  );
};
