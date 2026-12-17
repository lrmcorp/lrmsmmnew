// "Reply knowledge": the per-account note Lorium reads before drafting a reply
// (prices, schedules, policies). Every save is a revision; the newest wins.
export function openReplyKnowledge({ h, api, errMsg, modal, toast }, account) {
  const when = (iso) => iso ? new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' }) + ' WIB' : '';
  const ta = h('textarea', { rows: 14, maxlength: 8000, 'aria-label': 'Reply knowledge', placeholder: 'Prices, class schedules, booking steps, address, opening hours, promos and their end dates, what to say when unsure…', class: 'rk-text' });
  const meta = h('p', { class: 'small muted' }, 'Loading…');
  const history = h('details', { class: 'rk-history' }, h('summary', {}, 'Revision history'), h('div', {}, h('p', { class: 'small muted' }, 'Loading…')));
  const error = h('div', { role: 'alert' });
  let saving = false;
  const d = modal(`Reply knowledge · @${account.username}`, h('div', { class: 'rk' },
    h('p', { class: 'small muted' }, 'AI drafts for this account read this note first. Keep it current: when prices or schedules change, edit it here. Every reply your team sends is also learned from, especially when they correct an AI draft.'),
    ta, meta, error, history), [
    h('button', { class: 'btn', type: 'button', onclick: () => d.close() }, 'Close'),
    h('button', { class: 'btn primary', type: 'button', onclick: async (e) => {
      if (saving) return; saving = true; e.target.textContent = 'Saving…';
      try { const r = await api('PUT', `/v1/accounts/${account.id}/reply-knowledge`, { body: ta.value }); toast('Reply knowledge saved.'); show(r); loadHistory(); }
      catch (x) { error.replaceChildren(h('p', { class: 'rd-error' }, errMsg(x))); }
      finally { saving = false; e.target.textContent = 'Save'; }
    } }, 'Save')]);
  function show(r) {
    ta.value = r.body || '';
    const l = r.learning;
    meta.textContent = [r.updated_at ? `Last edited ${when(r.updated_at)}${r.updated_by ? ' by ' + r.updated_by : ''}.` : 'Not written yet.',
      l ? `Learned from ${l.examples} sent replies (${l.corrections} corrected AI drafts).` : ''].filter(Boolean).join(' ');
  }
  async function loadHistory() {
    try {
      const v = (await api('GET', `/v1/accounts/${account.id}/reply-knowledge/versions`)).data;
      history.lastChild.replaceChildren(...(v.length ? v.map((x) => h('div', { class: 'rk-version' },
        h('div', { class: 'small' }, h('b', {}, when(x.edited_at)), x.edited_by_name ? ' · ' + x.edited_by_name : ''),
        h('pre', {}, x.body || '(empty)'),
        h('button', { class: 'btn sm', type: 'button', onclick: () => { ta.value = x.body; ta.focus(); } }, 'Use this version'))) : [h('p', { class: 'small muted' }, 'No revisions yet.')]));
    } catch (x) { history.lastChild.replaceChildren(h('p', { class: 'rd-error' }, errMsg(x))); }
  }
  api('GET', `/v1/accounts/${account.id}/reply-knowledge`).then((r) => { show(r); }, (x) => error.replaceChildren(h('p', { class: 'rd-error' }, errMsg(x))));
  loadHistory();
  d.classList.add('rd-drawer');
  return d;
}
