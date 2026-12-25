// Owner panel on API & AI: connect Lorium (LRMagent) for AI reply drafts.
// The token is stored encrypted on the server and never shown again.
export function loriumPanel({ h, api, toast, errMsg }) {
  const state = h('p', { class: 'muted small' }, 'Loading…');
  const base = h('input', { type: 'url', 'aria-label': 'Lorium API base URL', placeholder: 'https://agent.hasseedev.com/v1' });
  const agent = h('input', { 'aria-label': 'Agent id', placeholder: 'lorium', maxlength: 40 });
  const token = h('input', { type: 'password', autocomplete: 'off', 'aria-label': 'Lorium API token', placeholder: 'Paste the LRMagent external API token (leave empty to keep the saved one)' });
  let saved = null;
  const show = (r) => {
    saved = r;
    state.textContent = r.configured ? `Connected to ${r.base_url} as agent "${r.agent_id}". Token ends in …${r.token_last4}.` : `Not connected. Drafts will use ${r.base_url} once a token is saved.`;
    base.value = r.base_url; agent.value = r.agent_id;
  };
  const save = h('button', { type: 'button', class: 'btn primary', onclick: async () => {
    save.disabled = true;
    try {
      const body = { base_url: base.value.trim(), agent_id: agent.value.trim() || 'lorium', ...(token.value.trim() ? { token: token.value.trim() } : {}) };
      show(await api('PUT', '/v1/admin/lorium', body)); token.value = ''; toast('Lorium settings saved.');
    } catch (e) { toast(errMsg(e), true); } finally { save.disabled = false; }
  } }, 'Save');
  const test = h('button', { type: 'button', class: 'btn', onclick: async () => {
    test.disabled = true; test.textContent = 'Testing…';
    try {
      // Test what is in the form: save changed values first (Test used to try only the saved ones).
      if (token.value.trim() || (saved && (base.value.trim() !== saved.base_url || (agent.value.trim() || 'lorium') !== saved.agent_id))) {
        show(await api('PUT', '/v1/admin/lorium', { base_url: base.value.trim(), agent_id: agent.value.trim() || 'lorium', ...(token.value.trim() ? { token: token.value.trim() } : {}) })); token.value = '';
      }
      const r = await api('POST', '/v1/admin/lorium/test'); toast(`Lorium answered: ${r.reply}`);
    }
    catch (e) { toast(errMsg(e), true); } finally { test.disabled = false; test.textContent = 'Test connection'; }
  } }, 'Test connection');
  api('GET', '/v1/admin/lorium').then(show, (e) => { state.textContent = errMsg(e); });
  const field = (label, input) => h('label', { class: 'field' }, h('span', {}, label), input);
  const panel = h('section', { class: 'panel wh-panel' },
    h('h2', {}, 'AI reply drafts (Lorium)'),
    h('p', { class: 'muted small' }, 'Staff press "Draft with AI" in Messages and Comments. Lorium writes a draft from the account’s reply knowledge and from how your team answered before; staff always check and send it themselves.'),
    state, field('API base URL', base), field('Agent id', agent), field('API token', token),
    h('div', { class: 'row end' }, test, save));
  return { panel };
}
