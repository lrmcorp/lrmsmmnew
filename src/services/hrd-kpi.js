// Fast-reply KPI for HRD (hrd.hrgroup.id). HRD pulls each staff member's reply
// points for a payroll period from LRMsmm, signed the same way HRD already
// signs its Time Tracking requests:
//   X-HRG-Timestamp: unix seconds
//   X-HRG-Signature: hex HMAC-SHA256 of "{timestamp}.{path?query}" with a shared secret
// The secret is created by an Owner in API & AI, stored encrypted, and shown
// once so it can be put in HRD's server settings.
import crypto from 'node:crypto';
import { all, kvGet, kvSet, run } from '../db.js';
import { err, encrypt, decrypt } from '../util.js';
import { KPI_TIERS, kpiPoints } from './reply-log.js';
import { storyCounts, STORY_TARGET_PER_DAY } from './admin-story.js';

const SECRET = 'hrd-kpi:secret', META = 'hrd-kpi:meta';
const MAX_SKEW = 300; // seconds
const MAX_POINTS = KPI_TIERS[0].points;

function secret() {
  const v = kvGet(SECRET);
  if (v) { try { return decrypt(v); } catch { /* unreadable: treat as unset */ } }
  return process.env.HRD_KPI_SECRET || '';
}
const meta = () => { try { return JSON.parse(kvGet(META) || '{}'); } catch { return {}; } };

export function hrdKpiInfo() {
  const s = secret(), m = meta();
  return { configured: !!s, secret_last4: s ? s.slice(-4) : null, created_at: m.created_at || null, last_pull_at: m.last_pull_at || null, last_pull_range: m.last_pull_range || null, path: '/integrations/hrd/reply-kpi' };
}

/** Creates a new shared secret and returns it once. */
export function rotateHrdKpiSecret() {
  const s = 'hrgkpi_' + crypto.randomBytes(24).toString('hex');
  kvSet(SECRET, encrypt(s));
  kvSet(META, JSON.stringify({ ...meta(), created_at: new Date().toISOString() }));
  return { ...hrdKpiInfo(), secret: s };
}
export function clearHrdKpiSecret() {
  run('DELETE FROM kv WHERE k=?', SECRET);
  return hrdKpiInfo();
}

