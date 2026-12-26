// Simulated Google Drive (META_MOCK=1): token endpoint, files.get/list with
// 100-item pages, file bytes, and thumbnail renditions. Tests change the tree
// through `driveMock`. Nothing here talks to Google.
import express from 'express';
import sharp from 'sharp';
import { config } from '../config.js';

const FOLDER = 'application/vnd.google-apps.folder';
const state = { items: new Map(), calls: [], shared: new Set() };
const hue = (s) => [...s].reduce((a, c) => (a * 31 + c.charCodeAt(0)) % 360, 7);

export const driveMock = {
  reset() { state.items.clear(); state.calls.length = 0; state.shared.clear(); },
  folder(id, name, parent = null, { shared = true } = {}) { state.items.set(id, { id, name, mimeType: FOLDER, parents: parent ? [parent] : [], trashed: false }); if (shared) state.shared.add(id); return id; },
  file(id, name, parent, { mimeType = 'image/jpeg', size, width = 1600, height = 1200, empty = false, modifiedTime, bytes = null } = {}) {
    state.items.set(id, { id, name, mimeType, parents: [parent], trashed: false, width, height, empty, bytes, size: empty ? 0 : bytes ? bytes.length : size ?? 200_000, version: '1', md5Checksum: `md5-${id}-1`, modifiedTime: modifiedTime || new Date(Date.now() - state.items.size * 1000).toISOString(), createdTime: '2026-12-01T00:00:00.000Z' });
    return id;
  },
  replace(id) { const x = state.items.get(id); x.version = String(Number(x.version) + 1); x.md5Checksum = `md5-${id}-${x.version}`; x.modifiedTime = new Date().toISOString(); },
  remove(id) { state.items.delete(id); },
  move(id, parent) { state.items.get(id).parents = [parent]; },
  get calls() { return state.calls; },
};

const rootShared = (id) => {
  for (let x = state.items.get(id), n = 0; x && n < 50; x = state.items.get(x.parents[0]), n++) if (state.shared.has(x.id)) return true;
  return false;
};
const meta = (x) => ({
  id: x.id, name: x.name, mimeType: x.mimeType, trashed: false,
  ...(x.mimeType === FOLDER ? {} : {
    size: String(x.size), md5Checksum: x.md5Checksum, version: x.version, modifiedTime: x.modifiedTime, createdTime: x.createdTime,
    thumbnailLink: `${config.publicUrl}/__mock/gdrive/thumb/${x.id}=s220`,
    ...(x.mimeType.startsWith('image/') ? { imageMediaMetadata: { width: x.width, height: x.height } } : { videoMediaMetadata: { width: x.width, height: x.height, durationMillis: '4000' } }),
  }),
});
async function picture(x, max) {
  const scale = Math.min(1, max / Math.max(x.width, x.height));
  return sharp({ create: { width: Math.max(1, Math.round(x.width * scale)), height: Math.max(1, Math.round(x.height * scale)), channels: 3, background: `hsl(${hue(x.id)},60%,50%)` } })
    .composite([{ input: Buffer.from(`<svg width="${Math.round(x.width * scale)}" height="${Math.round(x.height * scale)}"><rect x="10%" y="10%" width="30%" height="30%" fill="#fff"/></svg>`), top: 0, left: 0 }]).jpeg().toBuffer();
}

export function gdriveMockRouter() {
  const r = express.Router();
  r.post('/token', express.urlencoded({ extended: false }), (req, res) => {
    const parts = String(req.body.assertion || '').split('.');
    let claims = {};
    try { claims = JSON.parse(Buffer.from(parts[1] || '', 'base64url').toString()); } catch { /* invalid */ }
    state.calls.push({ kind: 'token', scope: claims.scope });
    if (parts.length !== 3 || !claims.iss || claims.iss.includes('rejected')) return res.status(400).json({ error: 'invalid_grant', error_description: 'Invalid JWT Signature.' });
    if (claims.scope !== 'https://www.googleapis.com/auth/drive.readonly') return res.status(400).json({ error: 'invalid_scope' });
    res.json({ access_token: 'mock-drive-token', expires_in: 3600, token_type: 'Bearer' });
  });
  r.use((req, res, next) => {
    if (req.path === '/token') return next();
    if (req.headers.authorization !== 'Bearer mock-drive-token') return res.status(401).json({ error: { message: 'Request had invalid authentication credentials.' } });
    if (req.method !== 'GET') { state.calls.push({ kind: 'write-attempt', method: req.method, path: req.path }); return res.status(403).json({ error: { message: 'Insufficient Permission: read-only scope.' } }); }
    next();
  });
  r.get('/drive/v3/files', (req, res) => {
    const parent = String(req.query.q || '').match(/^'([^']+)' in parents and trashed=false$/)?.[1];
    if (!parent) return res.status(400).json({ error: { message: 'Invalid query' } });
    state.calls.push({ kind: 'list', parent, pageToken: req.query.pageToken || null });
    if (!rootShared(parent)) return res.json({ files: [] });
    const kids = [...state.items.values()].filter((x) => x.parents[0] === parent).sort((a, b) => (b.modifiedTime || '').localeCompare(a.modifiedTime || ''));
    const start = Number(req.query.pageToken || 0), size = Math.min(Number(req.query.pageSize) || 100, 100);
    const page = kids.slice(start, start + size);
    res.json({ files: page.map(meta), ...(start + size < kids.length ? { nextPageToken: String(start + size) } : {}) });
  });
  r.get('/drive/v3/files/:id', async (req, res) => {
    const x = state.items.get(req.params.id);
    if (!x || !rootShared(x.id)) return res.status(404).json({ error: { message: 'File not found.' } });
    if (req.query.alt !== 'media') return res.json(meta(x));
    state.calls.push({ kind: 'download', id: x.id });
    if (x.empty) return res.type(x.mimeType).send(Buffer.alloc(0));
    if (x.bytes) return res.type(x.mimeType).send(x.bytes);
    if (/hei[cf]/.test(x.mimeType)) return res.type(x.mimeType).send(Buffer.from('ftypheic not decodable here'));
    if (x.mimeType.startsWith('video/')) return res.type('video/mp4').send(Buffer.from('not a real video'));
    res.type('image/jpeg').send(await picture(x, Math.max(x.width, x.height)));
  });
  r.get('/thumb/:spec', async (req, res) => {
    const [fid, size] = req.params.spec.split('=s');
    const x = state.items.get(fid);
    if (!x) return res.status(404).end();
    state.calls.push({ kind: 'thumb', id: fid, size: Number(size) });
    res.type('image/jpeg').send(await picture(x, Number(size) || 220));
  });
  return r;
}
