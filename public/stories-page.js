// Story reposts: customer Stories that mention our accounts (from DMs) and our
// own accounts' live Stories. Repost publishes the same file as a Story now.
// Data: GET /v1/stories/mentions, GET /v1/stories/live, POST /v1/stories/repost.
export function storiesPage({ h, api, errMsg, accounts, modal, toast }) {
  const ig = accounts.filter((a) => a.platform === 'instagram' && a.status !== 'expired');
  const when = (iso) => new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + ' WIB';
  const left = (iso) => { const m = Math.max(0, Math.round((Date.parse(iso) - Date.now()) / 60000)); return m >= 60 ? `${Math.floor(m / 60)}h left` : `${m}m left`; };
  const account = h('select', { 'aria-label': 'Account' }, h('option', { value: '' }, 'All Instagram accounts'), ig.map((a) => h('option', { value: a.id }, '@' + a.username)));
  const mentionsBox = h('div', { class: 'st-grid', 'aria-live': 'polite' });
  const liveBox = h('div', { class: 'st-grid', 'aria-live': 'polite' });
  const card = (img, title, sub, onRepost) => h('figure', { class: 'st-card panel' },
    h('img', { src: img, alt: title, loading: 'lazy', referrerpolicy: 'no-referrer', onerror: (e) => { e.target.replaceWith(h('div', { class: 'st-missing' }, 'Preview unavailable')); } }),
    h('figcaption', {}, h('b', {}, title), h('span', { class: 'small muted' }, sub),
      h('button', { class: 'btn primary sm', type: 'button', onclick: onRepost }, 'Repost to Story')));

  function repost(source, defaultIds) {
    const picked = new Set(defaultIds);
    const error = h('div', { role: 'alert' });
    const list = h('div', { class: 'st-pick' }, ig.map((a) => h('label', { class: 'st-pick-row' },
      h('input', { type: 'checkbox', checked: picked.has(a.id), onchange: (e) => e.target.checked ? picked.add(a.id) : picked.delete(a.id) }), ' @' + a.username)));
    const requestId = 'repost-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    let busy = false;
    const d = modal('Repost to Story', h('div', {}, h('p', { class: 'small muted' }, 'Publishes now as an Instagram Story on each selected account. Only repost Stories you have permission to share.'), list, error), [
      h('button', { class: 'btn', type: 'button', onclick: () => d.close() }, 'Cancel'),
      h('button', { class: 'btn primary', type: 'button', onclick: async (e) => {
        if (busy) return;
        if (!picked.size) { error.replaceChildren(h('p', { class: 'rd-error' }, 'Choose at least one account.')); return; }
        busy = true; e.target.textContent = 'Reposting…';
        try { await api('POST', '/v1/stories/repost', { request_id: requestId, source, account_ids: [...picked] }); d.close(); toast('Story is being published.'); }
        catch (x) { error.replaceChildren(h('p', { class: 'rd-error' }, errMsg(x))); e.target.textContent = 'Repost now'; }
        finally { busy = false; }
      } }, 'Repost now')]);
  }

  let gen = 0;
  async function load() {
    const my = ++gen;
    mentionsBox.replaceChildren(h('p', { class: 'muted' }, 'Loading…'));
    liveBox.replaceChildren(h('p', { class: 'muted' }, 'Loading…'));
    const aid = account.value;
    try {
      const m = (await api('GET', '/v1/stories/mentions' + (aid ? '?account_id=' + encodeURIComponent(aid) : ''))).data;
      if (my !== gen) return;
      mentionsBox.replaceChildren(...(m.length ? m.map((x) => card(x.url, '@' + (x.customer || 'customer'), `mentioned @${x.account_username} · ${when(x.received_at)} · ${left(x.expires_at)}`, () => repost(x.source, [x.account_id])))
        : [h('div', { class: 'empty' }, 'No Story mentions in the last 24 hours. When a customer mentions your account in their Story, it appears here.')]));
    } catch (x) { if (my === gen) mentionsBox.replaceChildren(h('p', { class: 'rd-error' }, errMsg(x))); }
    const targets = aid ? ig.filter((a) => a.id === aid) : ig;
    const live = [];
    for (const a of targets) {
      try { for (const s of (await api('GET', '/v1/stories/live?account_id=' + encodeURIComponent(a.id))).data) live.push({ ...s, a }); }
      catch (x) { live.push({ error: errMsg(x), a }); }
      if (my !== gen) return;
    }
    liveBox.replaceChildren(...(live.length ? live.map((s) => s.error ? h('p', { class: 'small muted' }, `@${s.a.username}: ${s.error}`)
      : card(s.media_type === 'VIDEO' ? (s.thumbnail_url || s.media_url) : s.media_url, '@' + s.a.username, `${s.media_type === 'VIDEO' ? 'Video' : 'Photo'} · ${when(s.timestamp)}`, () => repost(s.source, ig.filter((x) => x.id !== s.a.id).map((x) => x.id))))
      : [h('div', { class: 'empty' }, 'None of these accounts has a live Story right now.')]));
  }
  account.onchange = load;
  load();
  return h('div', { class: 'st-page' },
    h('div', { class: 'st-filters' }, account, h('button', { class: 'btn', type: 'button', onclick: load }, 'Refresh')),
    h('section', {}, h('h2', {}, 'Customer Stories that mention you'), h('p', { class: 'small muted' }, 'Instagram keeps these for 24 hours. Repost while they are live.'), mentionsBox),
    h('section', {}, h('h2', {}, 'Your live Stories'), h('p', { class: 'small muted' }, 'Share a Story from one account to your other accounts.'), liveBox));
}
