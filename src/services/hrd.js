// Sign in with HRD (hrd.hrgroup.id). LRMsmm passes the employee's credentials to
// the HRD Sanctum API once, reads the profile, and revokes the token at once.
// Neither the password nor the HRD token is stored. HRD stays the source of
// truth for who is active; LRMsmm decides what they may do here.
import { config } from '../config.js';
import { one, run, id } from '../db.js';
import { err } from '../util.js';
import { unitsFrom } from './brands.js';

const DEVICE = 'LRMsmm';
// Business units, detected from the HRD branch, unit or entity name.
const UNITS = [[/daily\s*dose/i, 'Daily Dose'], [/limitless/i, 'Limitless'], [/padel/i, 'Padel']];
export function unitOf(profile) {
  const text = [profile?.branch?.name, profile?.branch?.code, profile?.unit, profile?.entity_name, profile?.position?.name]
    .filter(Boolean).map(String).join(' ');
  return UNITS.find(([re]) => re.test(text))?.[1] || null;
}

export const hrdEnabled = () => !!config.hrd.apiBase;

async function call(method, path, { body, token } = {}) {
  let r;
  try {
    r = await fetch(config.hrd.apiBase + path, {
      method,
      headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15000),
    });
  } catch {
    throw err(502, 'hrd_unavailable', 'HRD could not be reached. Try again shortly, or sign in with your LRMsmm password.');
  }
  const json = await r.json().catch(() => ({}));
  return { status: r.status, json };
}

/** Verify HRD credentials and return the HRD profile. Throws invalid_credentials. */
export async function hrdProfile(login, password) {
  login = String(login || '').trim();
  if (!login || !password) throw err(401, 'invalid_credentials', 'Incorrect email or password.');
  const res = await call('POST', '/auth/login', { body: { login, password, device_name: DEVICE } });
  if (res.status === 429) throw err(429, 'rate_limited', 'Too many sign-in attempts at HRD. Wait a minute and try again.');
  if (res.status === 403) throw err(403, 'hrd_inactive', 'Your HRD account is inactive. Contact HR.');
  const token = res.json?.data?.token;
  if (res.status >= 400 || !token) throw err(401, 'invalid_credentials', 'Incorrect email or password.');
  try {
    const me = await call('GET', '/auth/me', { token });
    const user = me.json?.data?.user || res.json?.data?.user;
    if (!user?.id || !user?.email) throw err(502, 'hrd_unavailable', 'HRD did not return your profile. Try again shortly.');
    if (user.active === false) throw err(403, 'hrd_inactive', 'Your HRD account is inactive. Contact HR.');
    return user;
  } finally {
    await call('POST', '/auth/logout', { token }).catch(() => {}); // never keep an HRD token
  }
}

/**
 * Find or create the LRMsmm user for an HRD profile. A new person becomes a
 * chat Admin with no accounts: they see nothing until an Owner assigns accounts.
 * Existing LRMsmm roles are never changed by HRD.
 */
export function linkHrdUser(profile) {
  if (String(profile.role || '').toLowerCase() === 'candidate') throw err(403, 'hrd_not_allowed', 'Candidate accounts cannot sign in to LRMsmm.');
  if (profile.active === false) throw err(403, 'hrd_inactive', 'Your HRD account is inactive. Contact HR.');
  const email = String(profile.email).trim().toLowerCase();
  const hrdId = profile.id != null && String(profile.id).trim() !== '' ? String(profile.id) : null;
  let u = hrdId && one('SELECT * FROM users WHERE hrd_user_id=?', hrdId);
  if (!u) {
    const byEmail = one('SELECT * FROM users WHERE email=?', email);
    if (byEmail) {
      // An email match only links an account that is not linked yet, and never
      // re-points one already linked to another HRD person. An Owner is only
      // linked when the identity provider says the email is verified.
      if (byEmail.hrd_user_id && hrdId && String(byEmail.hrd_user_id) !== hrdId) {
        throw err(409, 'hrd_link_conflict', 'This email already belongs to another HR account in LRMsmm. Ask an Owner to check it in Team & Access.');
      }
      if (byEmail.role === 'owner' && !byEmail.hrd_user_id && profile.emailVerified !== true) {
        throw err(403, 'hrd_link_unverified', 'This Owner account can only be linked to HR Group with a verified email. Sign in with your LRMsmm password, or ask HR to verify your email.');
      }
      u = byEmail;
    }
  }
  if (!u) {
    const uid = id('u');
    run("INSERT INTO users(id,email,name,password_hash,role) VALUES(?,?,?,'!hrd','chat_admin')", uid, email, String(profile.name || '').slice(0, 100) || null);
    u = one('SELECT * FROM users WHERE id=?', uid);
  }
  const unit = unitOf(profile);
  // Brand/unit access follows the latest sign-in: a unit removed in HR Group
  // removes the brand's accounts here too (manual grants are kept).
  const units = unitsFrom(profile.units, profile.unit, unit);
  run(`UPDATE users SET hrd_user_id=COALESCE(?, hrd_user_id), hrd_synced_at=?, name=COALESCE(NULLIF(name,''),?), branch=COALESCE(?, branch), hrd_units=? WHERE id=?`,
    hrdId, new Date().toISOString(), String(profile.name || '').slice(0, 100) || null, unit, JSON.stringify(units), u.id);
  return one('SELECT * FROM users WHERE id=?', u.id);
}

export async function hrdLogin(login, password) {
  return linkHrdUser(await hrdProfile(login, password));
}
