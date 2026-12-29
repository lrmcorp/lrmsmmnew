// Post Story: one photo or video, posted now as an Instagram Story with the
// branch name drawn into it. Used by Admins for instructor session recordings.
// Data: GET /v1/stories/post-now/defaults, POST /v1/stories/post-now,
// GET /v1/stories/post-now/:id. The file is removed from the server once live.
export function storyPostPage({ h, api, errMsg, uploadFile, toast }) {
  let defaults = null, file = null, previewUrl = null, poll = null, busy = false, stopped = false;
  const accountSel = h('select', { id: 'sp-account', 'aria-label': 'Instagram account' });
  const label = h('input', { id: 'sp-label', maxlength: 40, autocomplete: 'off', placeholder: 'Daily Dose Green Garden' });
  const fileInput = h('input', { type: 'file', accept: 'video/mp4,video/quicktime,image/jpeg,image/png', class: 'sp-file-input', id: 'sp-file' });
  const pickBtn = h('label', { for: 'sp-file', class: 'btn sp-pick' }, 'Choose video or photo');
  const fileName = h('span', { class: 'small muted', 'aria-live': 'polite' }, 'No file chosen');
  const preview = h('div', { class: 'sp-preview', 'aria-hidden': 'true' });
  const labelPreview = h('span', { class: 'sp-label-preview' });
  const progress = h('div', { class: 'progress', hidden: true }, h('i'));
  const status = h('p', { class: 'sp-status', role: 'status', 'aria-live': 'polite' });
  const today = h('p', { class: 'sp-today' });
  const submit = h('button', { type: 'submit', class: 'btn primary sp-submit' }, 'Post Story now');

  const accountFor = () => defaults?.accounts.find((a) => a.id === accountSel.value);
  function drawToday() {
    if (!defaults) return;
    const n = defaults.today, target = defaults.target_per_day;
    today.replaceChildren(h('b', {}, `${n} / ${target}`), n >= target ? ' Stories posted today. Target reached.' : ` Stories posted today. Target: ${target} a day.`);
    today.className = 'sp-today ' + (n >= target ? 'good' : 'warn');
  }
  function drawLabel() {
    labelPreview.textContent = label.value.trim();
    labelPreview.hidden = !label.value.trim();
  }
  function setFile(f) {
    file = f || null;
    if (previewUrl) URL.revokeObjectURL(previewUrl);
    previewUrl = file ? URL.createObjectURL(file) : null;
    fileName.textContent = file ? `${file.name} (${(file.size / 1048576).toFixed(1)} MB)` : 'No file chosen';
    const media = !file ? h('span', { class: 'muted small' }, '9:16 preview')
      : file.type.startsWith('video/') ? h('video', { src: previewUrl, muted: true, playsInline: true, loop: true, autoplay: true })
      : h('img', { src: previewUrl, alt: '' });
    preview.replaceChildren(media, labelPreview);
    drawLabel();
    status.textContent = '';
  }
  function setBusy(on) {
    busy = on;
    submit.disabled = on;
    for (const el of [accountSel, label, fileInput]) el.disabled = on;
    pickBtn.classList.toggle('disabled', on);
  }
  fileInput.addEventListener('change', () => setFile(fileInput.files[0]));
  label.addEventListener('input', drawLabel);
  accountSel.addEventListener('change', () => { label.value = accountFor()?.label || ''; drawLabel(); });

  async function watch(jobId) {
    if (stopped) return;
    try {
      const job = await api('GET', '/v1/stories/post-now/' + encodeURIComponent(jobId));
      if (job.status === 'published') {
        setBusy(false); progress.hidden = true;
        setFile(null); fileInput.value = '';
        status.textContent = 'Story is live on Instagram. The file is removed from the server.';
        status.className = 'sp-status good';
        defaults.today++; drawToday();
        toast?.('Story posted');
        return;
      }
      if (job.status === 'failed') {
        setBusy(false); progress.hidden = true;
        status.textContent = job.error || 'The Story could not be posted.';
        status.className = 'sp-status bad';
        return;
      }
      status.textContent = job.status === 'preparing' ? 'Adding the branch name to your Story…' : 'Publishing to Instagram…';
      poll = setTimeout(() => watch(jobId), 3000);
    } catch (e) {
      status.textContent = errMsg(e) + ' Checking again…';
      poll = setTimeout(() => watch(jobId), 5000);
    }
  }

  const form = h('form', { class: 'panel sp-form', onsubmit: async (e) => {
    e.preventDefault();
    if (busy) return;
    if (!accountSel.value) { status.textContent = 'Choose an Instagram account.'; status.className = 'sp-status bad'; return; }
    if (!file) { status.textContent = 'Choose a video or photo first.'; status.className = 'sp-status bad'; fileInput.focus(); return; }
    setBusy(true); status.className = 'sp-status'; status.textContent = 'Uploading…'; progress.hidden = false;
    const bar = progress.firstChild;
    try {
      const m = await uploadFile(file, { inLibrary: false, onProgress: (p) => { bar.style.width = Math.round(p * 100) + '%'; } });
      bar.style.width = '100%';
      const job = await api('POST', '/v1/stories/post-now', { request_id: crypto.randomUUID(), account_id: accountSel.value, media_id: m.id, label: label.value.trim() });
      watch(job.id);
    } catch (err) {
      setBusy(false); progress.hidden = true;
      status.textContent = errMsg(err); status.className = 'sp-status bad';
    }
  } },
  h('div', { class: 'sp-grid' },
    h('div', { class: 'sp-fields' },
      today,
      h('label', { class: 'rd-field', for: 'sp-account' }, 'Instagram account', accountSel),
      h('div', { class: 'rd-field' }, h('span', {}, 'Video or photo'), h('div', { class: 'row sp-file' }, fileInput, pickBtn, fileName),
        h('span', { class: 'small muted' }, 'One video of 3–60 seconds, or one photo. Vertical 9:16 looks best.')),
      h('label', { class: 'rd-field', for: 'sp-label' }, 'Branch label', label,
        h('span', { class: 'small muted' }, 'Shown in bold near the bottom of the Story. Leave empty for no label.')),
      progress, status, submit),
    preview));

  (async () => {
    try {
      defaults = await api('GET', '/v1/stories/post-now/defaults');
      if (stopped) return;
      accountSel.replaceChildren(...(defaults.accounts.length ? defaults.accounts.map((a) => h('option', { value: a.id }, '@' + a.username)) : [h('option', { value: '' }, 'No Instagram account assigned to you')]));
      label.value = accountFor()?.label || '';
      drawToday(); setFile(null);
      if (!defaults.accounts.length) { submit.disabled = true; status.textContent = 'Ask an Owner to give you access to your branch\u2019s Instagram account.'; }
    } catch (e) { status.textContent = errMsg(e); status.className = 'sp-status bad'; }
  })();

  return {
    element: form,
    dispose: () => { stopped = true; clearTimeout(poll); if (previewUrl) URL.revokeObjectURL(previewUrl); },
  };
}
