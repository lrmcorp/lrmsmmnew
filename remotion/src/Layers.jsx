// Adapted from claude-remotion-skill (MIT, Copyright (c) 2025 haidrrrry); see remotion/NOTICE.
import React from 'react';
import { AbsoluteFill, useCurrentFrame } from 'remotion';
import { theme } from './theme.js';

// Layer 1: a slow-moving mesh, never a flat solid (rule 5). Visible only
// where the footage does not cover the frame. No CSS blur: the gradients are
// already soft, and blurring large layers is slow in a software render.
export const BgMesh = () => {
  const frame = useCurrentFrame();
  const d1 = Math.sin(frame / 55) * 50;
  const d2 = Math.cos(frame / 70) * 40;
  return (
    <AbsoluteFill style={{ background: theme.colors.bg }}>
      <div style={{ position: 'absolute', width: 1400, height: 1400, borderRadius: '50%', top: -550, left: -350 + d1, background: `radial-gradient(circle, ${theme.colors.primary}33, transparent 62%)` }} />
      <div style={{ position: 'absolute', width: 1100, height: 1100, borderRadius: '50%', bottom: -500, right: -300 - d2, background: `radial-gradient(circle, ${theme.colors.accent}22, transparent 65%)` }} />
    </AbsoluteFill>
  );
};

// Layer 4: a light grade above the footage, below the grain.
export const Grade = () => (
  <AbsoluteFill style={{ pointerEvents: 'none' }}>
    <AbsoluteFill style={{ background: 'linear-gradient(180deg, rgba(0,0,0,0.28), transparent 24%, transparent 66%, rgba(0,0,0,0.42))' }} />
  </AbsoluteFill>
);

// Layer 5a: procedural film grain that moves every frame.
const NOISE = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='220' height='220'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='0.9' numOctaves='2'/%3E%3C/filter%3E%3Crect width='220' height='220' filter='url(%23n)' opacity='0.5'/%3E%3C/svg%3E")`;
export const Grain = () => {
  const frame = useCurrentFrame();
  return <AbsoluteFill style={{ pointerEvents: 'none', backgroundImage: NOISE, backgroundSize: '220px', backgroundPosition: `${(frame * 7) % 220}px ${(frame * 13) % 220}px`, opacity: 0.035 }} />;
};

// Layer 5b: vignette, topmost.
export const Vignette = () => (
  <AbsoluteFill style={{ pointerEvents: 'none', background: 'radial-gradient(ellipse at center, transparent 58%, rgba(0,0,0,0.26) 100%)' }} />
);
