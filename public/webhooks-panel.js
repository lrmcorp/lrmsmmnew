// Owner panel on API & AI: which Instagram accounts are subscribed to real-time
// webhooks (DMs and comments), and a button to subscribe them all, e.g. once
// the Meta app is Live. Backed by GET/POST /v1/admin/webhooks.
export function webhooksPanel({ h, api, toast, errMsg }) {
  const list = h('div', { class: 'wh-list' }, h('p', { class: 'muted small' }, 'Loading…'));
  const received = h('span', { class: 'muted small' });
  // Callback URL and verify token, the two values Meta's webhook setup asks for.
  const callback = `${location.origin}/webhooks/instagram`;
  const tokenState = h('span', { class: 'muted small' });
  const tokenInput = h('input', { type: 'password', autocomplete: 'off', 'aria-label': 'New verify token', placeholder: 'Paste the verify token used in Meta (16+ characters)' });
  const showToken = (v) => { tokenState.textContent = v?.set ? `Set (${v.source === 'app' ? 'saved here' : 'from server settings'}), ends in …${v.last4}` : 'Not set'; };
  const saveToken = h('button', { type: 'button', class: 'btn', onclick: async () => {
    saveToken.disabled = true;
    try { const r = await api('PUT', '/v1/admin/webhooks/verify-token', { token: tokenInput.value }); showToken(r.verify_token); tokenInput.value = ''; toast('Verify token saved. Use the same value in Meta.'); }
    catch (e) { toast(errMsg(e), true); }
    finally { saveToken.disabled = false; }
  } }, 'Save token');
  const setup = h('div', { class: 'wh-setup' },
    h('div', {}, h('b', {}, 'Callback URL'), h('code', {}, callback)),
    h('div', {}, h('b', {}, 'Verify token'), tokenState),
    h('div', { class: 'row' }, tokenInput, saveToken));
  const label = { subscribed: 'Subscribed', failed: 'Failed', never: 'Not subscribed yet' };
  const draw = (data) => list.replaceChildren(...(data.length ? data.map((a) => h('div', { class: `wh-row ${a.status}` },
    h('b', {}, '@' + a.username),
    h('span', { class: `chip wh-${a.status}` }, label[a.status] || a.status),
    h('span', { class: 'muted small' }, a.status === 'failed' ? (a.message || a.code || '') : a.at ? `${(a.fields || []).join(', ')} · ${new Date(a.at).toLocaleString('en-GB', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' })} WIB` : ''))) : [h('p', { class: 'muted small' }, 'No active Instagram accounts.')]));
  async function load() {
    try {
      const r = await api('GET', '/v1/admin/webhooks');
      draw(r.data);
      showToken(r.verify_token);
      const n = Number(r.received?.received ?? r.received?.total ?? 0);
      received.textContent = Number.isFinite(n) && n ? `${n} webhook events received since the server started.` : '';
    } catch (e) { list.replaceChildren(h('p', { class: 'err-box' }, errMsg(e))); }
  }
  const run = h('button', { type: 'button', class: 'btn primary', onclick: async () => {
    run.disabled = true;
    try {
      const r = await api('POST', '/v1/admin/webhooks/subscribe');
      draw(r.data);
      const failed = r.data.filter((a) => a.status !== 'subscribed').length;
      toast(failed ? `${failed} account(s) could not be subscribed; see the reason next to each.` : 'All Instagram accounts are subscribed to real-time messages and comments.', !!failed);
    } catch (e) { toast(errMsg(e), true); }
    finally { run.disabled = false; }
  } }, 'Subscribe all accounts');
  load();
  const panel = h('section', { class: 'panel wh-panel' },
    h('h2', {}, 'Instagram real-time webhooks'),
    setup,
    h('p', { class: 'muted small' }, 'Accounts must be subscribed for direct messages and comments to arrive in real time. New connections subscribe automatically, and the server retries any account that is not subscribed every 30 minutes; the button does it now. Until then, new messages and comments are fetched every minute.'),
    list, received, h('div', { class: 'row end' }, run));
  return { panel };
}
