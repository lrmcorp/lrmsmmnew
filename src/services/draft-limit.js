// Active-draft limit. "Active" means queued, running, waiting for concept
// approval or waiting for review: failed, cancelled, planned and approved
// drafts never count. The limit is per account, so one long campaign on one
// account no longer blocks every other account, with a higher ceiling per user.
import { all } from '../db.js';
import { err, parseJSON } from '../util.js';

export const PER_ACCOUNT_LIMIT = 40;
export const PER_USER_LIMIT = 200;
const ACTIVE = "('queued','running','concept_review','review')";

/** Throw generator_limit when adding `adding` drafts to each of these accounts would pass a limit. */
export function assertDraftCapacity(user, accountIds, adding = 1, totalAdding = null) {
  const ids = [...new Set((accountIds || []).filter(Boolean))];
  const rows = all(`SELECT targets FROM generator_runs WHERE user_id=? AND status IN ${ACTIVE}`, user.id);
  if (rows.length + (totalAdding ?? adding * Math.max(1, ids.length)) > PER_USER_LIMIT) {
    throw err(409, 'generator_limit', `You have ${rows.length} active drafts; the limit is ${PER_USER_LIMIT} across all accounts. Approve, cancel or delete some first. Failed drafts do not count.`);
  }
  for (const aid of ids) {
    const n = rows.filter((r) => parseJSON(r.targets, []).some((t) => t.account_id === aid)).length;
    if (n + adding > PER_ACCOUNT_LIMIT) {
      throw err(409, 'generator_limit', `This account has ${n} active drafts; adding ${adding} would pass the limit of ${PER_ACCOUNT_LIMIT} per account. Approve, cancel or delete some first. Failed drafts do not count.`, { account_id: aid, active: n, adding });
    }
  }
}
