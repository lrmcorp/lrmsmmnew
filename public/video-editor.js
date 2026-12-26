// Video Editor page: raw clips (uploads or public Google Drive links) in, one
// edited 1080x1920 reel out, delivered to Drafts. The server does the editing;
// this page collects the inputs and follows the jobs.
export function videoEditorPage({ h, api, toast, errMsg, icon, uploadFile, accounts, pagehead, modal }) {
  let disposed = false, pollTimer = null;
  const clips = [];            // { file, media, progress, el, error }
  const state = { music: [], jobs: [] };

  // ---------- form ----------
  const account = h('select', { 'aria-label': 'Account' }, accounts.map((a) => h('option', { value: a.id }, '@' + (a.username || a.name || a.id))));
  const brief = h('textarea', { rows: 3, maxlength: 4000, placeholder: 'What is this video about? e.g. "Opening day of our new Reformer studio: energetic, show the space and the first class, end with booking link in bio."' });
  const links = h('textarea', { rows: 2, placeholder: 'One Google Drive file or folder link per line (shared "Anyone with the link"); photos and videos' });
  const length = h('select', { 'aria-label': 'Target length' }, [15, 30, 45, 60, 90].map((s) => h('option', { value: s, ...(s === 30 ? { selected: true } : {}) }, `${s} seconds`)));
  const language = h('select', { 'aria-label': 'Text language' }, [['id', 'Bahasa Indonesia'], ['en', 'English'], ['mixed', 'Mixed ID/EN']].map(([v, l]) => h('option', { value: v }, l)));
  const subtitles = h('input', { type: 'checkbox' });
  const style = h('select', { 'aria-label': 'Animation style' }, h('option', { value: 'motion' }, 'Motion graphics: animated titles and captions'), h('option', { value: 'clean' }, 'Clean cuts: simple, fast'));
  const musicSelect = h('select', { 'aria-label': 'Music' });
  const clipList = h('div', { class: 've-clips' });
  const clipInput = h('input', { type: 'file', accept: 'video/mp4,video/quicktime,image/jpeg,image/png,.mp4,.mov,.jpg,.jpeg,.png', multiple: true, class: 've-hidden', 'aria-label': 'Add photos and video clips' });
  const musicInput = h('input', { type: 'file', accept: 'audio/*,.mp3,.m4a,.aac,.wav', class: 've-hidden', 'aria-label': 'Upload music' });
  const submit = h('button', { class: 'btn primary', type: 'submit' }, icon('sparkles'), 'Create video');

  function drawMusic() {
    const current = musicSelect.value;
    musicSelect.replaceChildren(h('option', { value: '' }, 'No music (original sound)'), ...state.music.map((m) => h('option', { value: m.id }, `${m.name} · ${Math.round(m.duration_ms / 1000)} s`)));
    if (state.music.some((m) => m.id === current)) musicSelect.value = current;
  }
  function drawClips() {
    clipList.replaceChildren(...clips.map((c, i) => {
      const bar = h('div', { class: 'progress' }, h('i', { style: { width: `${Math.round((c.media ? 1 : c.progress) * 100)}%` } }));
      return h('div', { class: 've-clip' + (c.error ? ' error' : '') },
        icon(/^image\//.test(c.file.type) ? 'photograph' : 'film'),
        h('div', { class: 've-clip-name' }, h('strong', {}, c.file.name), h('span', { class: 'muted' }, c.error ? c.error : c.media ? (c.media.type === 'image' ? 'Photo · ready' : `${Math.round((c.media.duration_ms || 0) / 1000)} s · ready`) : `Uploading ${Math.round(c.progress * 100)}%`), c.media || c.error ? null : bar),
        h('button', { type: 'button', class: 'btn sm ghost', 'aria-label': `Remove ${c.file.name}`, onclick: () => { clips.splice(i, 1); drawClips(); } }, icon('x')));
    }));
  }
  async function addClips(files) {
    for (const file of files) {
      if (clips.length >= 30) { toast('Up to 30 photos and clips per video.', true); break; }
      const c = { file, media: null, progress: 0, error: null };
      clips.push(c); drawClips();
      try { c.media = await uploadFile(file, { inLibrary: false, onProgress: (p) => { c.progress = p; if (!disposed) drawClips(); } }); }
      catch (e) { c.error = errMsg(e); }
      if (!disposed) drawClips();
    }
  }
  clipInput.addEventListener('change', () => { addClips([...clipInput.files]); clipInput.value = ''; });
  musicInput.addEventListener('change', async () => {
    const file = musicInput.files[0]; musicInput.value = '';
    if (!file) return;
    if (file.size > 30 * 1024 * 1024) return toast('Music files are limited to 30 MB.', true);
    try {
      const res = await fetch('/v1/video-music', { method: 'POST', headers: { 'X-File-Name': encodeURIComponent(file.name) }, body: file, credentials: 'same-origin' });
      const j = await res.json().catch(() => ({}));
      if (!res.ok) throw Object.assign(new Error(j.error?.message || 'Upload failed.'), { code: j.error?.code });
      state.music.unshift(j); drawMusic(); musicSelect.value = j.id;
      toast(`Music "${j.name}" added.`);
    } catch (e) { toast(errMsg(e), true); }
  });

  const form = h('form', { class: 'panel ve-form', onsubmit: async (e) => {
    e.preventDefault();
    if (clips.some((c) => !c.media && !c.error)) return toast('Wait until every clip has finished uploading.', true);
    const ids = clips.filter((c) => c.media).map((c) => c.media.id);
    const driveLinks = links.value.split(/\s+/).map((s) => s.trim()).filter(Boolean);
    if (!ids.length && !driveLinks.length) return toast('Add at least one photo, clip or Google Drive link.', true);
    const cost = subtitles.checked ? 'Your AI agents plan the edit, and OpenAI transcribes the speech for subtitles (your own API keys).' : 'Your AI agents plan the edit (your own API keys or plan).';
    const ok = await new Promise((resolve) => {
      let settled = false;
      const finish = (v) => { if (!settled) { settled = true; resolve(v); } };
      const d = modal('Create this video?', h('p', {}, cost, ' Rendering runs on the server and may take a few minutes. The result goes to Drafts for your review; nothing is published.'), [
        h('button', { type: 'button', class: 'btn', onclick: () => { finish(false); d.close(); } }, 'Cancel'),
        h('button', { type: 'button', class: 'btn primary', onclick: () => { finish(true); d.close(); } }, 'Create video')]);
      d.addEventListener('close', () => finish(false));
    });
    if (!ok) return;
    submit.disabled = true;
    try {
      await api('POST', '/v1/video-jobs', { request_id: crypto.randomUUID(), account_id: account.value, brief: brief.value.trim(), target_seconds: Number(length.value), language: language.value, subtitles: subtitles.checked, style: style.value, clip_media_ids: ids, drive_links: driveLinks, music_id: musicSelect.value || null, confirm_cost: true });
      toast('Video queued. You can leave this page; it keeps rendering.');
      clips.length = 0; drawClips(); links.value = ''; brief.value = '';
      await refresh();
    } catch (err) { toast(errMsg(err), true); }
    finally { submit.disabled = false; }
  } },
  h('h2', {}, icon('upload'), 'New video'),
  h('label', { class: 'field' }, 'Account', account),
  h('div', { class: 'field' }, h('span', {}, 'Photos and video clips (JPG, PNG, MP4, MOV; up to 30)'), clipList,
    h('button', { type: 'button', class: 'btn', onclick: () => clipInput.click() }, icon('plus'), 'Add photos or clips'), clipInput),
  h('label', { class: 'field' }, 'Or Google Drive links', links),
  h('label', { class: 'field' }, 'Brief (optional, recommended)', brief),
  h('div', { class: 've-row' },
    h('label', { class: 'field' }, 'Length', length),
    h('label', { class: 'field' }, 'On-screen text', language)),
  h('label', { class: 'field' }, 'Animation', style),
  h('div', { class: 'field' }, h('span', {}, 'Music'), h('div', { class: 've-row' }, musicSelect, h('button', { type: 'button', class: 'btn', onclick: () => musicInput.click() }, icon('upload'), 'Upload music')), musicInput,
    h('span', { class: 'muted' }, 'Use music you have the rights to. It is cut to length, faded, ducked under speech, and cuts land on its beat.')),
  h('label', { class: 've-check' }, subtitles, h('span', {}, h('strong', {}, 'Word-by-word subtitles'), h('span', { class: 'muted' }, ' from the speech in your clips (OpenAI transcription).'))),
  h('div', { class: 'row end' }, submit));

  // ---------- jobs ----------
  const jobsBox = h('div', { class: 've-jobs' });
  const statusLabel = { queued: 'Waiting', running: 'Editing', done: 'Ready in Drafts', failed: 'Failed', cancelled: 'Stopped' };
  function jobCard(j) {
    const act = (label, fn, cls = 'btn sm') => h('button', { type: 'button', class: cls, onclick: async () => { try { await fn(); await refresh(); } catch (e) { toast(errMsg(e), true); } } }, label);
    const acts = [];
    if (['queued', 'running'].includes(j.status)) acts.push(act('Stop', () => api('POST', `/v1/video-jobs/${j.id}/cancel`)));
    if (['failed', 'cancelled'].includes(j.status)) acts.push(act('Retry', () => api('POST', `/v1/video-jobs/${j.id}/retry`), 'btn sm primary'));
    if (j.status === 'done') acts.push(h('a', { class: 'btn sm primary', href: '#/generator/drafts' }, 'Open Drafts'));
    if (!['queued', 'running'].includes(j.status)) acts.push(act('Remove', () => api('DELETE', `/v1/video-jobs/${j.id}`), 'btn sm ghost danger'));
    const acc = accounts.find((a) => a.id === j.account_id);
    return h('article', { class: `panel ve-job ${j.status}` },
      h('div', { class: 've-job-head' },
        h('div', {}, h('strong', {}, j.title || (j.brief ? j.brief.slice(0, 80) : 'Untitled video')), h('div', { class: 'muted' }, `${acc ? '@' + acc.username + ' · ' : ''}${j.target_seconds} s target · ${new Date(j.created_at).toLocaleString('en-GB', { timeZone: 'Asia/Jakarta', dateStyle: 'medium', timeStyle: 'short' })} WIB`)),
        h('span', { class: `chip ve-status ${j.status}` }, statusLabel[j.status] || j.status)),
      ['queued', 'running'].includes(j.status) ? h('div', {}, h('div', { class: 'muted' }, j.stage || 'Waiting'), h('div', { class: 'progress', role: 'progressbar', 'aria-valuenow': Math.round(j.progress * 100), 'aria-valuemin': 0, 'aria-valuemax': 100 }, h('i', { style: { width: `${Math.max(3, Math.round(j.progress * 100))}%` } }))) : null,
      j.error ? h('p', { class: 've-error' }, j.error) : null,
      j.output?.url ? h('video', { class: 've-preview', src: j.output.url + '#t=0.5', controls: true, playsinline: true, preload: 'metadata' }) : null,
      j.status === 'done' && j.engine ? h('p', { class: 'small muted' }, `${({ remotion: 'Rendered with Remotion motion graphics', hyperframes: 'Rendered with HyperFrames' })[j.engine] || 'Standard render'}${j.duration_seconds ? ` · ${Number(j.duration_seconds).toFixed(1)} s` : ''}${Number.isFinite(j.review?.lufs) ? ` · ${j.review.lufs.toFixed(1)} LUFS` : ''} · final check done`) : null,
      j.status === 'done' && j.caption ? h('details', {}, h('summary', {}, 'Caption'), h('p', { class: 've-caption' }, j.caption)) : null,
      j.notes?.length ? h('ul', { class: 've-notes muted' }, j.notes.map((n) => h('li', {}, n))) : null,
      h('div', { class: 'row' }, acts));
  }
  function drawJobs() {
    jobsBox.replaceChildren(...(state.jobs.length ? state.jobs.map(jobCard) : [h('div', { class: 'empty' }, 'No videos yet. Add photos or clips above and press Create video.')]));
  }
  async function refresh() {
    try { state.jobs = (await api('GET', '/v1/video-jobs')).data; } catch { return; }
    if (disposed) return;
    drawJobs();
    clearTimeout(pollTimer);
    if (state.jobs.some((j) => ['queued', 'running'].includes(j.status))) pollTimer = setTimeout(refresh, 3000);
  }

  const view = h('div', {},
    pagehead('Video Editor', 'Upload photos and raw clips, or paste Google Drive links. LRMsmm picks the best moments, gives photos a slow zoom, cuts them to the beat, adds text and subtitles, and puts one 1080×1920 reel in Drafts.'),
    accounts.length ? h('div', { class: 've-layout' }, form, h('section', { class: 've-side', 'aria-label': 'Videos' }, h('h2', {}, 'Your videos'), jobsBox))
      : h('div', { class: 'panel empty' }, 'Connect or get access to an Instagram account first.'));
  api('GET', '/v1/video-music').then((r) => { state.music = r.data; drawMusic(); }).catch(() => {});
  drawMusic(); drawClips(); refresh();
  return { view, dispose: () => { disposed = true; clearTimeout(pollTimer); } };
}
