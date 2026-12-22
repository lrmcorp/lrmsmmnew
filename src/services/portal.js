// The HR Group portal: the same LRMsmm app at /hr, with the HR Group name,
// logo and colour on the sign-in page and in the sidebar. The Owner can change
// the look later (API & AI -> HR Group portal); the default is HR Group's own
// logo from hrd.hrgroup.id. Stored in kv; an uploaded logo lives in DATA_DIR.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import sharp from 'sharp';
import { kvGet, kvSet } from '../db.js';
import { config } from '../config.js';
import { err } from '../util.js';

const KEY = 'portal:hr';
export const PORTAL_PATH = '/hr';
const DEFAULTS = { name: 'HR Group', color: '#1e293b', show_lrm: false };
// Hosts that always show the HR Group portal at their root, e.g. sm.hrgroup.id
// pointed at this server. Comma-separated; HR_PORTAL_HOSTS= (empty) turns it off.
export function portalHosts() {
  return String(process.env.HR_PORTAL_HOSTS ?? 'sm.hrgroup.id').split(',').map(h => h.trim().toLowerCase()).filter(Boolean);
}
export const isPortalHost = (host) => Boolean(host) && portalHosts().includes(String(host).toLowerCase());
const LOGO_FILE = () => path.join(config.dataDir, 'portal-hr-logo.png');
const MAX_LOGO = 1024 * 1024;

function stored() {
  try { return JSON.parse(kvGet(KEY) || '{}'); } catch { return {}; }
}

/** Public: what the /hr sign-in page and sidebar show. No secrets. */
export function hrPortal() {
  const s = stored();
  const custom = Boolean(s.logo && fs.existsSync(LOGO_FILE()));
  return {
    path: PORTAL_PATH,
    name: s.name || DEFAULTS.name,
    color: s.color || DEFAULTS.color,
    show_lrm: s.show_lrm ?? DEFAULTS.show_lrm,
    logo_url: custom ? `/portal/hr/logo?v=${s.logo}` : '/brand/hr-group-logo.png',
    icon_url: custom ? `/portal/hr/logo?v=${s.logo}` : '/brand/hr-group-icon.png',
    custom_logo: custom,
  };
}

export const hrPortalLogoFile = () => (stored().logo && fs.existsSync(LOGO_FILE()) ? LOGO_FILE() : null);

/** Owner: change the name, colour, LRMsmm credit or logo (a PNG/JPEG/WebP data URL). */
export async function saveHrPortal(body = {}) {
  const s = stored();
  if (body.name !== undefined) {
    const name = String(body.name).trim();
    if (!name || name.length > 40) throw err(400, 'validation_failed', 'Portal name must be 1 to 40 characters.');
    s.name = name;
  }
  if (body.color !== undefined) {
    if (!/^#[0-9a-f]{6}$/i.test(String(body.color))) throw err(400, 'validation_failed', 'Colour must be a hex value such as #1e293b.');
    s.color = String(body.color).toLowerCase();
  }
  if (body.show_lrm !== undefined) s.show_lrm = Boolean(body.show_lrm);
  if (body.reset_logo) {
    fs.rmSync(LOGO_FILE(), { force: true });
    delete s.logo;
  } else if (body.logo) {
    const m = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(body.logo));
    if (!m) throw err(400, 'validation_failed', 'Logo must be a PNG, JPEG or WebP image.');
    const raw = Buffer.from(m[2], 'base64');
    if (raw.length > MAX_LOGO) throw err(413, 'payload_too_large', 'Logo must be 1 MB or smaller.');
    let png;
    try { png = await sharp(raw).resize({ height: 160, withoutEnlargement: true }).png().toBuffer(); }
    catch { throw err(400, 'validation_failed', 'The logo file could not be read as an image.'); }
    fs.mkdirSync(config.dataDir, { recursive: true });
    fs.writeFileSync(LOGO_FILE(), png);
    s.logo = crypto.createHash('sha256').update(png).digest('hex').slice(0, 12);
  }
  kvSet(KEY, JSON.stringify(s));
  return hrPortal();
}
