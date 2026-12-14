// "Import from Google Drive" dialog: paste file or folder links shared
// "Anyone with the link"; photos and videos are imported one at a time with
// visible progress, and anything skipped says why.
export function driveImportDialog({ h, api, modal, toast, errMsg, inLibrary = true, onDone }) {
  const links = h('textarea', { rows: 4, 'aria-label': 'Google Drive links', placeholder: 'https://drive.google.com/drive/folders/…\nhttps://drive.google.com/file/d/…' });
  const list = h('ul', { class: 'di-list', 'aria-live': 'polite' });
  const note = h('p', { class: 'small muted' }, 'Share the files or folder as "Anyone with the link" first. Photos: JPG, PNG, HEIC, WEBP. Videos: MP4, MOV (up to 300 MB each). Up to 50 files per import.');
  let running = false, imported = 0;
  const start = h('button', { type: 'button', class: 'btn primary' }, 'Import');
  const close = h('button', { type: 'button', class: 'btn' }, 'Close');
  const row = (label, status, cls = '') => h('li', { class: cls }, h('span', { class: 'di-name' }, label), h('span', { class: 'small muted' }, status));
  start.addEventListener('click', async () => {
    if (running) return;
    const pasted = links.value.split(/\s+/).map((s) => s.trim()).filter(Boolean);
    if (!pasted.length) return toast('Paste at least one Google Drive link.', true);
    running = true; start.disabled = true; links.disabled = true;
    list.replaceChildren(row('Reading links…', ''));
    try {
      const { files, skipped } = await api('POST', '/v1/media/drive/resolve', { links: pasted });
      const rows = files.map((f) => row(f.name || 'Shared file', 'Waiting'));
      list.replaceChildren(...rows, ...skipped.map((x) => row(x.name, `Skipped: ${x.reason}`, 'skipped')));
      for (const [i, f] of files.entries()) {
        rows[i].lastChild.textContent = 'Downloading…';
        try {
          const m = await api('POST', '/v1/media/drive/import', { id: f.id, name: f.name, kind: f.kind, in_library: inLibrary });
          rows[i].className = 'done';
          rows[i].lastChild.textContent = `${m.type === 'video' ? 'Video' : 'Photo'} imported`;
          imported++;
        } catch (e) {
          rows[i].className = 'failed';
          rows[i].lastChild.textContent = errMsg(e);
        }
      }
      toast(`${imported} file${imported === 1 ? '' : 's'} imported from Google Drive.`, imported === 0);
    } catch (e) {
      list.replaceChildren(row('Could not read the links', errMsg(e), 'failed'));
    } finally {
      running = false; start.disabled = false; links.disabled = false;
    }
  });
  const d = modal('Import from Google Drive', h('div', { class: 'di-body' }, links, note, list), [close, start]);
  close.addEventListener('click', () => d.close());
  d.addEventListener('close', () => { if (imported) onDone?.(imported); });
  return d;
}
