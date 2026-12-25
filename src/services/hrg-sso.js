// Sign in with HR Group (Keycloak at akun.hrgroup.id, OpenID Connect).
// Authorization code flow with PKCE and a confidential client. LRMsmm never
// sees the staff password; it reads email, name, the HRD user id and the
// branch/unit from the ID token and userinfo, then links the LRMsmm user the
// same way as Sign in with HRD (new people become Admins with no accounts).
//
// Settings: env HRG_ENABLED (default on), HRG_ISSUER (default
// https://akun.hrgroup.id/realms/hrgroup), HRG_CLIENT_ID (default lrmsmm),
// HRG_CLIENT_SECRET, HRG_REDIRECT_URI (default PUBLIC_URL + callback). The client secret may instead be saved by an Owner in
// API & AI (kv, encrypted); it is never returned.
import crypto from 'node:crypto';
import { config } from '../config.js';
import { kvGet, kvSet, run } from '../db.js';
import { err, encrypt, decrypt, safeLocalPath } from '../util.js';
import { linkHrdUser } from './hrd.js';
import { audit } from './audit.js';

const SECRET = 'hrg-sso:secret', CLAIMS = 'hrg-sso:claims';
export const CALLBACK_PATH = '/api/v1/auth/hr-group/callback';
export const FLOW_COOKIE = 'lrmsmm_hrg_flow';
// Claim names of the admin.hrgroup.id "hrgroup-org" scope: brand = Daily Dose /
// Limitless / Sunrise Padel (LRMsmm brand access and reply signature), unit =
// the branch (cabang).
const DEFAULT_CLAIMS = { hrd_id: 'hrd_user_id', branch: 'primary_unit', unit: 'primary_brand', role: 'hrd_role' };
const OLD_DEFAULTS = { branch: 'branch', unit: 'unit' };
const SCOPE = () => String(process.env.HRG_SCOPE || 'openid email profile hrgroup-org').trim();

function env() {
  const mockIssuer = config.mock ? `${config.publicUrl}/__mock/keycloak/realms/hrgroup` : '';
  return {
    // On unless HRG_ENABLED=false; it starts working once the client secret is saved.
    enabled: String(process.env.HRG_ENABLED ?? 'true').toLowerCase() !== 'false',
    issuer: String(process.env.HRG_ISSUER || mockIssuer || 'https://akun.hrgroup.id/realms/hrgroup').replace(/\/$/, ''),
    clientId: process.env.HRG_CLIENT_ID || 'lrmsmm',
    redirectUri: process.env.HRG_REDIRECT_URI || `${config.publicUrl}${CALLBACK_PATH}`,
  };
}
function secret() {
  const v = kvGet(SECRET);
  if (v) { try { return decrypt(v); } catch { /* unreadable */ } }
  return process.env.HRG_CLIENT_SECRET || (config.mock ? 'mock-keycloak-secret' : '');
}
function claimNames() {
  let saved = {};
  try { saved = JSON.parse(kvGet(CLAIMS) || '{}'); } catch { saved = {}; }
  // Names saved before the HR Group claims were known were only the old
  // placeholders; they follow the new defaults instead of hiding them.
  for (const [k, v] of Object.entries(OLD_DEFAULTS)) if (saved[k] === v) delete saved[k];
  return { ...DEFAULT_CLAIMS, ...saved };
}

export function hrgInfo() {
  const e = env(), s = secret();
  return { enabled: e.enabled && !!e.issuer && !!e.clientId && !!s, configured_by_env: e.enabled, issuer: e.issuer, client_id: e.clientId,
    redirect_uri: e.redirectUri, secret_set: !!s, secret_last4: s ? s.slice(-4) : null, claims: claimNames() };
}
export const hrgEnabled = () => hrgInfo().enabled;

export function saveHrg({ client_secret, claims } = {}) {
  if (client_secret !== undefined) {
    const t = String(client_secret).trim();
    if (t && (t.length < 16 || t.length > 400 || /\s/.test(t))) throw err(400, 'validation_failed', 'The client secret looks wrong: 16–400 characters without spaces.');
    if (t) kvSet(SECRET, encrypt(t)); else run('DELETE FROM kv WHERE k=?', SECRET);
  }
  if (claims !== undefined) {
    const out = {};
    for (const k of Object.keys(DEFAULT_CLAIMS)) {
      const v = String(claims?.[k] ?? DEFAULT_CLAIMS[k]).trim();
      if (!/^[A-Za-z0-9_.:-]{1,80}$/.test(v)) throw err(400, 'validation_failed', `Claim name for ${k} may only contain letters, digits, _ . : -`);
      out[k] = v;
    }
    kvSet(CLAIMS, JSON.stringify(out));
  }
  return hrgInfo();
}

