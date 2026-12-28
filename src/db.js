import { DatabaseSync } from 'node:sqlite';
import crypto from 'node:crypto';
import { config } from './config.js';

export const db = new DatabaseSync(config.dbFile);
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE NOT NULL,
  name TEXT,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'rep',            -- owner | rep | chat_admin
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS sessions (
  id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  ip TEXT, user_agent TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS api_keys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  prefix TEXT NOT NULL,
  key_hash TEXT UNIQUE NOT NULL,
  scope TEXT NOT NULL,                          -- read | write
  last_used_at TEXT, revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS oauth_clients (
  client_id TEXT PRIMARY KEY,
  name TEXT,
  redirect_uris TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS oauth_codes (
  code_hash TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  redirect_uri TEXT NOT NULL,
  scope TEXT NOT NULL,
  code_challenge TEXT NOT NULL,
  resource TEXT,
  expires_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS oauth_tokens (
  id TEXT PRIMARY KEY,
  client_id TEXT NOT NULL,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  scope TEXT NOT NULL,
  access_hash TEXT UNIQUE NOT NULL,
  refresh_hash TEXT UNIQUE,
  access_expires_at TEXT NOT NULL,
  refresh_expires_at TEXT,
  last_used_at TEXT, revoked_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,                       -- instagram | threads | tiktok
  platform_user_id TEXT NOT NULL,
  username TEXT, name TEXT, avatar_url TEXT,
  token_enc TEXT NOT NULL,
  token_expires_at TEXT,
  token_issued_at TEXT,
  status TEXT NOT NULL DEFAULT 'active',        -- active | expired | disconnected
  last_error TEXT,
  followers_count INTEGER,
  connected_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(platform, platform_user_id)
);
CREATE TABLE IF NOT EXISTS media (
  id TEXT PRIMARY KEY,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  kind TEXT NOT NULL,                           -- image | video
  mime TEXT NOT NULL,
  path TEXT,
  public_token TEXT UNIQUE NOT NULL,
  size_bytes INTEGER NOT NULL DEFAULT 0,
  width INTEGER, height INTEGER, duration_ms INTEGER,
  alt_text TEXT,
  original_name TEXT,
  in_library INTEGER NOT NULL DEFAULT 1,
  status TEXT NOT NULL DEFAULT 'ready',         -- uploading | ready
  part_size INTEGER, part_count INTEGER,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS posts (
  id TEXT PRIMARY KEY,
  created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
  content TEXT NOT NULL DEFAULT '',
  media_ids TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL,                         -- scheduled | publishing | published | partial | failed | cancelled
  scheduled_at TEXT,
  idempotency_key TEXT,
  request_hash TEXT,
  source TEXT NOT NULL DEFAULT 'dashboard',     -- dashboard | api | mcp
  removed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS posts_idem ON posts(created_by, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS posts_hash ON posts(request_hash, created_at);
CREATE TABLE IF NOT EXISTS post_targets (
  id TEXT PRIMARY KEY,
  post_id TEXT NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  content TEXT,                                 -- per-account override (NULL = shared)
  media_ids TEXT,                               -- per-account override (NULL = shared)
  options TEXT NOT NULL DEFAULT '{}',
  status TEXT NOT NULL DEFAULT 'pending',       -- pending | publishing | published | failed | cancelled
  run_at TEXT,                                  -- when the worker may pick it up
  attempts INTEGER NOT NULL DEFAULT 0,
  locked_at TEXT,
  container_id TEXT,
  platform_post_id TEXT,
  extra_post_ids TEXT,                          -- thread parts
  permalink TEXT,
  error_code TEXT, error_message TEXT,
  published_at TEXT
);
CREATE INDEX IF NOT EXISTS targets_due ON post_targets(status, run_at);
CREATE TABLE IF NOT EXISTS comments (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  target_id TEXT REFERENCES post_targets(id) ON DELETE SET NULL,
  platform TEXT NOT NULL,
  platform_comment_id TEXT NOT NULL,
  platform_media_id TEXT,
  parent_platform_id TEXT,
  username TEXT, avatar_url TEXT,
  text TEXT,
  commented_at TEXT,
  hidden INTEGER NOT NULL DEFAULT 0,
  reply_status TEXT NOT NULL DEFAULT 'unreplied', -- unreplied | replied | ignored
  from_self INTEGER NOT NULL DEFAULT 0,
  fetched_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(platform, platform_comment_id)
);
CREATE TABLE IF NOT EXISTS insights_daily (
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  metrics TEXT NOT NULL,
  PRIMARY KEY(account_id, date)
);
CREATE TABLE IF NOT EXISTS post_insights (
  target_id TEXT PRIMARY KEY REFERENCES post_targets(id) ON DELETE CASCADE,
  metrics TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT);
CREATE TABLE IF NOT EXISTS user_accounts (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  PRIMARY KEY(user_id, account_id)
);
CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id TEXT, user_email TEXT,
  via TEXT,                                     -- session | api_key | oauth | system
  action TEXT NOT NULL,
  target_type TEXT, target_id TEXT,
  details TEXT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE INDEX IF NOT EXISTS audit_at ON audit_log(at);
CREATE TABLE IF NOT EXISTS conversations (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  platform TEXT NOT NULL,
  platform_conversation_id TEXT NOT NULL,
  participant_id TEXT, participant_username TEXT, participant_name TEXT,
  last_message_at TEXT, last_message_text TEXT, last_direction TEXT,
  last_inbound_at TEXT,
  status TEXT NOT NULL DEFAULT 'open',          -- open | done
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE(account_id, platform_conversation_id)
);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  platform_message_id TEXT UNIQUE,
  direction TEXT NOT NULL,                      -- in | out
  text TEXT, attachments TEXT,
  sent_at TEXT NOT NULL,
  sent_by TEXT REFERENCES users(id) ON DELETE SET NULL
);
CREATE INDEX IF NOT EXISTS messages_conv ON messages(conversation_id, sent_at);

`);

// migrations
db.exec(`CREATE TABLE IF NOT EXISTS ai_drafts (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  oauth_token_id TEXT REFERENCES oauth_tokens(id) ON DELETE SET NULL,
  request_id TEXT NOT NULL, request_hash TEXT NOT NULL,
  content TEXT NOT NULL, media_ids TEXT NOT NULL, targets TEXT NOT NULL,
  scheduled_at TEXT, status TEXT NOT NULL DEFAULT 'pending', post_id TEXT,
  created_at TEXT NOT NULL, UNIQUE(user_id, request_id)
);`);
db.exec(`CREATE TABLE IF NOT EXISTS companies (
  id TEXT PRIMARY KEY, name TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE IF NOT EXISTS user_companies (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  company_id TEXT NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  PRIMARY KEY(user_id, company_id)
);`);
if (!db.prepare('PRAGMA table_info(accounts)').all().some(c => c.name === 'company_id')) {
  db.exec('ALTER TABLE accounts ADD COLUMN company_id TEXT REFERENCES companies(id) ON DELETE SET NULL');
}
db.exec('CREATE INDEX IF NOT EXISTS accounts_company ON accounts(company_id);');
db.exec("UPDATE users SET role='owner' WHERE role='admin'; UPDATE users SET role='rep' WHERE role='member';");
// Brand access (2026-12-18): accounts belong to a brand; HR Group staff get
// their brand's accounts automatically, minus per-person exclusions.
if (!db.prepare('PRAGMA table_info(accounts)').all().some(c => c.name === 'brand')) db.exec('ALTER TABLE accounts ADD COLUMN brand TEXT');
// TikTok (2026-12-25): access tokens last 2 hours and are refreshed with a
// rotating refresh token, so both are kept. token_expires_at holds the refresh
// token's expiry for TikTok, which is when a reconnect becomes necessary.
for (const [column, definition] of [['refresh_token_enc', 'TEXT'], ['access_expires_at', 'TEXT']]) {
  if (!db.prepare('PRAGMA table_info(accounts)').all().some(c => c.name === column)) db.exec(`ALTER TABLE accounts ADD COLUMN ${column} ${definition}`);
}
// Logo stamp settings per account (2026-12-28): enabled, position, width_pct.
if (!db.prepare('PRAGMA table_info(accounts)').all().some(c => c.name === 'logo_stamp')) db.exec('ALTER TABLE accounts ADD COLUMN logo_stamp TEXT');
if (!db.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'hrd_units')) db.exec('ALTER TABLE users ADD COLUMN hrd_units TEXT');
db.exec(`CREATE TABLE IF NOT EXISTS user_account_denies (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  PRIMARY KEY(user_id, account_id)
);`);

export const now = () => new Date().toISOString();
export const id = (prefix) => `${prefix}_${crypto.randomBytes(9).toString('base64url')}`;
export const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

export const one = (sql, ...p) => db.prepare(sql).get(...p);
export const all = (sql, ...p) => db.prepare(sql).all(...p);
export const run = (sql, ...p) => db.prepare(sql).run(...p);

export function tx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}

export const kvGet = (k) => one('SELECT v FROM kv WHERE k=?', k)?.v ?? null;
export const kvSet = (k, v) => run('INSERT INTO kv(k,v) VALUES(?,?) ON CONFLICT(k) DO UPDATE SET v=excluded.v', k, String(v));

// Sosmed Generator: private provider credentials and durable, bounded workflows.
db.exec(`CREATE TABLE IF NOT EXISTS generator_keys (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL, secret_enc TEXT NOT NULL, updated_at TEXT NOT NULL,
  PRIMARY KEY(user_id,provider)
);
CREATE TABLE IF NOT EXISTS generator_settings (
  user_id TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  agents TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS generator_runs (
  id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL, request_hash TEXT NOT NULL,
  brief TEXT NOT NULL, targets TEXT NOT NULL, slide_count INTEGER NOT NULL,
  agents TEXT NOT NULL, scheduled_at TEXT, status TEXT NOT NULL DEFAULT 'queued',
  steps TEXT NOT NULL DEFAULT '{}', media_ids TEXT NOT NULL DEFAULT '[]',
  caption TEXT NOT NULL DEFAULT '', error TEXT, draft_id TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE(user_id,request_id)
);`);

for (const [column, definition] of [['plan_id','TEXT'], ['title',"TEXT NOT NULL DEFAULT ''"], ['post_id','TEXT'], ['parent_id','TEXT']]) {
  if (!db.prepare('PRAGMA table_info(generator_runs)').all().some(c => c.name === column)) db.exec(`ALTER TABLE generator_runs ADD COLUMN ${column} ${definition}`);
}
db.exec(`CREATE TABLE IF NOT EXISTS generator_plans (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 request_id TEXT NOT NULL, request_hash TEXT NOT NULL, brief TEXT NOT NULL,
 start_date TEXT NOT NULL, end_date TEXT NOT NULL, content_count INTEGER NOT NULL,
 recommendation TEXT NOT NULL, created_at TEXT NOT NULL, UNIQUE(user_id,request_id)
);`);
for (const [column, definition] of [['reference_media_ids', "TEXT NOT NULL DEFAULT '[]'"], ['reference_notes', "TEXT NOT NULL DEFAULT ''"], ['reference_roles', "TEXT NOT NULL DEFAULT '{}'"]]) {
 if (!db.prepare('PRAGMA table_info(generator_runs)').all().some(c => c.name === column)) db.exec(`ALTER TABLE generator_runs ADD COLUMN ${column} ${definition}`);
}

// Human review gates, slide history and draft retention. Existing drafts get seven days from upgrade.
for (const [column, definition] of [['concept_approved_at','TEXT'],['draft_touched_at','TEXT'],['media_versions',"TEXT NOT NULL DEFAULT '[]'"]]) {
  if (!db.prepare('PRAGMA table_info(generator_runs)').all().some(c => c.name === column)) {
    db.exec(`ALTER TABLE generator_runs ADD COLUMN ${column} ${definition}`);
    if (column === 'draft_touched_at') db.prepare('UPDATE generator_runs SET draft_touched_at=?').run(new Date().toISOString());
  }
}

// Persistent account-specific brand assets and story memory outlive disposable content drafts.
db.exec(`CREATE TABLE IF NOT EXISTS account_story_profiles (
 account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
 seed TEXT NOT NULL DEFAULT '', brand_notes TEXT NOT NULL DEFAULT '', bible TEXT NOT NULL DEFAULT '',
 memory TEXT NOT NULL DEFAULT '', next_episode INTEGER NOT NULL DEFAULT 1, revision INTEGER NOT NULL DEFAULT 0,
 updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS account_brand_assets (
 id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 media_id TEXT NOT NULL REFERENCES media(id), category TEXT NOT NULL,
 name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', created_by TEXT NOT NULL,
 created_at TEXT NOT NULL, UNIQUE(account_id,media_id)
);
CREATE TABLE IF NOT EXISTS story_jobs (
 id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 request_id TEXT NOT NULL, request_hash TEXT NOT NULL, payload TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'queued', steps TEXT NOT NULL DEFAULT '{}', error TEXT, plan_id TEXT,
 created_at TEXT NOT NULL, updated_at TEXT NOT NULL, UNIQUE(user_id,request_id)
);
CREATE TABLE IF NOT EXISTS story_episodes (
 id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 job_id TEXT NOT NULL REFERENCES story_jobs(id), episode_number INTEGER NOT NULL,
 title TEXT NOT NULL, brief TEXT NOT NULL, product_ids TEXT NOT NULL DEFAULT '[]',
 run_id TEXT, created_at TEXT NOT NULL, UNIQUE(account_id,episode_number)
);
CREATE INDEX IF NOT EXISTS brand_asset_media ON account_brand_assets(media_id);
CREATE INDEX IF NOT EXISTS story_account_history ON story_episodes(account_id,episode_number);
`);
for(const [column,definition] of [['story_job_id','TEXT'],['story_episode','INTEGER'],['story_context',"TEXT NOT NULL DEFAULT ''"]]) {
 if(!db.prepare('PRAGMA table_info(generator_runs)').all().some(c=>c.name===column))db.exec(`ALTER TABLE generator_runs ADD COLUMN ${column} ${definition}`);
}

// 1 when a draft was created with an agent team that differs from the Owner's
// saved Settings (a deliberate per-draft choice). 0 drafts follow Settings for
// every stage that has not run yet; existing drafts were copies of Settings.
// image_format: 'feed' (square) or 'story' (vertical 9:16, published as an Instagram Story).
for(const [column,definition] of [['agents_pinned',"INTEGER NOT NULL DEFAULT 0"],['image_format',"TEXT NOT NULL DEFAULT 'feed'"]]){
 if(!db.prepare('PRAGMA table_info(generator_runs)').all().some(c=>c.name===column))db.exec(`ALTER TABLE generator_runs ADD COLUMN ${column} ${definition}`);
}

// Video editor: raw clips in, one edited reel out (src/services/video-editor/).
// clip_media_ids holds every clip, including ones imported from Drive, so a
// retry never downloads twice and media GC keeps them while the job can run.
db.exec(`CREATE TABLE IF NOT EXISTS video_jobs (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  request_id TEXT NOT NULL, request_hash TEXT NOT NULL,
  account_id TEXT NOT NULL,
  brief TEXT NOT NULL DEFAULT '',
  target_seconds INTEGER NOT NULL DEFAULT 30,
  language TEXT NOT NULL DEFAULT '',
  subtitles INTEGER NOT NULL DEFAULT 0,
  clip_media_ids TEXT NOT NULL DEFAULT '[]',
  drive_links TEXT NOT NULL DEFAULT '[]',
  music_id TEXT,
  status TEXT NOT NULL DEFAULT 'queued',     -- queued | running | done | failed | cancelled
  stage TEXT NOT NULL DEFAULT '',
  progress REAL NOT NULL DEFAULT 0,
  edl TEXT,
  notes TEXT NOT NULL DEFAULT '[]',
  output_media_id TEXT,
  run_id TEXT,
  error TEXT,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  UNIQUE(user_id, request_id)
);
CREATE INDEX IF NOT EXISTS video_jobs_user ON video_jobs(user_id, created_at);
CREATE TABLE IF NOT EXISTS video_music (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, path TEXT NOT NULL,
  duration_ms INTEGER NOT NULL DEFAULT 0, size_bytes INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);`);
// Google Drive media source (2026-12-26): folders linked to an account, and a
// read-only index of their files (the files stay in Drive). drive_usage
// remembers which Drive photo each account used, for the 12-post rule.
db.exec(`CREATE TABLE IF NOT EXISTS drive_folders (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  drive_id TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  created_by TEXT,
  created_at TEXT NOT NULL,
  last_sync_at TEXT, last_error TEXT, file_count INTEGER NOT NULL DEFAULT 0,
  UNIQUE(account_id, drive_id)
);
CREATE TABLE IF NOT EXISTS drive_files (
  folder_id TEXT NOT NULL REFERENCES drive_folders(id) ON DELETE CASCADE,
  drive_id TEXT NOT NULL,
  parent_id TEXT, path TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL, kind TEXT NOT NULL, mime TEXT NOT NULL DEFAULT '',
  size_bytes INTEGER NOT NULL DEFAULT 0, width INTEGER, height INTEGER, duration_ms INTEGER,
  md5 TEXT, version TEXT, thumb_url TEXT,
  created_at TEXT, modified_at TEXT, seen_at TEXT NOT NULL,
  PRIMARY KEY(folder_id, drive_id)
);
CREATE INDEX IF NOT EXISTS drive_files_listing ON drive_files(folder_id, modified_at);
CREATE TABLE IF NOT EXISTS drive_usage (
  account_id TEXT NOT NULL,
  drive_id TEXT NOT NULL,
  use_ref TEXT NOT NULL,
  used_at TEXT NOT NULL,
  PRIMARY KEY(account_id, drive_id, use_ref)
);
CREATE INDEX IF NOT EXISTS drive_usage_account ON drive_usage(account_id, used_at);`);
// MCP media imports (2026-12-26): background jobs an AI app follows with
// get_media_status (Drive link, connected Drive folder or URL).
db.exec(`CREATE TABLE IF NOT EXISTS media_imports (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  source TEXT NOT NULL,
  name TEXT,
  status TEXT NOT NULL,
  media_id TEXT,
  error TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);`);
// Video Editor animation style (2026-12-26): 'motion' = Remotion motion
// graphics, 'clean' = HyperFrames cuts. Jobs made before this keep HyperFrames.
if (!db.prepare('PRAGMA table_info(video_jobs)').all().some(c => c.name === 'style')) db.exec("ALTER TABLE video_jobs ADD COLUMN style TEXT NOT NULL DEFAULT 'clean'");

// Staff branch (Daily Dose / Limitless / Padel) for reply signatures, and a
// log of every reply sent from LRMsmm: who answered, for which account, and
// how long after the customer wrote.
if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'branch')) db.exec('ALTER TABLE users ADD COLUMN branch TEXT');
// AI reply drafts (Lorium). Reply knowledge is a per-account note staff keep
// current (prices, schedules, policies); every revision is kept. Learning rows
// pair what a customer wrote with what staff actually sent, and with the AI
// draft when there was one, so later drafts follow the team's corrections.
db.exec(`CREATE TABLE IF NOT EXISTS reply_knowledge (
  account_id TEXT PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  body TEXT NOT NULL DEFAULT '', updated_by TEXT, updated_at TEXT
);
CREATE TABLE IF NOT EXISTS reply_knowledge_versions (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  body TEXT NOT NULL, edited_by TEXT, edited_by_name TEXT, edited_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS reply_knowledge_versions_acc ON reply_knowledge_versions(account_id, edited_at);
CREATE TABLE IF NOT EXISTS reply_learning (
  id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind TEXT NOT NULL, customer_text TEXT NOT NULL, ai_draft TEXT, final_text TEXT NOT NULL,
  edited INTEGER NOT NULL DEFAULT 0, user_id TEXT, created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS reply_learning_acc ON reply_learning(account_id, created_at);`);
// Staff who sign in with their HRD account are linked by the HRD user id.
for (const [c, t] of [['hrd_user_id', 'TEXT'], ['hrd_synced_at', 'TEXT']]) {
  if (!db.prepare('PRAGMA table_info(users)').all().some((x) => x.name === c)) db.exec(`ALTER TABLE users ADD COLUMN ${c} ${t}`);
}
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_hrd ON users(hrd_user_id) WHERE hrd_user_id IS NOT NULL');
db.exec(`CREATE TABLE IF NOT EXISTS reply_log (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,                 -- dm | comment
  account_id TEXT REFERENCES accounts(id) ON DELETE CASCADE,
  user_id TEXT REFERENCES users(id) ON DELETE SET NULL,
  user_name TEXT, user_branch TEXT,   -- as they were when the reply was sent
  customer TEXT,                      -- @username of the person answered
  source_id TEXT,                     -- conversation or comment id
  inbound_at TEXT, replied_at TEXT NOT NULL,
  response_seconds INTEGER,
  text TEXT,
  ai_draft INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS reply_log_time ON reply_log(replied_at);
CREATE INDEX IF NOT EXISTS reply_log_account ON reply_log(account_id, replied_at);`);
// Where a reply was sent from: only replies typed in the dashboard earn KPI points.
if (!db.prepare('PRAGMA table_info(reply_log)').all().some(c => c.name === 'channel')) db.exec("ALTER TABLE reply_log ADD COLUMN channel TEXT NOT NULL DEFAULT 'dashboard'");

// The caption/on-image language a session chose, resolved once at creation.
// Empty on runs created before this column existed; those fall back to the
// account's Brand Kit default exactly as they did then.
for(const [column,definition] of [['caption_language',"TEXT NOT NULL DEFAULT ''"]]){
 if(!db.prepare('PRAGMA table_info(generator_runs)').all().some(c=>c.name===column))db.exec(`ALTER TABLE generator_runs ADD COLUMN ${column} ${definition}`);
}

for(const [column,definition] of [['schedule_reason',"TEXT NOT NULL DEFAULT ''"],['content_type',"TEXT NOT NULL DEFAULT 'image'"]]){
 if(!db.prepare('PRAGMA table_info(generator_runs)').all().some(c=>c.name===column))db.exec(`ALTER TABLE generator_runs ADD COLUMN ${column} ${definition}`);
}

// Story memory belongs to a named, account-scoped continuity session.
db.exec(`CREATE TABLE IF NOT EXISTS story_memory_sessions (
 id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
 title TEXT NOT NULL, bible TEXT NOT NULL DEFAULT '', memory TEXT NOT NULL DEFAULT '',
 next_episode INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
); CREATE INDEX IF NOT EXISTS memory_sessions_account ON story_memory_sessions(account_id,created_at);`);
for(const [table,column,definition] of [['story_jobs','memory_session_id','TEXT'],['story_episodes','memory_session_id','TEXT'],['story_episodes','session_episode','INTEGER']]){
 if(!db.prepare(`PRAGMA table_info(${table})`).all().some(c=>c.name===column))db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
}
// Preserve existing continuity in one session; never recreate a deleted session.
db.exec(`INSERT OR IGNORE INTO story_memory_sessions(id,account_id,title,bible,memory,next_episode,created_at,updated_at)
 SELECT 'legacy:'||account_id,account_id,'Cerita awal',bible,memory,next_episode,updated_at,updated_at FROM account_story_profiles
 WHERE (memory!='' OR bible!='' OR next_episode>1) AND NOT EXISTS(SELECT 1 FROM story_memory_sessions s WHERE s.account_id=account_story_profiles.account_id);
 UPDATE story_episodes SET memory_session_id='legacy:'||account_id,session_episode=episode_number WHERE memory_session_id IS NULL AND EXISTS(SELECT 1 FROM story_memory_sessions s WHERE s.id='legacy:'||story_episodes.account_id);
 UPDATE story_jobs SET memory_session_id='legacy:'||account_id WHERE memory_session_id IS NULL AND EXISTS(SELECT 1 FROM story_memory_sessions s WHERE s.id='legacy:'||story_jobs.account_id);`);

for(const [column,definition] of [['source_path','TEXT'],['source_size_bytes','INTEGER NOT NULL DEFAULT 0']]){
 if(!db.prepare('PRAGMA table_info(media)').all().some(c=>c.name===column))db.exec(`ALTER TABLE media ADD COLUMN ${column} ${definition}`);
}
