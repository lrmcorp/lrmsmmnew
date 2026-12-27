// Meta-required callbacks: deauthorize/uninstall and data deletion (Instagram + Threads).
import express from 'express';
import crypto from 'node:crypto';
import { one, kvGet, kvSet } from '../db.js';
import { config } from '../config.js';
import { disconnect } from '../services/accounts.js';
import { randomToken } from '../util.js';

export const metaCb = express.Router();
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const form = express.urlencoded({ extended: false });

function parseSignedRequest(sr, secret) {
  const [sig, payload] = String(sr || '').split('.');
  if (!sig || !payload) return null;
  const expected = crypto.createHmac('sha256', secret).update(payload).digest('base64url');
  const a = Buffer.from(sig.replace(/=+$/, '')); const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try { return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')); } catch { return null; }
}

function handle(platform, kind) {
  const secret = platform === 'instagram' ? config.instagram.appSecret : config.threads.appSecret;
  return (req, res) => {
    // The signed_request HMAC is the only proof this came from Meta; an unset
    // app secret would make that proof forgeable by anyone with the repository.
    if (!secret) return res.status(503).json({ error: 'not_configured' });
    const data = parseSignedRequest(req.body?.signed_request, secret);
    if (!data?.user_id) return res.status(400).json({ error: 'invalid signed_request' });
    const acc = one("SELECT id FROM accounts WHERE platform=? AND platform_user_id=? AND status != 'disconnected'", platform, String(data.user_id));
    if (acc) disconnect(acc.id);
    if (kind === 'uninstall') return res.json({ ok: true });
    const code = randomToken(10);
    kvSet(`deletion:${code}`, JSON.stringify({ platform, at: new Date().toISOString(), status: 'completed' }));
    res.json({ url: `${config.publicUrl}/data-deletion?code=${code}`, confirmation_code: code });
  };
}
for (const p of ['instagram', 'threads']) {
  metaCb.post(`/meta/${p}/uninstall`, form, handle(p, 'uninstall'));
  metaCb.post(`/meta/${p}/delete`, form, handle(p, 'delete'));
}
// Public Privacy Policy and Terms pages. Meta requires a reachable Privacy Policy
// URL (and accepts a Terms URL) in App settings > Basic before an app can be
// switched to Live, which Instagram messaging webhooks need. No sign-in, no data.
// The legal operator and contact on the public pages (owner's instruction,
// 2026-12-17). PRIVACY_OPERATOR / PRIVACY_CONTACT_EMAIL in .env can override
// them, except the earlier setup values, which are placeholders or the old
// name, so a stale .env cannot bring them back.
const OPERATOR = 'CV. SUKMEN SAMAYA PRATAMA', CONTACT = 'office@lrmcorporation.com';
const STALE = new Set(['liando reyfort management', 'email-bisnis@domain.com']);
const envOr = (v, fallback) => { const s = String(v ?? '').trim(); return !s || STALE.has(s.toLowerCase()) || /@domain\.com$/i.test(s) ? fallback : s; };
export const operatorName = () => envOr(process.env.PRIVACY_OPERATOR, OPERATOR);
export const contactEmail = () => envOr(process.env.PRIVACY_CONTACT_EMAIL, CONTACT);
const operator = () => esc(operatorName());
const contact = () => `<p>Contact: <a href="mailto:${esc(contactEmail())}">${esc(contactEmail())}</a></p>`;
const page = (title, body) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name=viewport content="width=device-width"><title>${title} · LRMsmm</title><link rel=stylesheet href="/app.css"><body class="center-page"><div class="card">${body}</div></body></html>`;
metaCb.get('/privacy', (_req, res) => res.type('html').send(page('Privacy Policy', `<h1>Privacy Policy</h1>
<p>LRMsmm is an internal social media management tool operated by ${operator()} for its own Instagram, Threads and TikTok accounts. It is not offered to the public.</p>
<h2>What we access</h2>
<p>When an account owner connects an Instagram professional account or a Threads account, LRMsmm receives an access token and, within the permissions the owner grants, profile details, posts, comments, replies, insights and Instagram direct messages sent to that account.</p>
<p>When an account owner connects a TikTok account, LRMsmm receives access and refresh tokens and, within the permissions granted, the account's ID, username, display name, avatar and follower count. It also reads the account's current posting options before a post, sends the videos or photos the user chooses to publish to TikTok, and checks the status of those posts. It does not read TikTok comments or messages.</p>
<h2>How we use it</h2>
<p>The data is used only to publish and schedule the account owner's posts, to show and answer comments, replies and direct messages, and to report account statistics to the owner's team. It is not sold, used for advertising or shared with third parties, except service providers that host the application.</p>
<h2>Storage and retention</h2>
<p>Access and refresh tokens are stored encrypted. Messages, comments and statistics are kept while the account stays connected and are deleted when the account is disconnected or when a data deletion request is received from Meta.</p>
<h2>Your choices</h2>
<p>You can remove LRMsmm's access at any time in Instagram or Threads settings under apps and websites. Meta then sends a deletion request, and the status can be checked at <a href="/data-deletion">/data-deletion</a>.</p>
<p>For TikTok, remove LRMsmm in the TikTok app under Settings and privacy, in the apps and services permissions, or ask the owner to disconnect the account in LRMsmm, which also asks TikTok to revoke the token. To have stored TikTok account data deleted, email the contact below.</p>
${contact()}`)));
metaCb.get('/terms', (_req, res) => res.type('html').send(page('Terms of Service', `<h1>Terms of Service</h1>
<p>LRMsmm is an internal tool of ${operator()}. Only people invited by its owner may sign in, and only for the social media accounts assigned to them.</p>
<p>Users must follow the Instagram, Threads and TikTok terms and community guidelines, including TikTok's Music Usage Confirmation and Branded Content Policy where they apply, when publishing or replying through LRMsmm. Access can be withdrawn by the owner at any time.</p>
<p>The service is provided as is for internal use. See the <a href="/privacy">Privacy Policy</a> for how data is handled.</p>
${contact()}`)));
// Data Deletion Instructions URL (Meta App settings > Basic) and the status
// page Meta's deletion callback links to with ?code=.
metaCb.get('/data-deletion', (req, res) => {
  const r = req.query.code ? kvGet(`deletion:${String(req.query.code).slice(0, 64)}`) : null;
  const d = r && JSON.parse(r);
  const status = req.query.code
    ? (d ? `<div class="ok-box"><p><b>Request received</b> from ${esc(d.platform === 'threads' ? 'Threads' : 'Instagram')} on ${esc(new Date(d.at).toLocaleString('en-GB', { timeZone: 'Asia/Jakarta' }))} WIB. Status: <b>completed</b>. The access token, direct messages, comments and statistics for that account have been deleted.</p></div>`
      : '<div class="err-box"><p>No deletion request was found for this confirmation code.</p></div>')
    : '';
  res.type('html').send(page('Data Deletion', `<h1>Data Deletion Instructions</h1>${status}
<p>LRMsmm is an internal social media management tool operated by ${operator()}. It stores data only for the Instagram and Threads accounts that their owners connect to it.</p>
<h2>How to delete your data</h2>
<ol>
<li><b>Remove the app in Instagram or Threads.</b> In Instagram, open Settings &gt; Apps and websites (or Website permissions &gt; Apps and websites), choose LRM Sosmed and select Remove. In Threads, open Settings &gt; Account &gt; Website permissions. Meta then sends us a deletion request automatically and gives you a confirmation code; you can check its status on this page.</li>
<li><b>Or ask us directly.</b> Email <a href="mailto:${esc(contactEmail())}">${esc(contactEmail())}</a> from the address associated with the account, with the Instagram or Threads username. We complete the deletion within 30 days and confirm by email.</li>
</ol>
<h2>What is deleted</h2>
<p>The stored access token (the connection is ended), direct messages and conversations, comments and replies, and account statistics. Scheduled posts that were not yet published are cancelled. Posts already published on Instagram or Threads are not removed from those platforms; delete them in the app if you wish.</p>
<p>See the <a href="/privacy">Privacy Policy</a> for how data is handled.</p>`));
});
