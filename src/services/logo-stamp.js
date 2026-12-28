// Per-account logo stamp: whether the generator stamps the Brand Kit logo on
// finished images, in which corner, and how wide. Stored as JSON on
// accounts.logo_stamp. The logo itself always comes from the account's current
// Brand Kit, never from a copy saved in an older draft.
import { one, run, all } from '../db.js';
import { err, parseJSON } from '../util.js';
import { assertAccount } from './scope.js';
import * as media from './media.js';

export const STAMP_POSITIONS = ['auto', 'top-left', 'top-center', 'top-right', 'bottom-left', 'bottom-center', 'bottom-right'];
export const STAMP_DEFAULT = { enabled: true, position: 'auto', width_pct: null };

export function getStamp(aid) {
  const row = one('SELECT logo_stamp FROM accounts WHERE id=?', aid);
  return { ...STAMP_DEFAULT, ...parseJSON(row?.logo_stamp, {}) };
}

export function saveStamp(user, aid, body = {}) {
  assertAccount(user, aid);
  const next = { ...getStamp(aid) };
  if (body.enabled !== undefined) {
    if (typeof body.enabled !== 'boolean') throw err(400, 'validation_failed', 'enabled must be true or false.');
    next.enabled = body.enabled;
  }
  if (body.position !== undefined) {
    if (!STAMP_POSITIONS.includes(body.position)) throw err(400, 'validation_failed', `position must be one of ${STAMP_POSITIONS.join(', ')}.`);
    next.position = body.position;
  }
  if (body.width_pct !== undefined) {
    const v = body.width_pct === null || body.width_pct === '' ? null : Number(body.width_pct);
    if (v !== null && !(Number.isFinite(v) && v >= 4 && v <= 30)) throw err(400, 'validation_failed', 'width_pct must be between 4 and 30, or empty for automatic.');
    next.width_pct = v === null ? null : Math.round(v * 10) / 10;
  }
  run('UPDATE accounts SET logo_stamp=? WHERE id=?', JSON.stringify(next), aid);
  return next;
}

/** Image logos in the account's Brand Kit right now, in Brand Kit order. */
export function brandLogoMediaIds(aid) {
  return all("SELECT media_id FROM account_brand_assets WHERE account_id=? AND category='logo' ORDER BY created_at,id", aid)
    .map((a) => a.media_id).filter((mid) => { try { return media.getMedia(mid).kind === 'image'; } catch { return false; } });
}