/** Throws unless the request carries a fresh, valid HRD signature. */
export function verifyHrdSignature(req) {
  const s = secret();
  if (!s) throw err(503, 'hrd_kpi_not_configured', 'The HRD KPI link is not set up. An Owner creates the shared secret in LRMsmm API & AI.');
  const ts = String(req.get('X-HRG-Timestamp') || ''), sig = String(req.get('X-HRG-Signature') || '').toLowerCase();
  if (!/^\d{9,11}$/.test(ts) || !/^[0-9a-f]{64}$/.test(sig)) throw err(401, 'invalid_signature', 'Missing or malformed X-HRG-Timestamp / X-HRG-Signature.');
  if (Math.abs(Date.now() / 1000 - Number(ts)) > MAX_SKEW) throw err(401, 'stale_signature', 'The signature timestamp is more than 5 minutes off. Check the server clock.');
  const want = crypto.createHmac('sha256', s).update(`${ts}.${req.originalUrl}`).digest('hex');
  if (!crypto.timingSafeEqual(Buffer.from(want), Buffer.from(sig))) throw err(401, 'invalid_signature', 'The signature does not match.');
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
// Payroll dates are WIB calendar days.
const wibStart = (d) => new Date(`${d}T00:00:00+07:00`);

/**
 * Per-staff fast-reply KPI for fromDate..toDate (inclusive, WIB).
 * score = average points per scored reply × 10, so 0–100 like HRD's other parts.
 */
export function replyKpi({ fromDate, toDate } = {}) {
  if (!DAY.test(String(fromDate || '')) || !DAY.test(String(toDate || ''))) throw err(400, 'validation_failed', 'fromDate and toDate are required as YYYY-MM-DD.');
  const from = wibStart(fromDate), to = new Date(wibStart(toDate).getTime() + 86400000);
  if (!(to > from) || to - from > 62 * 86400000) throw err(400, 'validation_failed', 'The range must be 1–62 days with fromDate on or before toDate.');
  const rows = all(`SELECT r.user_id, r.user_name, r.user_branch, r.response_seconds, u.hrd_user_id, u.email, u.name AS current_name, u.branch AS current_branch
    FROM reply_log r LEFT JOIN users u ON u.id=r.user_id
    WHERE r.replied_at >= ? AND r.replied_at < ? AND r.user_id IS NOT NULL`, from.toISOString(), to.toISOString());
  const by = new Map();
  for (const r of rows) {
    const e = by.get(r.user_id) || { hris_user_id: r.hrd_user_id ? Number(r.hrd_user_id) : null, email: r.email ? String(r.email).toLowerCase() : null, name: r.current_name || r.user_name, branch: r.current_branch || r.user_branch || null, replies: 0, scored_replies: 0, kpi_points: 0, within_5_minutes: 0, times: [] };
    e.replies++;
    if (r.response_seconds != null) {
      const p = kpiPoints(r.response_seconds);
      e.scored_replies++; e.kpi_points += p; e.times.push(r.response_seconds);
      if (p === MAX_POINTS) e.within_5_minutes++;
    }
    by.set(r.user_id, e);
  }
  // Story target (2026-12-29): every Admin posts 2 Stories a day (instructor
  // session recordings). Days are counted up to today; more than 2 on one day
  // does not make up for a missed day.
  const todayWib = new Date(Date.now() + 7 * 3600e3).toISOString().slice(0, 10);
  const lastDay = toDate < todayWib ? toDate : todayWib;
  const days = lastDay < fromDate ? 0 : Math.round((wibStart(lastDay) - from) / 86400000) + 1;
  const stories = storyCounts(from.toISOString(), to.toISOString());
  const admins = all("SELECT id, hrd_user_id, email, name, branch FROM users WHERE role='chat_admin'");
  for (const u of admins) if (!by.has(u.id)) by.set(u.id, { hris_user_id: u.hrd_user_id ? Number(u.hrd_user_id) : null, email: u.email ? String(u.email).toLowerCase() : null, name: u.name, branch: u.branch, replies: 0, scored_replies: 0, kpi_points: 0, within_5_minutes: 0, times: [] });
  for (const uid of Object.keys(stories)) if (!by.has(uid)) {
    const u = all('SELECT hrd_user_id, email, name, branch FROM users WHERE id=?', uid)[0];
    if (u) by.set(uid, { hris_user_id: u.hrd_user_id ? Number(u.hrd_user_id) : null, email: u.email ? String(u.email).toLowerCase() : null, name: u.name, branch: u.branch, replies: 0, scored_replies: 0, kpi_points: 0, within_5_minutes: 0, times: [] });
  }
  const adminIds = new Set(admins.map((a) => a.id));
  for (const [uid, e] of by) {
    const st = stories[uid];
    const target = adminIds.has(uid) ? days * STORY_TARGET_PER_DAY : 0;
    e.stories_published = st?.stories || 0;
    e.story_days_met = st ? Object.values(st.days).filter((n) => n >= STORY_TARGET_PER_DAY).length : 0;
    e.story_target = target;
    e.story_score = target ? Math.round(Math.min(1, (st?.counted || 0) / target) * 1000) / 10 : null;
  }
  const employees = [...by.values()].map(({ times, ...e }) => {
    const s = [...times].sort((a, b) => a - b), m = Math.floor(s.length / 2);
    return { ...e,
      median_response_seconds: s.length ? (s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2)) : null,
      score: e.scored_replies ? Math.round(e.kpi_points / e.scored_replies / MAX_POINTS * 1000) / 10 : null };
  }).sort((a, b) => b.kpi_points - a.kpi_points || (a.median_response_seconds ?? 1e12) - (b.median_response_seconds ?? 1e12));
  // Rank by points: the fastest, most active responders come first.
  employees.forEach((e, i) => { e.rank = i + 1; });
  return { fromDate, toDate, timezone: 'Asia/Jakarta', story_target_per_day: STORY_TARGET_PER_DAY, story_days: days, tiers: KPI_TIERS.map(({ maxSeconds, points }) => ({ max_seconds: maxSeconds, points })), employees };
}

export function notePull(fromDate, toDate) {
  kvSet(META, JSON.stringify({ ...meta(), last_pull_at: new Date().toISOString(), last_pull_range: `${fromDate}..${toDate}` }));
}
