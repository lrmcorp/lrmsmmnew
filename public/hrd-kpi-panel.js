// Owner panel on API & AI: link the fast-reply KPI to HRD (hrd.hrgroup.id).
// HRD pulls each staff member's points with a shared secret; the secret is
// shown once when it is created.
export function hrdKpiPanel({ h, api, toast, errMsg, modal }) {
  const state = h('p', { class: 'muted small' }, 'Loading…');
  const url = `${location.origin}/integrations/hrd/reply-kpi`;
  const show = (r) => {
    const pulled = r.last_pull_at ? ` Last pulled by HRD ${new Date(r.last_pull_at).toLocaleString('en-GB', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' })} WIB (${r.last_pull_range}).` : ' HRD has not pulled points yet.';
    state.textContent = r.configured ? `Linked. Secret ends in …${r.secret_last4}.${pulled}` : 'Not linked yet. Create a shared secret and give it to whoever runs the HRD server.';
    create.textContent = r.configured ? 'Replace secret' : 'Create secret';
  };
  const reveal = (secret) => {
    const box = h('input', { readonly: true, value: secret, 'aria-label': 'Shared secret', class: 'mono' });
    const copy = h('button', { type: 'button', class: 'btn', onclick: async () => { try { await navigator.clipboard.writeText(secret); toast('Secret copied.'); } catch { box.select(); } } }, 'Copy');
    modal('Shared secret for HRD', h('div', {},
      h('p', {}, 'Put these two values in the HRD server settings (.env), then clear the HRD cache. This secret is shown only now.'),
      h('label', { class: 'field' }, h('span', {}, 'LRMSMM_KPI_URL'), h('input', { readonly: true, value: location.origin, class: 'mono' })),
      h('label', { class: 'field' }, h('span', {}, 'LRMSMM_KPI_SECRET'), h('div', { class: 'row' }, box, copy)),
      h('p', { class: 'muted small' }, 'Do not share it in group chats. If it leaks, press Replace secret and update HRD.')));
  };
  const create = h('button', { type: 'button', class: 'btn primary', onclick: async () => {
    create.disabled = true;
    try { const r = await api('POST', '/v1/admin/hrd-kpi/secret'); show(r); reveal(r.secret); }
    catch (e) { toast(errMsg(e), true); } finally { create.disabled = false; }
  } }, 'Create secret');
  api('GET', '/v1/admin/hrd-kpi').then(show, (e) => { state.textContent = errMsg(e); });
  const panel = h('section', { class: 'panel wh-panel' },
    h('h2', {}, 'Fast-reply KPI for HRD'),
    h('p', { class: 'muted small' }, 'HRD adds each staff member’s fast-reply points from Instagram DMs and comments to their KPI. Only staff who signed in with their HRD account are matched; others are matched by email.'),
    h('p', { class: 'muted small' }, 'Endpoint: ', h('code', {}, url)),
    state, h('div', { class: 'row end' }, create));
  return { panel };
}
