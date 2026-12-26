// Adapted from claude-remotion-skill (MIT, Copyright (c) 2025 haidrrrry); see remotion/NOTICE.
// One theme for every Remotion edit (claude-remotion-skill rule 9): colours,
// easings and spring presets live here, never inline in a component.
import { Easing } from 'remotion';

export const theme = {
  colors: {
    bg: '#0B0D12',
    primary: '#FACC15', // the hero colour: at most one element per frame
    accent: '#38BDF8',
    text: '#FFFFFF',
    textDim: 'rgba(255,255,255,0.78)',
    shadow: 'rgba(0,0,0,0.55)',
  },
  fonts: { display: 'Inter, "Inter Display", system-ui, sans-serif' },
  // Linear is forbidden (rule 1).
  ease: {
    out: Easing.bezier(0.16, 1, 0.3, 1), // entrances
    inOut: Easing.bezier(0.83, 0, 0.17, 1), // moves, Ken Burns
    in: Easing.bezier(0.7, 0, 0.84, 0), // exits only
  },
  spring: {
    snappy: { damping: 14, stiffness: 160, mass: 0.6 }, // words, UI pops
    smooth: { damping: 20, stiffness: 90, mass: 1 }, // big elements
    bouncy: { damping: 11, stiffness: 170, mass: 0.7 }, // accents
  },
};

export const clamp = { extrapolateLeft: 'clamp', extrapolateRight: 'clamp' };
