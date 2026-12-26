// Bundle the Remotion composition once (Docker build stage or tests); the
// server only renders the static bundle, so it never needs webpack.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { bundle } from '@remotion/bundler';

const here = path.dirname(fileURLToPath(import.meta.url));
const out = process.argv[2] || path.join(here, 'build');
const dir = await bundle({ entryPoint: path.join(here, 'src', 'index.jsx'), outDir: out, enableCaching: false });
// Chunk source maps are not needed to render and double the size (the renderer reads bundle.js.map).
for (const f of fs.readdirSync(dir)) if (f.endsWith('.map') && f !== 'bundle.js.map') fs.rmSync(path.join(dir, f));
console.log(`Remotion bundle written to ${dir}`);
