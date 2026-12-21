// Owner panel on API & AI: Sign in with HR Group (Keycloak at akun.hrgroup.id).
// Issuer, client id and redirect URI come from the server (.env HRG_*); the
// client secret may be pasted here and is stored encrypted, never shown again.
export function hrGroupPanel({ h, api, toast, errMsg }) {
  const state = h('p', { class: 'muted small' }, 'Loading…');
  const secret = h('input', { type: 'password', autocomplete: 'off', 'aria-label': 'Client secret', placeholder: 'Paste the lrmsmm client secret (leave empty to keep the saved one)' });
  const claim = (k, label) => h('label', { class: 'field' }, h('span', {}, label), h('input', { 'data-claim': k, 'aria-label': label, maxlength: 80 }));
  const claims = h('div', {}, claim('hrd_id', 'Claim: HRD user id'), claim('branch', 'Claim: branch / unit (cabang), e.g. primary_unit'), claim('unit', 'Claim: brand (Daily Dose, Limitless, Sunrise Padel), e.g. primary_brand'), claim('role', 'Claim: role (the value owner makes the person an Owner)'));
  const show = (r) => {
    state.textContent = r.enabled
      ? `On. Issuer ${r.issuer}, client "${r.client_id}". Secret ends in …${r.secret_last4}. Redirect URI ${r.redirect_uri}.`
      : !r.configured_by_env ? 'Off: HRG_ENABLED=false in the server .env.'
        : `Waiting for the client secret. Issuer ${r.issuer}, client "${r.client_id}". Paste the secret below and press Save.`;
    for (const i of claims.querySelectorAll('input')) i.value = r.claims[i.dataset.claim] || '';
  };
  const save = h('button', { type: 'button', class: 'btn primary', onclick: async () => {
    save.disabled = true;
    try {
      const c = Object.fromEntries([...claims.querySelectorAll('input')].map((i) => [i.dataset.claim, i.value.trim()]));
      show(await api('PUT', '/v1/admin/hr-group', { claims: c, ...(secret.value.trim() ? { client_secret: secret.value.trim() } : {}) }));
      secret.value = ''; toast('HR Group sign-in saved.');
    } catch (e) { toast(errMsg(e), true); } finally { save.disabled = false; }
  } }, 'Save');
  const test = h('button', { type: 'button', class: 'btn', onclick: async () => {
    test.disabled = true;
    try { const r = await api('POST', '/v1/admin/hr-group/test'); toast(`akun.hrgroup.id answered for ${r.issuer}.`); }
    catch (e) { toast(errMsg(e), true); } finally { test.disabled = false; }
  } }, 'Test connection');
  api('GET', '/v1/admin/hr-group').then(show, (e) => { state.textContent = errMsg(e); });
  const panel = h('section', { class: 'panel wh-panel' },
    h('h2', {}, 'Sign in with HR Group'),
    h('p', { class: 'muted small' }, 'Staff sign in with their HR Group account; LRMsmm never sees their password. New people start as Admins with no accounts until you assign them in Team & Access.'),
    state, h('label', { class: 'field' }, h('span', {}, 'Client secret'), secret), claims,
    h('div', { class: 'row end' }, test, save));
  return { panel };
}
