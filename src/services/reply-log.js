// Audit trail of replies sent from LRMsmm, with response time.
import { all, one, run, id, now } from '../db.js';
import { err } from '../util.js';
import { scopeSql } from './scope.js';

// Fast-reply KPI (owner's request, 2026-12-17): only the reply that ends a
// customer's wait scores, by how fast it came. Follow-ups score nothing.
export const KPI_TIERS = [
  { maxSeconds: 5 * 60, points: 10, label: 'within 5 minutes' },
  { maxSeconds: 15 * 60, points: 7, label: 'within 15 minutes' },
  { maxSeconds: 60 * 60, points: 4, label: 'within 1 hour' },
  { maxSeconds: 4 * 3600, points: 2, label: 'within 4 hours' },
  { maxSeconds: 24 * 3600, points: 1, label: 'within 24 hours' },
];
export const kpiPoints = (seconds) => seconds == null ? 0 : (KPI_TIERS.find((t) => seconds <= t.maxSeconds)?.points ?? 0);

export function logReply({ kind, accountId, user, customer, sourceId, inboundAt, text, aiDraft = false, channel = 'api' }) {
  const repliedAt = now();
  // KPI points are for a person answering in the dashboard. A reply sent by an
  // AI connector (MCP) or an API key is logged without a response time.
  const scored = channel === 'dashboard';
  const seconds = inboundAt && scored ? Math.max(0, Math.round((Date.parse(repliedAt) - Date.parse(inboundAt)) / 1000)) : null;
  run('INSERT INTO reply_log(id,kind,account_id,user_id,user_name,user_branch,customer,source_id,inbound_at,replied_at,response_seconds,text,ai_draft,channel) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    id('rl'), kind, accountId, user?.id || null, user?.name || user?.email || null, user?.branch || null, customer || null, sourceId || null, inboundAt || null, repliedAt, Number.isFinite(seconds) ? seconds : null, String(text || '').slice(0, 2000), aiDraft ? 1 : 0, ['dashboard', 'mcp', 'api'].includes(channel) ? channel : 'api');
}

const median = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); const m = Math.floor(s.length / 2); return s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2); };

/** Replies in scope, newest first, with a per-staff summary. */
export function listReplies(user, { account_id, user_id, kind, from, to, limit = 200 } = {}) {
  const [w, p] = scopeSql(user, 'r.account_id');
  const where = [w], params = [...p];
  if (account_id) { where.push('r.account_id=?'); params.push(account_id); }
  if (user_id) { where.push('r.user_id=?'); params.push(user_id); }
  if (kind) { if (!['dm', 'comment'].includes(kind)) throw err(400, 'validation_failed', 'kind must be dm or comment.'); where.push('r.kind=?'); params.push(kind); }
  if (from) { where.push('r.replied_at >= ?'); params.push(new Date(from).toISOString()); }
  if (to) { where.push('r.replied_at < ?'); params.push(new Date(to).toISOString()); }
  const rows = all(`SELECT r.*, a.username AS account_username FROM reply_log r LEFT JOIN accounts a ON a.id=r.account_id
    WHERE ${where.join(' AND ')} ORDER BY r.replied_at DESC LIMIT ?`, ...params, Math.min(Math.max(Number(limit) || 200, 1), 1000));
  const byStaff = new Map();
  for (const r of rows) {
    const k = r.user_id || r.user_name || '?';
    const s = byStaff.get(k) || { user_id: r.user_id, name: r.user_name, branch: r.user_branch, replies: 0, times: [], points: 0, scored: 0 };
    s.replies++; if (r.response_seconds != null) { s.times.push(r.response_seconds); s.scored++; s.points += kpiPoints(r.response_seconds); }
    byStaff.set(k, s);
  }
  return {
    data: rows.map((r) => ({ id: r.id, kind: r.kind, account_id: r.account_id, account_username: r.account_username, user_id: r.user_id, user_name: r.user_name, branch: r.user_branch, customer: r.customer, inbound_at: r.inbound_at, replied_at: r.replied_at, response_seconds: r.response_seconds, kpi_points: kpiPoints(r.response_seconds), text: r.text, ai_draft: !!r.ai_draft })),
    summary: [...byStaff.values()].map((s) => ({ user_id: s.user_id, name: s.name, branch: s.branch, replies: s.replies, scored_replies: s.scored, kpi_points: s.points, median_response_seconds: median(s.times), average_response_seconds: s.times.length ? Math.round(s.times.reduce((a, b) => a + b, 0) / s.times.length) : null })).sort((a, b) => b.kpi_points - a.kpi_points || b.replies - a.replies),
    kpi_tiers: KPI_TIERS,
  };
}

export const lastReplyFor = (sourceId) => one('SELECT * FROM reply_log WHERE source_id=? ORDER BY replied_at DESC LIMIT 1', sourceId);
