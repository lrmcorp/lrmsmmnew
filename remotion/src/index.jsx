import React from 'react';
import { Composition, registerRoot } from 'remotion';
import { Edit } from './Edit.jsx';

const FPS = 30;
const Root = () => (
  <Composition
    id="Edit"
    component={Edit}
    fps={FPS}
    width={1080}
    height={1920}
    durationInFrames={FPS}
    defaultProps={{ clips: [], hook: null, overlays: [], captions: [], music: null, total: 1 }}
    calculateMetadata={({ props }) => ({ durationInFrames: Math.max(1, Math.round((props.total || 1) * FPS)) })}
  />
);
registerRoot(Root);
