// Owner panel on API & AI: Sign in with HR Group (Keycloak at akun.hrgroup.id).
// Issuer, client id and redirect URI come from the server (.env HRG_*); the
// client secret may be pasted here and is stored encrypted, never shown again.
export function hrGroupPanel({ h, api, toast, errMsg }) {
  const state = h('p', { class: 'muted small', style: 'overflow-wrap:anywhere' }, 'Loading…');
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

// Owner panel on API & AI: the look of the HR Group portal at /hr (same app,
// same server). Logo, name, colour and an optional "by LRMsmm" credit.
export function hrPortalPanel({ h, api, toast, errMsg }) {
  const preview = h('img', { alt: 'Portal logo', style: { height: '40px', width: 'auto', maxWidth: '14rem', objectFit: 'contain' } });
  const name = h('input', { maxlength: 40, 'aria-label': 'Portal name', autocomplete: 'off' });
  const color = h('input', { type: 'color', 'aria-label': 'Portal colour', style: { width: '64px', height: '40px', padding: '2px' } });
  const showLrm = h('input', { type: 'checkbox', 'aria-label': 'Show the LRMsmm logo as "by LRMsmm"' });
  const file = h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp', 'aria-label': 'Upload a logo' });
  const status = h('p', { class: 'muted small' }, 'Loading…');
  let current = null;
  const show = (p) => {
    current = p;
    preview.src = p.logo_url; name.value = p.name; color.value = p.color; showLrm.checked = Boolean(p.show_lrm);
    status.textContent = p.custom_logo ? 'Using your uploaded logo.' : 'Using the HR Group logo from hrd.hrgroup.id.';
    reset.hidden = !p.custom_logo;
  };
  const readFile = (f) => new Promise((resolve, reject) => {
    if (f.size > 1024 * 1024) return reject(new Error('Logo must be 1 MB or smaller.'));
    const r = new FileReader(); r.onload = () => resolve(r.result); r.onerror = () => reject(r.error); r.readAsDataURL(f);
  });
  const put = async (body, message) => {
    try { show(await api('PUT', '/v1/admin/portal/hr', body)); toast(message); }
    catch (e) { toast(errMsg(e), true); }
  };
  const save = h('button', { type: 'button', class: 'btn primary', onclick: async () => {
    save.disabled = true;
    try {
      const body = { name: name.value.trim(), color: color.value, show_lrm: showLrm.checked };
      if (file.files[0]) body.logo = await readFile(file.files[0]);
      await put(body, 'HR Group portal saved. Reload /hr to see it.');
      file.value = '';
    } catch (e) { toast(errMsg(e), true); } finally { save.disabled = false; }
  } }, 'Save');
  const reset = h('button', { type: 'button', class: 'btn', hidden: true, onclick: () => put({ reset_logo: true }, 'Back to the HR Group logo.') }, 'Use HR Group logo');
  file.addEventListener('change', async () => {
    if (!file.files[0]) { if (current) preview.src = current.logo_url; return; }
    try { preview.src = await readFile(file.files[0]); } catch (e) { toast(errMsg(e), true); file.value = ''; }
  });
  api('GET', '/v1/admin/portal/hr').then(show, (e) => { status.textContent = errMsg(e); });
  const link = `${location.origin}/hr`;
  const panel = h('section', { class: 'panel wh-panel' },
    h('h2', {}, 'HR Group portal'),
    h('p', { class: 'muted small' }, 'The same LRMsmm, opened at ', h('a', { href: link, target: '_blank', rel: 'noopener' }, link), ', shows this name, logo and colour on the sign-in page and in the sidebar. Share this link with HR Group staff.'),
    h('div', { class: 'row', style: { alignItems: 'center', gap: '12px', flexWrap: 'wrap' } }, preview, status),
    h('label', { class: 'field' }, h('span', {}, 'Logo (PNG, JPEG or WebP, up to 1 MB)'), file),
    h('label', { class: 'field' }, h('span', {}, 'Portal name'), name),
    h('label', { class: 'field' }, h('span', {}, 'Colour for buttons and the active menu'), color),
    h('label', { class: 'row', style: { gap: '8px', alignItems: 'center' } }, showLrm, h('span', {}, 'Show the LRMsmm logo as "by LRMsmm"')),
    h('div', { class: 'row end' }, reset, save));
  return { panel };
}
