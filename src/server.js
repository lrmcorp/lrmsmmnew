import { failInterrupted as failInterruptedStories } from './services/admin-story.js';
import {prepareBrandImage,cutoutFiles} from './services/brand-cutout.js';
import express from 'express';
import { hrdEnabled, hrdLogin } from './services/hrd.js';
import { hrdMockRouter } from './services/hrd-mock.js';
import { loriumMockRouter } from './services/lorium-mock.js';
import cookieParser from 'cookie-parser';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { config } from './config.js';
import { one, kvGet } from './db.js';
import { ApiError, err, encrypt, decrypt } from './util.js';
import { checkLogin, checkLoginAsync, assertLoginAllowed, noteLoginFailure, clearLoginFailures, startSession, endSession, sessionUser, createUser, userCount, publicUser, revokeAllMachineAccess } from './auth.js';
import { hashPassword, verifyPassword, safeLocalPath } from './util.js';
import { run } from './db.js';
import { api } from './routes/api.js';
import { oauth } from './routes/oauth.js';
import { metaCb } from './routes/metaCallbacks.js';
import { webhooks } from './routes/webhooks.js';
import { mcpHandler } from './mcp.js';
import { plansAssets } from './routes/plans-proxy.js';
import { beginConnect, finishConnect } from './services/accounts.js';
import { startWorker } from './worker.js';
import { mockRouter } from './meta/mock.js';
import { tiktokMockRouter } from './meta/tiktok-mock.js';
import { gdriveMockRouter } from './services/gdrive-mock.js';
import { audit } from './services/audit.js';
import { verifyHrdSignature, replyKpi, notePull } from './services/hrd-kpi.js';
import { hrgEnabled, beginHrg, finishHrg, flowNext, flowHost, hrgLogoutUrl, CALLBACK_PATH as HRG_CALLBACK, FLOW_COOKIE as HRG_FLOW } from './services/hrg-sso.js';
import { hrPortal, hrPortalLogoFile, PORTAL_PATH, isPortalHost } from './services/portal.js';
import { keycloakMockRouter } from './services/keycloak-mock.js';
import { noteClientError } from './services/client-errors.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const app = express();
app.set('trust proxy', 1);
app.disable('x-powered-by');
app.use(cookieParser());
app.use((req, res, next) => { res.set('X-Content-Type-Options', 'nosniff'); next(); });

if (config.mock) {
  app.use('/__mock/hrd', hrdMockRouter());
  app.use('/__mock/lorium', loriumMockRouter());
  app.use('/__mock/keycloak', keycloakMockRouter());
  app.use('/__mock/tt', tiktokMockRouter());
  app.use('/__mock/gdrive', gdriveMockRouter());
  app.use('/__mock', mockRouter());
  console.log('[mock] META_MOCK=1 — Instagram, Threads and TikTok are simulated at /__mock');
}

app.get('/healthz', (_q, res) => res.json({ ok: true, mock: config.mock }));

