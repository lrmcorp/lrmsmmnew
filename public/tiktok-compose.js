// TikTok's required "Post to TikTok" choices, per TikTok's Content Sharing
// Guidelines: show the account's nickname, let the person pick the privacy
// level (no default) and interactions (all off by default, greyed out when the
// account turned them off), disclose commercial content, and show the music
// usage declaration before the publish button. Data: GET
// /v1/accounts/:id/tiktok/creator-info (latest posting permissions).
const MUSIC = 'https://www.tiktok.com/legal/page/global/music-usage-confirmation/en';
const BRANDED = 'https://www.tiktok.com/legal/page/global/bc-policy/en';
export const PRIVACY_LABEL = {
  PUBLIC_TO_EVERYONE: 'Everyone',
  MUTUAL_FOLLOW_FRIENDS: 'Friends',
  FOLLOWER_OF_CREATOR: 'Followers',
  SELF_ONLY: 'Only me',
};
const info = new Map(); // account id -> { at, value } | { at, pending: Promise }

function load(api, accountId, onReady) {
  const hit = info.get(accountId);
  if (hit && Date.now() - hit.at < 60_000) {
    if (hit.pending) hit.pending.then(onReady, onReady);
    return hit.value || null;
  }
  const pending = api('GET', `/v1/accounts/${accountId}/tiktok/creator-info`)
    .then((value) => { info.set(accountId, { at: Date.now(), value }); return value; })
    .catch((e) => { const value = { can_post: false, error: true, reason: e.message || 'Could not reach TikTok.' }; info.set(accountId, { at: Date.now(), value }); return value; });
  info.set(accountId, { at: Date.now(), pending });
  pending.then(onReady, onReady);
  return null;
}

const kindOf = (media) => (media.length && media.every((m) => m.type === 'image') ? 'photo' : 'video');

/** Reasons the publish button must stay disabled for this TikTok target, in plain words. */
export function tiktokProblems(account, o, media) {
  const hit = info.get(account.id)?.value;
  const at = `@${account.username}: `;
  if (!hit) return [at + 'Loading the TikTok account\u2026'];
  if (!hit.can_post) return [at + (hit.reason || 'TikTok says this account cannot post right now. Try again later.')];
  const out = [];
  const videos = media.filter((m) => m.type === 'video');
  if (!media.length) out.push(at + 'Add one video or up to 35 photos for TikTok.');
  else if (videos.length && media.length > 1) out.push(at + 'A TikTok post is either one video or photos only.');
  else if (!videos.length && media.length > 35) out.push(at + 'TikTok allows up to 35 photos.');
  const max = hit.max_video_post_duration_sec;
  if (videos.length === 1 && max && videos[0].duration_ms && videos[0].duration_ms / 1000 > max) out.push(at + `This TikTok account can post videos up to ${max} seconds.`);
  if (!o.privacy_level) out.push(at + 'Choose who can view the TikTok post.');
  if (o.commercial && !o.brand_organic && !o.brand_content) out.push(at + 'You need to indicate if your content promotes yourself, a third party, or both.');
  return out;
}

/** Options to send for a TikTok target: only what applies, plus consent from the declaration. */
export function tiktokSubmitOptions(o, media) {
  const photo = kindOf(media) === 'photo';
  const out = { privacy_level: o.privacy_level, consent: true };
  for (const k of ['allow_comment', 'is_aigc']) if (o[k]) out[k] = true;
  if (!photo) { if (o.allow_duet) out.allow_duet = true; if (o.allow_stitch) out.allow_stitch = true; }
  if (photo) { if (o.auto_add_music) out.auto_add_music = true; if (o.photo_title?.trim()) out.photo_title = o.photo_title.trim(); }
  if (o.commercial) { out.commercial = true; if (o.brand_organic) out.brand_organic = true; if (o.brand_content) out.brand_content = true; }
  return out;
}

