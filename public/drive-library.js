// Google Drive as a media source (service account, read-only).
// - driveSettingsPanel: Owner panel on API & AI (key file + folders per account).
// - driveBrowser: browse connected folders (all pages, search, filters, Refresh).
// - drivePickDialog: choose Drive files in New Post / generator; the server
//   keeps its own copy of each chosen file (HEIC becomes JPG).
const fmtSize = (n) => (n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : n >= 1e6 ? (n / 1e6).toFixed(1) + ' MB' : Math.max(1, Math.round(n / 1e3)) + ' KB');
const ago = (iso) => (iso ? new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Jakarta' }).format(new Date(iso)) + ' WIB' : 'never');

export function driveSettingsPanel({ h, api, toast, errMsg, accounts = () => [], loadAccounts = async () => {} }) {
  const status = h('p', { class: 'muted small', style: 'overflow-wrap:anywhere' }, 'Loading…');
  const file = h('input', { type: 'file', accept: 'application/json,.json', 'aria-label': 'Service account key file (JSON)' });
  const folders = h('div', { class: 'gd-folders' });
  const account = h('select', { 'aria-label': 'Account for the folder' });
  const link = h('input', { 'aria-label': 'Google Drive folder link', placeholder: 'https://drive.google.com/drive/folders/…', maxlength: 400 });
  let email = null;
  const accountName = (id) => { const a = accounts().find((x) => x.id === id); return a ? `@${a.username}${a.brand ? ' · ' + a.brand : ''}` : id; };
  function showStatus(s) {
    email = s.client_email;
    status.textContent = s.configured ? `Connected as ${s.client_email}${s.project_id ? ` (project ${s.project_id})` : ''}. Share each brand folder with this address as Viewer.` : 'Not connected. Upload the JSON key of a Google Cloud service account with the Drive API enabled.';
    remove.hidden = !s.configured;
  }
  async function loadFolders() {
    try {
      const { data } = await api('GET', '/v1/drive/folders');
      folders.replaceChildren(...(data.length ? data.map((f) => h('div', { class: 'gd-folder' },
        h('div', {}, h('strong', {}, f.name), h('div', { class: 'small muted' }, `${accountName(f.account_id)} · ${f.file_count} photos and videos · synced ${ago(f.last_sync_at)}`),
          f.last_error ? h('div', { class: 'small err-text', role: 'status' }, f.last_error) : null),
        h('div', { class: 'row' },
          h('button', { type: 'button', class: 'btn sm', onclick: async (e) => { e.currentTarget.disabled = true; try { await api('POST', '/v1/drive/sync', { folder_id: f.id }); toast(`"${f.name}" refreshed.`); } catch (x) { toast(errMsg(x), true); } loadFolders(); } }, 'Refresh'),
          h('button', { type: 'button', class: 'btn sm ghost', onclick: async (e) => { e.currentTarget.disabled = true; try { await api('DELETE', '/v1/drive/folders/' + encodeURIComponent(f.id)); toast('Folder disconnected. Nothing in Google Drive was changed.'); } catch (x) { toast(errMsg(x), true); } loadFolders(); } }, 'Disconnect')))) : [h('p', { class: 'small muted' }, 'No folders connected yet.')]));
    } catch (e) { folders.replaceChildren(h('p', { class: 'small err-text' }, errMsg(e))); }
  }
  const save = h('button', { type: 'button', class: 'btn primary', onclick: async () => {
    const f = file.files?.[0];
    if (!f) return toast('Choose the service account key file (.json) first.', true);
    if (f.size > 20000) return toast('That file is too large to be a service account key.', true);
    save.disabled = true;
    try { showStatus(await api('PUT', '/v1/drive/settings', { key_json: await f.text() })); file.value = ''; toast('Google Drive connected.'); }
    catch (e) { toast(errMsg(e), true); } finally { save.disabled = false; }
  } }, 'Save key');
  const remove = h('button', { type: 'button', class: 'btn ghost', hidden: true, onclick: async () => {
    try { showStatus(await api('DELETE', '/v1/drive/settings')); toast('Key removed. Copies already made for posts are kept.'); } catch (e) { toast(errMsg(e), true); }
  } }, 'Remove key');
  const add = h('button', { type: 'button', class: 'btn primary', onclick: async () => {
    if (!account.value) return toast('Choose an account first.', true);
    if (!link.value.trim()) return toast('Paste the folder link first.', true);
    add.disabled = true; add.textContent = 'Reading folder…';
    try { const f = await api('POST', '/v1/drive/folders', { account_id: account.value, link: link.value.trim() }); link.value = ''; toast(f.last_error ? f.last_error : `"${f.name}" connected: ${f.file_count} photos and videos.`, !!f.last_error); }
    catch (e) { toast(errMsg(e).replace('the service account', email || 'the service account'), true); }
    finally { add.disabled = false; add.textContent = 'Connect folder'; loadFolders(); }
  } }, 'Connect folder');
  const fillAccounts = () => account.replaceChildren(h('option', { value: '' }, 'Choose account'), ...accounts().map((a) => h('option', { value: a.id }, accountName(a.id))));
  fillAccounts();
  Promise.resolve(loadAccounts()).then(() => { fillAccounts(); loadFolders(); }, () => {});
  api('GET', '/v1/drive/settings').then(showStatus, (e) => { status.textContent = errMsg(e); });
  loadFolders();
  const panel = h('section', { class: 'panel wh-panel' },
    h('h2', {}, 'Google Drive media'),
    h('p', { class: 'muted small' }, 'Brand folders stay private: share them with the service account as Viewer. LRMsmm only reads; it never deletes, moves or changes anything in Drive. The key is stored encrypted and never shown again.'),
    status, h('label', { class: 'field' }, h('span', {}, 'Service account key (JSON)'), file), h('div', { class: 'row end' }, remove, save),
    h('h3', {}, 'Folders'), folders,
    h('div', { class: 'gd-add' }, h('label', { class: 'field' }, h('span', {}, 'Account'), account), h('label', { class: 'field' }, h('span', {}, 'Folder link'), link), h('div', { class: 'row end' }, add)));
  return { panel, refresh: () => { fillAccounts(); loadFolders(); } };
}

/**
 * Browse Drive files of the accounts the user can access.
 * pick: null for the library page; otherwise { multiple, type, onChange(selected[]) }.
 */
export function driveBrowser({ h, api, toast, errMsg, accounts = () => [], accountId = '', pick = null }) {
  const q = h('input', { type: 'search', 'aria-label': 'Search file names', placeholder: 'Search file name or folder' });
  const account = h('select', { 'aria-label': 'Account' });
  const brand = h('select', { 'aria-label': 'Brand' });
  const folder = h('select', { 'aria-label': 'Folder' });
  const type = h('select', { 'aria-label': 'Type' }, h('option', { value: '' }, 'Photos and videos'), h('option', { value: 'image' }, 'Photos'), h('option', { value: 'video' }, 'Videos'));
  if (pick?.type) { type.value = pick.type; type.disabled = true; }
  const grid = h('div', { class: 'gd-grid', role: pick ? 'listbox' : 'list', 'aria-multiselectable': pick?.multiple ? 'true' : undefined, 'aria-label': 'Google Drive files' });
  const more = h('button', { type: 'button', class: 'btn', hidden: true }, 'Load more');
  const count = h('span', { class: 'small muted', role: 'status' });
  const refresh = h('button', { type: 'button', class: 'btn' }, 'Refresh');
  const selected = new Map();
  let cursor = null, seq = 0, folderList = [], shown = 0, timer = 0;
  const accs = () => accounts();
  account.replaceChildren(h('option', { value: '' }, 'All accounts'), ...accs().map((a) => h('option', { value: a.id }, '@' + a.username)));
  account.value = accountId || '';
  const brands = [...new Set(accs().map((a) => a.brand).filter(Boolean))].sort();
  brand.replaceChildren(h('option', { value: '' }, 'All brands'), ...brands.map((b) => h('option', { value: b }, b)));
  brand.hidden = brands.length < 2;
  async function loadFolders() {
    try { folderList = (await api('GET', '/v1/drive/folders' + (account.value ? '?account_id=' + encodeURIComponent(account.value) : ''))).data; } catch { folderList = []; }
    folder.replaceChildren(h('option', { value: '' }, 'All folders'), ...folderList.map((f) => h('option', { value: f.id }, f.name)));
  }
  function card(f) {
    const label = `${f.name}${f.path ? ' · ' + f.path : ''}`;
    const el = h(pick ? 'button' : 'div', { class: 'gd-card', ...(pick ? { type: 'button', role: 'option', 'aria-selected': selected.has(f.id) ? 'true' : 'false' } : { role: 'listitem' }), title: label },
      h('div', { class: 'gd-thumb' }, h('img', { src: f.thumb_url, alt: '', loading: 'lazy', onerror: (e) => e.currentTarget.replaceWith(h('span', { class: 'small muted' }, f.type === 'video' ? 'Video' : 'No preview')) }),
        f.type === 'video' ? h('span', { class: 'gd-badge' }, 'Video') : f.heic ? h('span', { class: 'gd-badge' }, 'HEIC') : null),
      h('div', { class: 'gd-name' }, f.name), h('div', { class: 'small muted' }, [f.path || 'Top folder', fmtSize(f.size_bytes)].join(' · ')));
    if (pick) el.addEventListener('click', () => {
      if (!pick.multiple) { selected.clear(); grid.querySelectorAll('[aria-selected="true"]').forEach((x) => x.setAttribute('aria-selected', 'false')); }
      if (selected.has(f.id)) selected.delete(f.id); else selected.set(f.id, f);
      el.setAttribute('aria-selected', selected.has(f.id) ? 'true' : 'false');
      pick.onChange?.([...selected.values()]);
    });
    return el;
  }
  async function load(reset) {
    const token = ++seq;
    if (reset) { cursor = null; shown = 0; grid.replaceChildren(); }
    const p = new URLSearchParams();
    for (const [k, el] of [['account_id', account], ['brand', brand], ['folder_id', folder], ['type', type]]) if (el.value) p.set(k, el.value);
    if (q.value.trim()) p.set('q', q.value.trim());
    if (cursor) p.set('cursor', cursor);
    grid.setAttribute('aria-busy', 'true');
    try {
      const r = await api('GET', '/v1/drive/files?' + p);
      if (token !== seq) return;
      grid.append(...r.data.map(card));
      shown += r.data.length; cursor = r.next_cursor; more.hidden = !cursor;
      count.textContent = shown ? `${shown}${cursor ? '+' : ''} files` : folderList.length ? 'No files match.' : 'No Google Drive folder is connected for these accounts yet.';
    } catch (e) { if (token === seq) count.textContent = errMsg(e); }
    finally { if (token === seq) grid.removeAttribute('aria-busy'); }
  }
  more.addEventListener('click', () => load(false));
  refresh.addEventListener('click', async () => {
    refresh.disabled = true; refresh.textContent = 'Refreshing…';
    try { const r = await api('POST', '/v1/drive/sync', { ...(account.value ? { account_id: account.value } : {}), ...(folder.value ? { folder_id: folder.value } : {}) }); const bad = r.data.find((x) => x.error); if (bad) toast(bad.error, true); else toast('Up to date with Google Drive.'); }
    catch (e) { toast(errMsg(e), true); }
    finally { refresh.disabled = false; refresh.textContent = 'Refresh'; await loadFolders(); load(true); }
  });
  account.addEventListener('change', async () => { await loadFolders(); load(true); });
  for (const el of [brand, folder, type]) el.addEventListener('change', () => load(true));
  q.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(() => load(true), 300); });
  const element = h('div', { class: 'gd-browser' },
    h('div', { class: 'gd-filters' }, q, account, brand, folder, type, refresh), count, grid, h('div', { class: 'row center' }, more));
  loadFolders().then(() => load(true));
  return { element, selected: () => [...selected.values()], reload: () => load(true), dispose: () => clearTimeout(timer) };
}