let discovery = null;
async function discover() {
  const e = env();
  if (discovery && discovery.issuer === e.issuer && discovery.at > Date.now() - 3600_000) return discovery.doc;
  let r;
  try { r = await fetch(`${e.issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(10000) }); }
  catch { throw err(502, 'hrg_unavailable', 'HR Group sign-in (akun.hrgroup.id) could not be reached. Try again shortly.'); }
  const doc = await r.json().catch(() => null);
  if (!r.ok || !doc?.authorization_endpoint || !doc?.token_endpoint) throw err(502, 'hrg_unavailable', `HR Group sign-in returned an unexpected answer (HTTP ${r.status}).`);
  discovery = { issuer: e.issuer, at: Date.now(), doc };
  return doc;
}
/** akun.hrgroup.id's end-session URL, so signing out also ends the HR Group
 *  session and the next sign-in asks for the username and password again. */
export async function hrgLogoutUrl(idTokenHint, postLogoutRedirect) {
  const d = await discover();
  if (!d.end_session_endpoint) return null;
  const u = new URL(d.end_session_endpoint);
  u.searchParams.set('client_id', env().clientId);
  u.searchParams.set('post_logout_redirect_uri', postLogoutRedirect);
  if (idTokenHint) u.searchParams.set('id_token_hint', idTokenHint);
  return u.toString();
}
export async function testHrg() {
  const d = await discover();
  return { ok: true, issuer: d.issuer, authorization_endpoint: d.authorization_endpoint, claims_supported: d.claims_supported || null };
}

const b64url = (buf) => Buffer.from(buf).toString('base64url');

/** Returns the Keycloak URL to redirect to, and the sealed flow state for a short-lived cookie. */
export async function beginHrg(next = '/', portalHost = null, bind = null) {
  if (!hrgEnabled()) throw err(409, 'hrg_not_configured', 'Sign in with HR Group is not set up yet.');
  const e = env(), d = await discover();
  const state = b64url(crypto.randomBytes(24)), nonce = b64url(crypto.randomBytes(24)), verifier = b64url(crypto.randomBytes(48));
  const challenge = b64url(crypto.createHash('sha256').update(verifier).digest());
  const u = new URL(d.authorization_endpoint);
  for (const [k, v] of Object.entries({ response_type: 'code', client_id: e.clientId, redirect_uri: e.redirectUri, scope: SCOPE(),
    state, nonce, code_challenge: challenge, code_challenge_method: 'S256' })) u.searchParams.set(k, v);
  const safeNext = safeLocalPath(next);
  // bind: hash of a random cookie set on the portal host, so the session
  // hand-over only works in the browser that started this sign-in.
  return { url: u.toString(), flow: encrypt(JSON.stringify({ state, nonce, verifier, next: safeNext, host: portalHost || null, bind: portalHost && /^[0-9a-f]{64}$/.test(String(bind || '')) ? String(bind) : null, at: Date.now() })) };
}

function decodeJwtPayload(jwt) {
  const p = String(jwt || '').split('.');
  if (p.length !== 3) throw err(502, 'hrg_bad_token', 'HR Group sign-in returned an unreadable ID token.');
  try { return JSON.parse(Buffer.from(p[1], 'base64url').toString('utf8')); }
  catch { throw err(502, 'hrg_bad_token', 'HR Group sign-in returned an unreadable ID token.'); }
}
const pick = (obj, path) => String(path).split('.').reduce((o, k) => (o == null ? undefined : o[k]), obj);

/** Where a failed sign-in should land: back on the page it started from. */
/** The portal host (e.g. sm.hrgroup.id) a sign-in started on, if any. */
export function flowHost(sealed) {
  try { return JSON.parse(decrypt(sealed)).host || null; } catch { return null; }
}
export function flowNext(sealed) {
  try { return safeLocalPath(JSON.parse(decrypt(sealed)).next); } catch { return '/'; }
}

/** Completes the code flow and returns the linked LRMsmm user plus where to go next. */
export async function finishHrg({ code, state, error, error_description }, sealedFlow) {
  if (error) throw err(401, 'hrg_denied', `HR Group sign-in was cancelled or refused (${String(error_description || error).slice(0, 200)}).`);
  let flow;
  try { flow = JSON.parse(decrypt(String(sealedFlow || ''))); } catch { flow = null; }
  if (!flow || !state || flow.state !== state || Date.now() - flow.at > 30 * 60_000) throw err(400, 'hrg_state', 'The sign-in link expired or was opened in another browser. Press Sign in with HR Group again.');
  const e = env(), d = await discover();
  let r;
  try {
    r = await fetch(d.token_endpoint, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({ grant_type: 'authorization_code', code: String(code || ''), redirect_uri: e.redirectUri, client_id: e.clientId,
        client_secret: secret(), code_verifier: flow.verifier }), signal: AbortSignal.timeout(15000) });
  } catch { throw err(502, 'hrg_unavailable', 'HR Group sign-in could not be reached. Try again shortly.'); }
  const tok = await r.json().catch(() => ({}));
  if (!r.ok || !tok.id_token) throw err(401, 'hrg_rejected', `HR Group sign-in refused the code (${String(tok.error_description || tok.error || `HTTP ${r.status}`).slice(0, 200)}).`);
  // The ID token came straight from the token endpoint over TLS with client
  // authentication, so its claims are checked rather than its signature
  // (OpenID Connect Core 3.1.3.7).
  const id = decodeJwtPayload(tok.id_token);
  const aud = Array.isArray(id.aud) ? id.aud : [id.aud];
  if (id.iss !== d.issuer || !aud.includes(e.clientId) || !(Number(id.exp) * 1000 > Date.now()) || id.nonce !== flow.nonce) {
    throw err(401, 'hrg_bad_token', 'HR Group sign-in returned a token for another app or an old session. Try again.');
  }
  let info = {};
  if (d.userinfo_endpoint && tok.access_token) {
    const u = await fetch(d.userinfo_endpoint, { headers: { Authorization: `Bearer ${tok.access_token}` }, signal: AbortSignal.timeout(10000) }).catch(() => null);
    if (u?.ok) info = await u.json().catch(() => ({}));
    if (info.sub && info.sub !== id.sub) info = {};
  }
  const c = { ...id, ...info }, names = claimNames();
  if (!c.email || c.email_verified === false) throw err(403, 'hrg_no_email', 'Your HR Group account has no verified email. Contact HR.');
  const hrdId = pick(c, names.hrd_id);
  const branch = pick(c, names.branch);
  // Primary brand first (staff hold one brand), then every brand name HR Group
  // lists; codes are only a fallback when no name is sent.
  const brandNames = [c.brand_names].flat().filter((x) => x != null && x !== '');
  let unit = pick(c, names.unit);
  if (unit != null && typeof unit !== 'object' && brandNames.length && !brandNames.map(String).includes(String(unit))) {
    // primary_brand may be a code: put the matching name first when codes line up.
    const i = [c.brand_codes].flat().map(String).indexOf(String(unit));
    if (i >= 0 && brandNames[i]) unit = brandNames[i];
  }
  const unitList = [unit, ...brandNames].filter((x) => x != null && x !== '');
  const user = linkHrdUser({
    id: hrdId != null && String(hrdId).trim() !== '' ? String(hrdId) : null,
    email: c.email,
    emailVerified: c.email_verified === true || c.email_verified === 'true',
    name: c.name || [c.given_name, c.family_name].filter(Boolean).join(' ') || c.preferred_username,
    role: pick(c, names.role),
    branch: typeof branch === 'object' && branch ? branch : { name: branch },
    unit: typeof unit === 'object' && unit && !Array.isArray(unit) ? unit.name : (Array.isArray(unit) ? null : unit),
    units: unitList,
    active: c.active,
  });
  // Owner from HR Group: the LRMsmm role "owner" in the configured role claim or
  // in this client's Keycloak roles promotes the person. Sign-in never demotes
  // anyone, so an Owner cannot be locked out by an SSO change; Owners change
  // roles in Team & Access.
  const roles = [pick(c, names.role), c.resource_access?.[e.clientId]?.roles].flat().filter((r) => typeof r === 'string').map((r) => r.trim().toLowerCase());
  // The HR Group superadmin is always an Owner here: the only person who sees
  // every brand. HRG_OWNER_EMAILS can name others; the email must be verified.
  const ownerEmails = String(process.env.HRG_OWNER_EMAILS ?? 'superadmin@hrgroup.id').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
  if ((roles.includes('owner') || ownerEmails.includes(String(c.email).trim().toLowerCase())) && user.role !== 'owner') {
    run("UPDATE users SET role='owner' WHERE id=?", user.id);
    audit({ user, via: 'sso' }, 'user.role_from_sso', 'user', user.id, { email: user.email, role: 'owner' });
    user.role = 'owner';
  }
  return { user, next: safeLocalPath(flow.next), host: flow.host || null, bind: flow.bind || null, idToken: tok.id_token };
}