// CORS for MCP + OAuth discovery (browser-based MCP clients)
app.use(['/mcp', '/oauth', '/.well-known'], (req, res, next) => {
  res.set('Access-Control-Allow-Origin', '*');
  res.set('Access-Control-Allow-Headers', 'Authorization, Content-Type, Mcp-Session-Id, Mcp-Protocol-Version');
  res.set('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
  res.set('Access-Control-Expose-Headers', 'Mcp-Session-Id, WWW-Authenticate');
  if (req.method === 'OPTIONS') return res.status(204).end();
  next();
});
// HRD (hrd.hrgroup.id) pulls fast-reply KPI points, HMAC-signed like its Time Tracking calls.
app.get('/integrations/hrd/reply-kpi', (req, res) => {
  res.set('Cache-Control', 'no-store');
  verifyHrdSignature(req);
  const out = replyKpi({ fromDate: req.query.fromDate, toDate: req.query.toDate });
  notePull(out.fromDate, out.toDate);
  res.json(out);
});
app.use(webhooks);
app.use(oauth);
app.use(metaCb);
app.all('/mcp', express.json({ limit: '30mb' }), mcpHandler);

// ---- public media (Meta fetches these URLs when publishing) ----
// The terminal widget comes from the plans bridge, which publishes no port.
app.use(plansAssets);

app.get('/m/:file', async (req, res) => {
  if(req.params.file.endsWith('.cutout.png')){const token=req.params.file.slice(0,-11),m=one("SELECT * FROM media WHERE public_token=? AND status='ready' AND kind='image'",token);if(!m||!m.path||!fs.existsSync(m.path))return res.status(404).end();await prepareBrandImage(m);res.set('Cache-Control','public, max-age=86400');return res.type('image/png').sendFile(cutoutFiles(m).image);}
  const token = req.params.file.replace(/\.[a-z0-9]+$/i, '');
  const m = one("SELECT * FROM media WHERE public_token=? AND status='ready'", token);
  if (!m || !m.path || !fs.existsSync(m.path)) return res.status(404).end();
  res.set('Cache-Control', 'public, max-age=86400');
  res.type(m.mime).sendFile(m.path);
});

// ---- dashboard auth ----
const auth = express.Router();
auth.use(express.json());
auth.get('/state', (req, res) => res.json({ user: publicUser(sessionUser(req)), needs_setup: config.allowInitialSetup && userCount() === 0, signup_open: config.allowSignup, mock: config.mock, hrd_login: hrdEnabled(), hr_group_login: hrgEnabled() }));
auth.post('/register', (req, res) => {
  const first = userCount() === 0;
  if (first && !config.allowInitialSetup) throw err(403, 'signup_closed', "Contact your administrator to create an Owner account.");
  if (!first && !config.allowSignup) throw err(403, 'signup_closed', "Registration is closed. Ask an Owner to add your account.");
  const u = createUser({ ...req.body, role: first ? 'owner' : 'rep' });
  startSession(res, req, u.id);
  res.status(201).json({ user: u });
});
// Local password first; staff without one (or with a different one) sign in
// with their HRD account. The HRD password is passed through, never stored.
auth.post('/login', async (req, res) => {
  const login = req.body?.email ?? req.body?.login, password = req.body?.password;
  assertLoginAllowed(req.ip, login);
  let u;
  try {
    try { u = await checkLoginAsync(login, password); }
    catch (e) {
      if (e.code !== 'invalid_credentials' || !hrdEnabled()) throw e;
      u = await hrdLogin(login, password);
    }
  } catch (e) {
    if (e.status === 401 || e.code === 'invalid_credentials' || e.code === 'hrd_invalid_credentials') noteLoginFailure(req.ip, login);
    throw e;
  }
  clearLoginFailures(req.ip, login);
  startSession(res, req, u.id);
  res.json({ user: publicUser(u) });
});
auth.post('/logout', (req, res) => { endSession(req, res); res.json({ ok: true }); });
// Sign in with HR Group (Keycloak, akun.hrgroup.id). The flow state lives in a
// short-lived encrypted cookie; the callback path is the one registered in Keycloak.
const hrgCookie = { httpOnly: true, sameSite: 'lax', secure: config.publicUrl.startsWith('https'), path: '/', maxAge: 30 * 60_000 };
// One flow cookie per sign-in attempt, named after its state, so a second tab
// or a reload that starts another sign-in never overwrites the one in progress.
const flowCookieName = (state) => `${HRG_FLOW}_${String(state || '').replace(/[^A-Za-z0-9_-]/g, '').slice(0, 16)}`;
const HRG_RETRY = 'lrmsmm_hrg_retry';
// Remembers that this browser uses the /hr portal, for errors whose flow is lost.
const PORTAL_COOKIE = 'lrmsmm_portal';
// A portal host such as sm.hrgroup.id is the same app under another name.
// Keycloak only returns to this app's own address, so a sign-in that starts
// there runs on the main address and hands the session back (one-time link).
const MAIN_HOST = (() => { try { return new URL(config.publicUrl).hostname.toLowerCase(); } catch { return ''; } })();
const onPortalHost = (req) => isPortalHost(req.hostname) && String(req.hostname).toLowerCase() !== MAIN_HOST;
const portalOrigin = (host) => `https://${host}`;
const portalCookie = () => ({ sameSite: 'lax', secure: config.publicUrl.startsWith('https'), path: '/', maxAge: 365 * 864e5 });
const handoffSeen = new Map();
// Random value kept in a cookie on the portal host; only its hash travels.
const HRG_BIND = 'lrmsmm_hrg_bind';
const bindHash = (v) => crypto.createHash('sha256').update(String(v)).digest('hex');
auth.get('/hr-group/start', async (req, res) => {
  if (onPortalHost(req)) {
    res.cookie(PORTAL_COOKIE, 'hr', portalCookie());
    const bind = crypto.randomBytes(24).toString('base64url');
    res.cookie(HRG_BIND, bind, { ...hrgCookie, maxAge: 30 * 60_000 });
    const q = new URLSearchParams({ next: safeLocalPath(req.query.next), portal: req.hostname, bind: bindHash(bind) });
    return res.redirect(302, `${config.publicUrl}/auth/hr-group/start?${q}`);
  }
  const host = isPortalHost(req.query.portal) ? String(req.query.portal).toLowerCase() : null;
  const { url, flow } = await beginHrg(req.query.next, host, req.query.bind);
  res.cookie(flowCookieName(new URL(url).searchParams.get('state')), flow, hrgCookie);
  res.redirect(302, url);
});
// Sign out of LRMsmm and of akun.hrgroup.id, then back to the portal, which
// opens the HR Group username and password form again.
const HRG_IDT = 'lrmsmm_hrg_idt';
auth.get('/hr-group/logout', async (req, res) => {
  // A link on another site must not sign people out (GET from a cross-site page).
  if (req.get('sec-fetch-site') === 'cross-site') return res.redirect(302, onPortalHost(req) ? '/' : PORTAL_PATH);
  endSession(req, res);
  let hint = null;
  try { hint = req.cookies?.[HRG_IDT] ? decrypt(req.cookies[HRG_IDT]) : null; } catch { hint = null; }
  res.clearCookie(HRG_IDT, { path: '/' });
  const back = onPortalHost(req)
    ? `${config.publicUrl}/auth/hr-group/portal-return?h=${encodeURIComponent(req.hostname)}`
    : `${config.publicUrl}${PORTAL_PATH}`;
  try { res.redirect(302, (hrgEnabled() && await hrgLogoutUrl(hint, back)) || (onPortalHost(req) ? '/' : PORTAL_PATH)); }
  catch { res.redirect(302, (onPortalHost(req) ? '/' : PORTAL_PATH) + '?signin_error=' + encodeURIComponent('Signed out of LRMsmm. HR Group sign-out could not be reached.')); }
});
// After HR Group sign-out: back to the portal host the person came from.
auth.get('/hr-group/portal-return', (req, res) => {
  res.redirect(302, isPortalHost(req.query.h) ? portalOrigin(String(req.query.h).toLowerCase()) + '/' : PORTAL_PATH);
});
// One-time session hand-over to a portal host, valid two minutes.
auth.get('/hr-group/handoff', (req, res) => {
  let t = null;
  try { t = JSON.parse(decrypt(String(req.query.t || ''))); } catch { t = null; }
  const now = Date.now();
  for (const [k, exp] of handoffSeen) if (exp < now) handoffSeen.delete(k);
  // The link only works in the browser that started the sign-in (bind cookie).
  const bound = t?.bind && req.cookies?.[HRG_BIND] && crypto.timingSafeEqual(Buffer.from(bindHash(req.cookies[HRG_BIND])), Buffer.from(String(t.bind).padEnd(64, '0').slice(0, 64)));
  const user = t && t.k === 'hrg_handoff' && t.exp > now && !handoffSeen.has(t.n) && bound
    && String(t.host || '').toLowerCase() === String(req.hostname).toLowerCase()
    ? one('SELECT * FROM users WHERE id=?', t.uid) : null;
  res.clearCookie(HRG_BIND, { path: '/' });
  if (!user) return res.redirect(302, '/?signin_error=' + encodeURIComponent('The sign-in link expired. Sign in again.'));
  handoffSeen.set(t.n, t.exp);
  startSession(res, req, user.id);
  if (t.idt) res.cookie(HRG_IDT, encrypt(t.idt), { ...hrgCookie, maxAge: 30 * 864e5 });
  res.cookie(PORTAL_COOKIE, 'hr', portalCookie());
  res.redirect(302, safeLocalPath(t.next));
});
app.get(HRG_CALLBACK, async (req, res) => {
  const name = flowCookieName(req.query.state);
  const sealed = req.cookies?.[name] || req.cookies?.[HRG_FLOW];
  res.clearCookie(name, { path: '/' });
  res.clearCookie(HRG_FLOW, { path: '/' });
  try {
    const { user, next, host, bind, idToken } = await finishHrg(req.query, sealed);
    if (host && isPortalHost(host)) {
      audit({ user, via: 'session' }, 'auth.hr_group_login', 'user', user.id, { host });
      res.clearCookie(HRG_RETRY, { path: '/' });
      const t = encrypt(JSON.stringify({ k: 'hrg_handoff', uid: user.id, host, next, bind, idt: idToken || null,
        n: crypto.randomBytes(16).toString('hex'), exp: Date.now() + 2 * 60_000 }));
      return res.redirect(302, `${portalOrigin(host)}/auth/hr-group/handoff?t=${encodeURIComponent(t)}`);
    }
    startSession(res, req, user.id);
    // Kept (encrypted) only so signing out can end the HR Group session too.
    if (idToken) res.cookie(HRG_IDT, encrypt(idToken), { ...hrgCookie, maxAge: 30 * 864e5 });
    audit({ user, via: 'session' }, 'auth.hr_group_login', 'user', user.id, {});
    res.clearCookie(HRG_RETRY, { path: '/' });
    res.redirect(302, next);
  } catch (e) {
    console.warn('[hr-group] sign-in failed:', e.code || e.message);
    const fHost = sealed ? flowHost(sealed) : null;
    if (fHost && isPortalHost(fHost)) {
      res.clearCookie(HRG_RETRY, { path: '/' });
      return res.redirect(302, `${portalOrigin(fHost)}/?signin_error=` + encodeURIComponent(e.message || 'HR Group sign-in failed.'));
    }
    const home = (sealed ? flowNext(sealed).startsWith(PORTAL_PATH) : Boolean(req.cookies?.[PORTAL_COOKIE])) ? PORTAL_PATH : '/';
    // A lost or stale flow (expired, other tab, other browser) starts once more:
    // the person is already signed in at akun.hrgroup.id, so it completes at once.
    if (e.code === 'hrg_state' && !req.cookies?.[HRG_RETRY]) {
      res.cookie(HRG_RETRY, '1', { ...hrgCookie, maxAge: 2 * 60_000 });
      return res.redirect(302, '/auth/hr-group/start?next=' + encodeURIComponent(home));
    }
    res.clearCookie(HRG_RETRY, { path: '/' });
    res.redirect(302, home + '?signin_error=' + encodeURIComponent(e.message || 'HR Group sign-in failed.'));
  }
});
auth.post('/password', (req, res) => {
  const u = sessionUser(req);
  if (!u) throw err(401, 'unauthenticated', 'Login dulu');
  if (!verifyPassword(req.body?.current || '', u.password_hash)) throw err(400, 'invalid_credentials', "Current password is incorrect.");
  if (!req.body?.next || req.body.next.length < 8) throw err(400, 'validation_failed', "New password must contain at least 8 characters.");
  run('UPDATE users SET password_hash=? WHERE id=?', hashPassword(req.body.next), u.id);
  run('DELETE FROM sessions WHERE user_id=?', u.id);
  revokeAllMachineAccess(u.id); // password change revokes all API keys and AI app access
  startSession(res, req, u.id);
  res.json({ ok: true });
});
app.use('/auth', auth);

// ---- social account connect (browser redirects) ----
app.get('/connect/:platform', (req, res, next) => {
  try {
    const u = sessionUser(req);
    if (!u) return res.redirect('/#/login');
    if (u.role !== 'owner') return res.redirect('/#/compose');
    // Started on a portal host (sm.hrgroup.id): Meta returns to the main
    // address, so remember where to send the person back afterwards.
    res.redirect(beginConnect(req.params.platform, u.id, '/#/accounts', onPortalHost(req) ? String(req.hostname).toLowerCase() : null));
  } catch (e) { res.redirect(`/#/accounts?error=${encodeURIComponent(e.message)}`); }
});
app.get('/connect/:platform/callback', async (req, res) => {
  const { code, state, error, error_description: ed } = req.query;
  let back = '';
  try { const h = JSON.parse(kvGet(`connect:${state}`) || 'null')?.returnHost; if (h && isPortalHost(h)) back = portalOrigin(h); } catch { back = ''; }
  if (error) return res.redirect(`${back}/#/accounts?error=${encodeURIComponent(ed || error)}`);
  try {
    const r = await finishConnect(req.params.platform, code, state);
    const who = one('SELECT * FROM users WHERE id=?', r.userId);
    audit({ user: who, via: 'session' }, r.reconnected ? 'account.reconnect' : 'account.connect', 'account', r.account.id, { username: r.account.username, platform: r.account.platform });
    res.redirect(`${back}/#/accounts?connected=${encodeURIComponent('@' + r.account.username)}`);
  } catch (e) {
    console.warn('[connect]', e.message);
    res.redirect(`${back}/#/accounts?error=${encodeURIComponent(e.message)}`);
  }
});

// The page reports load failures here (sendBeacon, no session needed).
app.post('/client-error', express.json({ limit: '8kb', type: () => true }), (req, res) => {
  noteClientError(req.body, { ip: req.ip, ua: req.headers['user-agent'], host: req.hostname });
  res.status(204).end();
});
app.use('/v1', express.json({ limit: '2mb' }), api);
// The app shell pins every script and stylesheet to this release. Cloudflare
// gives browsers a 4-hour cache on .js/.css regardless of our no-cache header,
// so without a version a browser mixes old and new ES modules after a deploy,
// a named import fails and the page stays white. The import map makes the
// modules' own relative imports carry the same version.
const PUBLIC_DIR = path.join(__dirname, '..', 'public');
let shell = null;
function versionedShell() {
  if (shell) return shell;
  const files = fs.readdirSync(PUBLIC_DIR).filter((f) => /\.(?:js|css)$/.test(f)).sort();
  const hash = crypto.createHash('sha256');
  for (const f of files) hash.update(f).update(fs.readFileSync(path.join(PUBLIC_DIR, f)));
  const v = hash.digest('hex').slice(0, 12);
  const imports = Object.fromEntries(files.filter((f) => f.endsWith('.js')).map((f) => [`/${f}`, `/${f}?v=${v}`]));
  const map = `<script type="importmap">${JSON.stringify({ imports })}</script>\n`;
  let html = fs.readFileSync(path.join(PUBLIC_DIR, 'index.html'), 'utf8')
    .replace(/(href|src)="\/([\w.-]+\.(?:css|js))"/g, (_m, attr, f) => `${attr}="/${f}?v=${v}"`);
  html = html.replace('<script type="module"', map + '  <script type="module"');
  shell = html;
  return shell;
}
app.get(['/', '/index.html'], (req, res, next) => {
  if (onPortalHost(req)) return next('route');
  res.set('Cache-Control', 'no-cache, must-revalidate');
  res.type('html').send(versionedShell());
});
// The HR Group portal is the same app with HR Group's name, logo and colour.
const escHtml = (v) => String(v).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
app.get([PORTAL_PATH, PORTAL_PATH + '/', '/', '/index.html'], (req, res) => {
  // On a portal host (sm.hrgroup.id) the portal lives at the root; /hr goes there.
  const home = onPortalHost(req) ? '/' : PORTAL_PATH;
  if (onPortalHost(req) && req.path !== '/' && req.path !== '/index.html') return res.redirect(302, '/');
  // Staff go straight to the HR Group username and password form. The portal
  // page itself is shown when signed in, after a refused sign-in (no loop) and
  // while Sign in with HR Group is switched off. Sign-out ends the HR Group
  // session too, so coming back here asks for the password again.
  if (hrgEnabled() && !sessionUser(req) && req.query.signin_error === undefined) {
    res.cookie(PORTAL_COOKIE, 'hr', portalCookie());
    return res.redirect(302, '/auth/hr-group/start?next=' + encodeURIComponent(home));
  }
  const p = hrPortal();
  res.cookie(PORTAL_COOKIE, 'hr', { sameSite: 'lax', secure: config.publicUrl.startsWith('https'), path: '/', maxAge: 365 * 864e5 });
  res.set('Cache-Control', 'no-cache, must-revalidate');
  res.type('html').send(versionedShell()
    .replace('<html lang="en">', '<html lang="en" data-portal="hr">')
    .replace(/<title>[^<]*<\/title>/, () => `<title>${escHtml(p.name)} · Social Media</title>`)
    .replace(/href="\/brand\/favicon\.png"/g, () => `href="${escHtml(p.icon_url)}"`)
    .replace('<meta name="theme-color" content="#ffffff">', () => `<meta name="theme-color" content="${escHtml(p.color)}">`));
});
app.get('/portal/hr', (_req, res) => { res.set('Cache-Control', 'no-cache'); res.json(hrPortal()); });
app.get('/portal/hr/logo', (_req, res) => {
  const file = hrPortalLogoFile();
  if (!file) return res.redirect(302, '/brand/hr-group-logo.png');
  res.set('Cache-Control', 'public, max-age=86400');
  res.type('png').sendFile(file);
});
app.use(express.static(path.join(__dirname, '..', 'public'), { extensions: ['html'], setHeaders(res,file){if(/\.(?:html|js|css)$/.test(file))res.set('Cache-Control','no-cache, must-revalidate');} }));

// ---- errors ----
app.use((e, req, res, _next) => {
  if (e?.type === 'entity.too.large') e = err(413, 'payload_too_large', "File or request body is too large.");
  if (e?.type === 'entity.parse.failed') e = err(400, 'validation_failed', "Invalid JSON.");
  const isApi = req.path.startsWith('/v1') || req.path.startsWith('/auth') || req.path.startsWith('/oauth') || req.path.startsWith('/integrations');
  if (!(e instanceof ApiError)) { console.error(e); e = err(500, 'internal_error', "A server error occurred."); }
  if (isApi || req.accepts(['json', 'html']) === 'json') {
    return res.status(e.status).json({ error: { code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) } });
  }
  res.status(e.status).type('html').send(`<!doctype html><link rel=stylesheet href="/app.css"><body class="center-page"><div class="card"><h1>Ups</h1><p>${String(e.message).replace(/</g, '&lt;')}</p><a class="btn" href="/">Kembali</a></div>`);
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  app.listen(config.port, () => {
    console.log(`LRMsmm running on ${config.publicUrl} (port ${config.port})`);
    console.log(`  MCP endpoint: ${config.publicUrl}/mcp`);
    if (!config.mock) {
      const e = process.env;
      console.log(`  Instagram: ${e.IG_APP_ID && e.IG_APP_SECRET ? 'configured' : 'WARNING: IG_APP_ID / IG_APP_SECRET not configured'}`);
      console.log(`  Threads:   ${e.THREADS_APP_ID && e.THREADS_APP_SECRET ? 'configured' : 'not configured (optional)'}`);
    }
    try { failInterruptedStories(); } catch { /* nothing to mark */ }
    startWorker();
  });
}