/** Choose Drive files; resolves to server media copies (array) or null if cancelled. */
export function drivePickDialog({ h, api, toast, errMsg, modal, accounts, accountId = '', multiple = true, type = '', title = 'Choose from Google Drive' }) {
  return new Promise((resolve) => {
    let done = false, chosen = [];
    const use = h('button', { type: 'button', class: 'btn primary', disabled: true }, 'Use selected');
    const cancel = h('button', { type: 'button', class: 'btn' }, 'Cancel');
    const progress = h('p', { class: 'small muted', role: 'status' });
    const browser = driveBrowser({ h, api, toast, errMsg, accounts, accountId, pick: { multiple, type, onChange: (s) => { chosen = s; use.disabled = !s.length; use.textContent = s.length > 1 ? `Use ${s.length} files` : 'Use selected'; } } });
    const d = modal(title, h('div', {}, browser.element, progress), [cancel, use]);
    d.classList.add('gd-dialog');
    cancel.addEventListener('click', () => d.close());
    use.addEventListener('click', async () => {
      use.disabled = true; cancel.disabled = true;
      const out = [];
      for (const [i, f] of chosen.entries()) {
        progress.textContent = `Preparing ${i + 1} of ${chosen.length}: ${f.name}…`;
        try { out.push(await api('POST', `/v1/drive/files/${encodeURIComponent(f.id)}/use`, accountId ? { account_id: accountId } : {})); }
        catch (e) { toast(errMsg(e), true); }
      }
      done = true; browser.dispose(); d.close(); resolve(out);
    });
    d.addEventListener('close', () => { browser.dispose(); if (!done) resolve(null); });
  });
}

/** Full page: Media Library → Google Drive. */
export function driveLibraryPage({ h, api, toast, errMsg, accounts }) {
  const browser = driveBrowser({ h, api, toast, errMsg, accounts });
  return { element: browser.element, dispose: browser.dispose };
}
