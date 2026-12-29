// Reply Audit: who answered which customer, from which account, and how long
// after the customer wrote (DMs and comments). Data: GET /v1/reply-log.
export function fmtDuration(s) {
  if (s == null) return '—';
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

export function replyAuditPage({ h, api, errMsg, accounts }) {
  let rows = [], summary = [], stories = [];
  const when = (iso) => iso ? new Date(iso).toLocaleString('en-GB', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' }) + ' WIB' : '—';
  const account = h('select', { 'aria-label': 'Account' }, h('option', { value: '' }, 'All accounts'), accounts.map((a) => h('option', { value: a.id }, '@' + a.username)));
  const kind = h('select', { 'aria-label': 'Channel' }, [['', 'DMs and comments'], ['dm', 'Direct messages'], ['comment', 'Comments']].map(([v, l]) => h('option', { value: v }, l)));
  const range = h('select', { 'aria-label': 'Period' }, [['1', 'Today'], ['7', 'Last 7 days'], ['30', 'Last 30 days'], ['90', 'Last 90 days']].map(([v, l]) => h('option', { value: v, ...(v === '7' ? { selected: true } : {}) }, l)));
  const staff = h('select', { 'aria-label': 'Staff' }, h('option', { value: '' }, 'All staff'));
  const summaryBox = h('div', { class: 'ra-summary' });
  const listBox = h('div', { class: 'ra-list' });
  const storyBox = h('div', { class: 'ra-summary' });
  const tone = (s) => s == null ? '' : s <= 300 ? 'good' : s <= 3600 ? 'warn' : 'bad';
  function draw() {
    summaryBox.replaceChildren(...(summary.length ? summary.map((s) => h('div', { class: 'panel ra-card' },
      h('b', {}, s.name || 'Unknown'), s.branch ? h('span', { class: 'chip' }, s.branch) : null,
      h('div', { class: 'ra-points' }, h('strong', {}, String(s.kpi_points)), ' KPI points'),
      h('div', { class: 'ra-stat' }, h('span', {}, `${s.replies} replies (${s.scored_replies} scored)`), h('span', { class: tone(s.median_response_seconds) }, `median ${fmtDuration(s.median_response_seconds)}`), h('span', { class: 'muted' }, `average ${fmtDuration(s.average_response_seconds)}`)))) : []));
    storyBox.replaceChildren(...(stories.length ? stories.map((s) => h('div', { class: 'panel ra-card' },
      h('b', {}, s.name || 'Unknown'), s.branch ? h('span', { class: 'chip' }, s.branch) : null,
      h('div', { class: 'ra-points' }, h('strong', {}, String(s.stories)), s.target ? ` / ${s.target} Stories` : ' Stories'),
      h('div', { class: 'ra-stat' }, s.target ? h('span', { class: s.counted >= s.target ? 'good' : s.counted >= s.target / 2 ? 'warn' : 'bad' }, `${Math.round(Math.min(1, s.counted / s.target) * 100)}% of target (2 a day, ${s.days} ${s.days === 1 ? 'day' : 'days'})`) : h('span', { class: 'muted' }, 'No daily target')))) : [h('p', { class: 'muted' }, 'No Admins yet.')]));
    listBox.replaceChildren(rows.length ? h('div', { class: 'ra-table-wrap' }, h('table', { class: 'ra-table' },
      h('thead', {}, h('tr', {}, ['Replied', 'Staff', 'Account', 'Customer', 'Channel', 'Response time', 'Points', 'Reply'].map((x) => h('th', {}, x)))),
      h('tbody', {}, rows.map((r) => h('tr', {},
        h('td', {}, when(r.replied_at)),
        h('td', {}, h('b', {}, r.user_name || '—'), r.branch ? h('div', { class: 'small muted' }, r.branch) : null),
        h('td', {}, r.account_username ? '@' + r.account_username : '—'),
        h('td', {}, r.customer ? '@' + r.customer : '—'),
        h('td', {}, r.kind === 'dm' ? 'DM' : 'Comment', r.ai_draft ? h('div', { class: 'small muted' }, 'AI draft') : null),
        h('td', { class: tone(r.response_seconds), title: r.inbound_at ? 'Customer wrote ' + when(r.inbound_at) : '' }, fmtDuration(r.response_seconds)),
        h('td', {}, r.response_seconds == null ? h('span', { class: 'muted', title: 'Follow-up: no customer message was waiting' }, '—') : String(r.kpi_points)),
        h('td', { class: 'ra-text' }, r.text)))))) : h('div', { class: 'empty' }, 'No replies sent from LRMsmm in this period.'));
  }
  async function load() {
    const from = new Date(Date.now() - Number(range.value) * 864e5);
    if (range.value === '1') from.setTime(Date.parse(new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Jakarta' }) + 'T00:00:00+07:00'));
    const q = new URLSearchParams({ from: from.toISOString(), limit: '500', ...(account.value ? { account_id: account.value } : {}), ...(kind.value ? { kind: kind.value } : {}), ...(staff.value ? { user_id: staff.value } : {}) });
    try {
      const r = await api('GET', '/v1/reply-log?' + q);
      rows = r.data; summary = r.summary; stories = r.story_summary || [];
      if (!staff.value) staff.replaceChildren(h('option', { value: '' }, 'All staff'), ...summary.filter((s) => s.user_id).map((s) => h('option', { value: s.user_id }, s.name || s.user_id)));
      draw();
    } catch (e) { listBox.replaceChildren(h('p', { class: 'err-box' }, errMsg(e))); }
  }
  for (const el of [account, kind, range, staff]) el.addEventListener('change', load);
  load();
  return h('div', {},
    h('div', { class: 'row ra-filters' }, range, account, kind, staff),
    h('h2', { class: 'ra-h' }, 'By staff'), summaryBox,
    h('h2', { class: 'ra-h' }, 'Stories posted'), storyBox,
    h('h2', { class: 'ra-h' }, 'Replies'), listBox,
    h('p', { class: 'small muted' }, 'KPI points per reply that ends a customer\'s wait: within 5 minutes 10, within 15 minutes 7, within 1 hour 4, within 4 hours 2, within 24 hours 1, later 0. Follow-ups without a new customer message, and later replies to an already answered comment, score nothing.'),
    h('p', { class: 'small muted' }, 'Response time runs from the first customer message after the previous reply (DMs) or from the comment time, to the moment the reply was sent from LRMsmm. Replies sent in the Instagram app are not included.'));
}
