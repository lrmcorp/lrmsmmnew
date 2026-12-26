// Background jobs, run in-process. Single instance only (SQLite).
import { kvGet, kvSet } from './db.js';
import { config } from './config.js';
import { runPublisherTick, refreshMissingPermalinks } from './services/publisher.js';
import { syncAllComments, syncRecentComments, syncInsights } from './services/engagement.js';
import { refreshExpiringTokens, refreshAllProfiles, subscribePendingWebhooks } from './services/accounts.js';
import { gcMedia, purgePublishedMedia } from './services/media.js';
import { syncAllFolders } from './services/gdrive.js';
import { runGeneratorTick, expireDrafts } from './services/generator.js';
import { syncAllMessages } from './services/messages.js';
import { runVideoTick, cleanWorkDirs } from './services/video-editor/jobs.js';

const JOBS = [
  { name: 'generator_draft_expiry', everyMs: 15 * 60_000, fn: expireDrafts },
  // Google Drive folders: new, replaced and removed files show up without importing.
  { name: 'drive_sync', everyMs: config.gdrive.syncEveryMs, fn: syncAllFolders },
  { name: 'permalinks', everyMs: 5 * 60_000, fn: refreshMissingPermalinks },
  { name: 'profiles', everyMs: 6 * 3600_000, fn: refreshAllProfiles },
  // Polling replaces webhooks while the Meta app cannot go Live: new DMs and
  // comments are fetched every minute (cheap calls), with a full comment
  // sweep every 10 minutes.
  { name: 'comments', everyMs: 10 * 60_000, fn: syncAllComments },
  { name: 'comments_recent', everyMs: 60_000, fn: syncRecentComments },
  { name: 'messages', everyMs: 60_000, fn: syncAllMessages },
  { name: 'webhook_subscriptions', everyMs: 30 * 60_000, fn: subscribePendingWebhooks },
  { name: 'insights', everyMs: 6 * 3600_000, fn: syncInsights },
  { name: 'tokens', everyMs: 12 * 3600_000, fn: refreshExpiringTokens },
  { name: 'media_gc', everyMs: 6 * 3600_000, fn: gcMedia },
];
const busy = new Set();

async function runJob(j) {
  if (busy.has(j.name)) return;
  busy.add(j.name);
  try { await j.fn(); kvSet(`job:${j.name}`, Date.now()); }
  catch (e) { console.error(`[job:${j.name}]`, e); }
  finally { busy.delete(j.name); }
}

export async function runJobNow(name) {
  const j = JOBS.find((x) => x.name === name);
  if (j) await runJob(j);
}

export function startWorker() {
  if (config.disableWorker) { console.log('[worker] disabled'); return; }
  // A render interrupted by a restart left its scratch files behind.
  try { cleanWorkDirs(); } catch { /* nothing to clean */ }
  const tick = async () => {
    try { runGeneratorTick(); } catch { console.error('[generator] background tick failed'); }
    try { runVideoTick(); } catch (e) { console.error('[video-editor] tick failed', e?.message); }
    try { await runPublisherTick(); purgePublishedMedia(); } catch (e) { console.error('[publisher]', e); }
    for (const j of JOBS) {
      const last = Number(kvGet(`job:${j.name}`) || 0);
      if (Date.now() - last >= j.everyMs) runJob(j);
    }
  };
  setInterval(tick, config.workerIntervalMs).unref();
  setTimeout(tick, 1000).unref();
  console.log(`[worker] started (every ${config.workerIntervalMs / 1000}s)`);
}
