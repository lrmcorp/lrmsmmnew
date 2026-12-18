// Brand access: each Instagram/Threads account can belong to one brand, and
// staff signing in with HR Group automatically get the accounts of their own
// brand/unit. Brand names are compared through one canonical label so that
// "SUNRISE PADEL", "Sunrise Padel" and "padel" all mean the same brand.
import { all, one, run, tx } from '../db.js';
import { err } from '../util.js';

const KNOWN = [[/daily\s*dose/i, 'Daily Dose'], [/limitless/i, 'Limitless'], [/padel/i, 'Sunrise Padel']];
export const KNOWN_BRANDS = KNOWN.map(([, label]) => label);

/** Canonical brand label, or null for an empty value. */
export function brandLabel(value) {
  const text = String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (!text) return null;
  return KNOWN.find(([re]) => re.test(text))?.[1] || text;
}
const key = (label) => label.toLowerCase();

/**
 * Units from an SSO/HRD claim. The format is not fixed yet, so accept a string,
 * a comma/semicolon list, an array, or objects with name/code/label.
 */
export function unitsFrom(...values) {
  const out = new Map();
  const add = (v) => {
    if (v == null || v === '') return;
    if (Array.isArray(v)) return v.forEach(add);
    if (typeof v === 'object') return add(v.name ?? v.label ?? v.code ?? v.unit ?? null);
    for (const part of String(v).split(/[,;|]/)) {
      const label = brandLabel(part);
      if (label) out.set(key(label), label);
    }
  };
  values.forEach(add);
  return [...out.values()].slice(0, 20);
}

export function userUnits(user) {
  try { return JSON.parse(user?.hrd_units || '[]').filter((x) => typeof x === 'string'); } catch { return []; }
}

/** Accounts a user gets from their brand/unit, before the Owner's exclusions. */
export function brandAccountIds(user) {
  // Staff hold one brand: only the first unit HR Group sends counts. Several
  // brands at once are for the superadmin, who is an Owner and sees everything.
  const units = userUnits(user).slice(0, 1).map(key);
  if (!units.length) return [];
  return all(`SELECT id, brand FROM accounts WHERE brand IS NOT NULL AND status != 'disconnected'`)
    .filter((a) => units.includes(key(a.brand))).map((a) => a.id);
}
export function deniedAccounts(userId) {
  return all('SELECT account_id FROM user_account_denies WHERE user_id=?', userId).map((r) => r.account_id);
}
export function setDenied(userId, accountIds) {
  if (!Array.isArray(accountIds) || accountIds.some((a) => typeof a !== 'string' || !one('SELECT 1 FROM accounts WHERE id=?', a))) {
    throw err(400, 'validation_failed', 'excluded_account_ids must be a list of valid accounts.');
  }
  tx(() => {
    run('DELETE FROM user_account_denies WHERE user_id=?', userId);
    for (const a of new Set(accountIds)) run('INSERT INTO user_account_denies(user_id,account_id) VALUES(?,?)', userId, a);
  });
}
export function setAccountBrand(accountId, value) {
  if (!one('SELECT 1 FROM accounts WHERE id=?', accountId)) throw err(404, 'not_found', 'Account not found.');
  if (value != null && typeof value !== 'string') throw err(400, 'validation_failed', 'brand must be text or null.');
  const label = brandLabel(value);
  run('UPDATE accounts SET brand=? WHERE id=?', label, accountId);
  return label;
}
/** Brands in use plus the known ones, for pickers. */
export function brandList() {
  const used = all('SELECT DISTINCT brand FROM accounts WHERE brand IS NOT NULL').map((r) => r.brand);
  return unitsFrom(KNOWN_BRANDS, used);
}