export function tiktokOptions({ h, api, account, options: o, media, onChange }) {
  const box = h('div', { class: 'tt-opts' });
  const draw = () => {
    const c = info.get(account.id)?.value;
    if (!c) { box.replaceChildren(h('p', { class: 'muted small', role: 'status' }, 'Loading the TikTok account\u2026')); return; }
    if (!c.can_post) {
      box.replaceChildren(h('p', { class: 'tt-warn', role: 'alert' }, c.error ? `Could not load this TikTok account: ${c.reason}` : `TikTok says this account cannot post right now: ${c.reason || 'try again later.'}`));
      return;
    }
    const photo = kindOf(media) === 'photo';
    const what = photo ? 'photo' : 'video';
    // Options a person must not keep after the post changes shape.
    if (photo) { delete o.allow_duet; delete o.allow_stitch; } else { delete o.auto_add_music; delete o.photo_title; }
    if (o.privacy_level && !c.privacy_level_options.includes(o.privacy_level)) delete o.privacy_level;
    if (o.brand_content && o.privacy_level === 'SELF_ONLY') delete o.privacy_level;
    // The composer redraws on change and puts focus back by data-account-control.
    const set = (k, v) => { if (v) o[k] = v; else delete o[k]; onChange(); };
    const ctl = (k) => `tt-${account.id}-${k}`;
    const check = (k, label, { disabled = false, note = '' } = {}) => h('label', { class: `check${disabled ? ' tt-off' : ''}` },
      h('input', { type: 'checkbox', 'data-account-control': ctl(k), checked: !!o[k] && !disabled, disabled, onchange: (e) => set(k, e.target.checked) }), label,
      note ? h('span', { class: 'faint small' }, ` (${note})`) : null);
    const privacy = h('select', {
      'aria-label': 'Who can view this TikTok post', required: true, 'data-account-control': ctl('privacy_level'),
      onchange: (e) => set('privacy_level', e.target.value),
    }, h('option', { value: '', disabled: true, selected: !o.privacy_level }, 'Choose who can view'),
    c.privacy_level_options.map((v) => {
      const blocked = v === 'SELF_ONLY' && o.brand_content;
      return h('option', { value: v, selected: o.privacy_level === v, disabled: blocked, title: blocked ? 'Branded content visibility cannot be set to private.' : '' }, PRIVACY_LABEL[v] || v);
    }));
    const max = c.max_video_post_duration_sec;
    const long = !photo && max && media[0]?.duration_ms && media[0].duration_ms / 1000 > max;
    const label = o.brand_content ? 'Paid partnership' : o.brand_organic ? 'Promotional content' : '';
    box.replaceChildren(...[
      h('p', { class: 'tt-who' }, c.avatar_url ? h('img', { src: c.avatar_url, alt: '', width: 24, height: 24, referrerpolicy: 'no-referrer' }) : null,
        'Posting to TikTok as ', h('b', {}, c.nickname || account.name || account.username), c.username ? h('span', { class: 'faint' }, ` @${c.username}`) : null),
      long ? h('p', { class: 'tt-warn', role: 'alert' }, `This video is longer than this TikTok account allows (${max} seconds).`) : null,
      h('label', { class: 'rd-field' }, 'Who can view this post', privacy,
        o.brand_content ? h('span', { class: 'faint small' }, 'Branded content can be seen by Everyone, Friends or Followers, not Only me.') : null),
      photo ? h('label', { class: 'rd-field' }, 'Photo title (optional)',
        h('input', { maxlength: 90, value: o.photo_title || '', placeholder: 'Up to 90 characters', oninput: (e) => { if (e.target.value) o.photo_title = e.target.value; else delete o.photo_title; } })) : null,
      h('fieldset', { class: 'tt-group' }, h('legend', {}, 'Allow users to'),
        check('allow_comment', 'Comment', { disabled: c.comment_disabled, note: c.comment_disabled ? 'turned off in TikTok settings' : '' }),
        photo ? null : check('allow_duet', 'Duet', { disabled: c.duet_disabled, note: c.duet_disabled ? 'turned off in TikTok settings' : '' }),
        photo ? null : check('allow_stitch', 'Stitch', { disabled: c.stitch_disabled, note: c.stitch_disabled ? 'turned off in TikTok settings' : '' })),
      photo ? check('auto_add_music', 'Add recommended music (you can change it later in TikTok)') : null,
      h('fieldset', { class: 'tt-group' }, h('legend', {}, 'Content disclosure'),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', role: 'switch', 'data-account-control': ctl('commercial'), checked: !!o.commercial, onchange: (e) => { if (!e.target.checked) { delete o.brand_organic; delete o.brand_content; } set('commercial', e.target.checked); } }),
          'This content promotes yourself, a brand, product or service'),
        o.commercial ? h('div', { class: 'tt-sub' },
          check('brand_organic', 'Your brand: you are promoting yourself or your own business'),
          check('brand_content', 'Branded content: you are promoting another brand or a third party', o.privacy_level === 'SELF_ONLY' ? { disabled: true, note: 'branded content visibility cannot be set to private' } : {}),
          label ? h('p', { class: 'small', role: 'status' }, `Your ${what} will be labeled as \u2018${label}\u2019.`)
            : h('p', { class: 'tt-warn small', role: 'alert' }, 'You need to indicate if your content promotes yourself, a third party, or both.')) : null),
      check('is_aigc', `Label as AI-generated content`),
      h('p', { class: 'faint small' }, `After publishing, it can take a few minutes for the ${what} to process and appear on the TikTok profile.`),
      h('p', { class: 'small tt-consent' }, 'By posting, you agree to TikTok\u2019s ',
        o.commercial && o.brand_content ? [h('a', { href: BRANDED, target: '_blank', rel: 'noopener noreferrer' }, 'Branded Content Policy'), ' and '] : null,
        h('a', { href: MUSIC, target: '_blank', rel: 'noopener noreferrer' }, 'Music Usage Confirmation'), '.'),
    ].filter(Boolean));
  };
  load(api, account.id, () => { draw(); onChange(); });
  draw();
  return box;
}
