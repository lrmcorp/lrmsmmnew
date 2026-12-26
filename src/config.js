import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

// Minimal .env loader (no dependency)
const envFile = path.resolve(process.cwd(), '.env');
if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, 'utf8').split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
    if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
  }
}

const env = process.env;
const PORT = Number(env.PORT || 3000);
const PUBLIC_URL = (env.PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const MOCK = env.META_MOCK === '1';

if (!env.ENCRYPTION_KEY && !MOCK && env.NODE_ENV === 'production') {
  throw new Error("ENCRYPTION_KEY is required in production (64 hexadecimal characters). Generate one with: openssl rand -hex 32");
}

export const config = {
  port: PORT,
  publicUrl: PUBLIC_URL,
  dataDir: path.resolve(env.DATA_DIR || './data'),
  dbFile: path.resolve(env.DATA_DIR || './data', env.DB_FILE || 'lrmsmm.db'),
  mediaDir: path.resolve(env.DATA_DIR || './data', 'media'),
  // 32-byte key for AES-256-GCM, hex encoded
  encryptionKey: Buffer.from(env.ENCRYPTION_KEY || crypto.createHash('sha256').update('lrmsmm-dev-key').digest('hex'), 'hex'),
  allowSignup: env.ALLOW_SIGNUP === '1',
  allowInitialSetup: env.ALLOW_INITIAL_SETUP !== '0',
  timezone: env.APP_TIMEZONE || 'Asia/Jakarta',
  mock: MOCK,
  // Staff sign in with their HR Group HRD account (Laravel Sanctum API). Empty
  // HRD_API_BASE turns it off. The password is passed through, never stored.
  hrd: {
    apiBase: (env.HRD_API_BASE ?? (MOCK ? `${PUBLIC_URL}/__mock/hrd/api/v1` : 'https://hrd.hrgroup.id/api/v1')).replace(/\/$/, ''),
  },
  workerIntervalMs: Number(env.WORKER_INTERVAL_MS || 15000),
  disableWorker: env.DISABLE_WORKER === '1',

  instagram: {
    appId: env.IG_APP_ID || (MOCK ? 'mock-ig-app' : ''),
    // No repo constant outside mock: this value is the only authenticator for the
    // unauthenticated webhook and account-deletion callbacks, and the deploy
    // scripts write it empty for the operator to fill in later. An empty string
    // is falsy, so the old fallback made a published constant the live HMAC key.
    appSecret: env.IG_APP_SECRET || (MOCK ? 'mock-ig-secret' : ''),
    authorizeUrl: MOCK ? `${PUBLIC_URL}/__mock/ig/oauth/authorize` : 'https://www.instagram.com/oauth/authorize',
    tokenUrl: MOCK ? `${PUBLIC_URL}/__mock/ig/oauth/access_token` : 'https://api.instagram.com/oauth/access_token',
    graph: MOCK ? `${PUBLIC_URL}/__mock/ig/graph` : 'https://graph.instagram.com',
    version: env.IG_API_VERSION || 'v23.0',
    scopes: ['instagram_business_basic', 'instagram_business_content_publish', 'instagram_business_manage_comments', 'instagram_business_manage_insights', 'instagram_business_manage_messages'],
  },
  threads: {
    appId: env.THREADS_APP_ID || (MOCK ? 'mock-th-app' : ''),
    appSecret: env.THREADS_APP_SECRET || (MOCK ? 'mock-th-secret' : ''),
    authorizeUrl: MOCK ? `${PUBLIC_URL}/__mock/th/oauth/authorize` : 'https://threads.net/oauth/authorize',
    graph: MOCK ? `${PUBLIC_URL}/__mock/th/graph` : 'https://graph.threads.net',
    version: env.THREADS_API_VERSION || 'v1.0',
    scopes: ['threads_basic', 'threads_content_publish', 'threads_read_replies', 'threads_manage_replies', 'threads_manage_insights'],
  },
  // TikTok Login Kit + Content Posting API (Direct Post). Photos can only be
  // pulled from a URL whose domain or prefix is verified in the TikTok developer
  // app; videos are sent as a file unless their URL starts with that prefix.
  // Google Drive as a media source (service account, read-only). The key is
  // saved by an Owner in the app (encrypted); these are only the endpoints.
  gdrive: {
    api: MOCK ? `${PUBLIC_URL}/__mock/gdrive/drive/v3` : 'https://www.googleapis.com/drive/v3',
    tokenUrl: MOCK ? `${PUBLIC_URL}/__mock/gdrive/token` : 'https://oauth2.googleapis.com/token',
    syncEveryMs: Number(env.GDRIVE_SYNC_MINUTES || 10) * 60_000,
  },
  tiktok: {
    clientKey: env.TIKTOK_CLIENT_KEY || (MOCK ? 'mock-tt-key' : ''),
    clientSecret: env.TIKTOK_CLIENT_SECRET || (MOCK ? 'mock-tt-secret' : ''),
    authorizeUrl: MOCK ? `${PUBLIC_URL}/__mock/tt/v2/auth/authorize/` : 'https://www.tiktok.com/v2/auth/authorize/',
    api: MOCK ? `${PUBLIC_URL}/__mock/tt/open` : 'https://open.tiktokapis.com',
    scopes: (env.TIKTOK_SCOPES || 'user.info.basic,user.info.profile,user.info.stats,video.publish').split(',').map((x) => x.trim()).filter(Boolean),
    pullPrefix: (env.TIKTOK_VERIFIED_URL_PREFIX ?? (MOCK ? `${PUBLIC_URL}/m/` : '')).trim(),
  },
  // How deep a one-off DM history pass walks. Instagram caps each page itself,
  // so depth comes from pages, not from a larger limit.
  dmBackfill: {
    conversationLimit: Number(env.DM_CONVERSATION_LIMIT || 50),
    conversationPages: Number(env.DM_CONVERSATION_PAGES || 4),
    messageLimit: Number(env.DM_MESSAGE_LIMIT || 50),
    messagePages: Number(env.DM_MESSAGE_PAGES || 4),
  },
  smtp: env.SMTP_URL || null,
  webhookVerifyToken: env.WEBHOOK_VERIFY_TOKEN || (MOCK ? 'lrmsmm-verify' : ''),
  // The plans bridge: the owner's own ChatGPT subscription, reached through the
  // official Codex CLI in the teammates container. The token is shared with that
  // container only; no ChatGPT credential ever reaches this process.
  plans: {
    baseUrl: env.PLANS_BRIDGE_URL || 'http://teammates:8090/teammates/v1',
    token: env.PLANS_BRIDGE_TOKEN || '',
    // Longer than an ordinary request: a Codex turn is an agent, not a single
    // completion, and the bridge's own per-request timeout is the real bound.
    timeoutMs: Number(env.PLANS_TIMEOUT_MS || 330000),
  },
  unrepliedAlertSeconds: Number(env.UNREPLIED_ALERT_SECONDS || 300),
};

fs.mkdirSync(config.mediaDir, { recursive: true });
