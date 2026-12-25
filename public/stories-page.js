// Story reposts: customer Stories that mention our accounts (from DMs). A
// repost publishes the same file as a Story now, on the mentioned account only.
// Data: GET /v1/stories/mentions, POST /v1/stories/repost.
export function storiesPage({ h, api, errMsg, accounts, modal, toast, inScope = () => true, onReload = () => {} }) {
  const ig = accounts.filter((a) => a.platform === 'instagram' && a.status !== 'expired');
  // Accounts come from the shared scope bar above the page.
  const when = (iso) => new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Jakarta', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) + ' WIB';
  const left = (iso) => { const m = Math.max(0, Math.round((Date.parse(iso) - Date.now()) / 60000)); return m >= 60 ? `${Math.floor(m / 60)}h left` : `${m}m left`; };
  const mentionsBox = h('div', { class: 'st-grid', 'aria-live': 'polite' });
  const card = (img, title, sub, onRepost, done) => h('figure', { class: 'st-card panel' },
    h('img', { src: img, alt: title, loading: 'lazy', referrerpolicy: 'no-referrer', onerror: (e) => { e.target.replaceWith(h('div', { class: 'st-missing' }, 'Preview unavailable')); } }),
    h('figcaption', {}, h('b', {}, title), h('span', { class: 'small muted' }, sub),
      done ? h('span', { class: 'ui-chip ok' }, 'Reposted') : h('button', { class: 'btn primary sm', type: 'button', onclick: onRepost }, 'Repost to Story')));

  function repost(source, accountId, accountUsername) {
    const error = h('div', { role: 'alert' });
    const requestId = 'repost-' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
    let busy = false;
    const d = modal('Repost to Story', h('div', {},
      h('p', {}, 'Publishes now as an Instagram Story on ', h('b', {}, '@' + accountUsername), ', the account this customer mentioned.'),
      h('p', { class: 'small muted' }, 'A customer Story is only reposted to the account it mentions. Only repost Stories you have permission to share.'), error), [
      h('button', { class: 'btn', type: 'button', onclick: () => d.close() }, 'Cancel'),
      h('button', { class: 'btn primary', type: 'button', onclick: async (e) => {
        if (busy) return;
        busy = true; e.target.textContent = 'Reposting…';
        try { await api('POST', '/v1/stories/repost', { request_id: requestId, source, account_ids: [accountId] }); d.close(); toast('Story is being published.'); load(); }
        catch (x) { error.replaceChildren(h('p', { class: 'rd-error' }, errMsg(x))); e.target.textContent = 'Repost now'; }
        finally { busy = false; }
      } }, 'Repost now')]);
  }

  let gen = 0;
  async function load() {
    const my = ++gen;
    mentionsBox.replaceChildren(h('p', { class: 'muted' }, 'Loading…'));
    try {
      const m = (await api('GET', '/v1/stories/mentions')).data.filter((x) => inScope(x));
      if (my !== gen) return;
      mentionsBox.replaceChildren(...(m.length ? m.map((x) => card(x.url, '@' + (x.customer || 'customer'), `mentioned @${x.account_username} · ${when(x.received_at)} · ${left(x.expires_at)}`, () => repost(x.source, x.account_id, x.account_username), !!x.reposted_post_id))
        : [h('div', { class: 'empty' }, 'No Story mentions in the last 24 hours. When a customer mentions your account in their Story, it appears here.')]));
    } catch (x) { if (my === gen) mentionsBox.replaceChildren(h('p', { class: 'rd-error' }, errMsg(x))); }
  }
  onReload(load);
  load();
  return h('div', { class: 'st-page' },
    h('div', { class: 'st-filters' }, ig.length ? null : h('p', { class: 'small muted' }, 'No Instagram account is available to you yet. Ask an Owner for access.'), h('button', { class: 'btn', type: 'button', onclick: load }, 'Refresh')),
    h('section', {}, h('h2', {}, 'Customer Stories that mention you'), h('p', { class: 'small muted' }, 'Instagram keeps these for 24 hours. Repost while they are live.'), mentionsBox));
}
