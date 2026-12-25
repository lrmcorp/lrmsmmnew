// Platform rules — used for validation before anything is sent to Meta.
import { err } from '../util.js';

export const RULES = {
  instagram: {
    text_max: 2200, hashtags_max: 30, mentions_max: 20, media_min: 1, media_max: 10,
    image_ratio: [1, 1], reels_seconds: [3, 900], story_video_seconds: [3, 60],
    daily_quota: 100, options: ['format', 'share_to_feed', 'cover_media_id', 'thumb_offset_ms'],
    formats: 'Photos JPEG/PNG up to 8 MB, posted to the feed as 1:1 (1080x1080; non-square photos are centred on a blurred background, never cropped). Videos MP4/MOV up to 300 MB. 1 video = Reels, 2 or more = carousel.',
  },
  threads: {
    text_max: 500, links_max: 5, media_max: 20, video_seconds_max: 300, thread_parts_max: 10,
    daily_quota: 250, options: ['thread', 'poll', 'link_attachment', 'text_attachment', 'topic_tag', 'reply_control'],
    reply_controls: ['everyone', 'accounts_you_follow', 'mentioned_only', 'followers_only', 'parent_post_author_only'],
    formats: 'Teks saja boleh. Foto JPEG/PNG ≤ 8 MB, video ≤ 5 menit. Carousel hingga 20 media.',
  },
  // TikTok Content Posting API (Direct Post). The person must choose the privacy
  // level and interaction settings themselves and agree to TikTok's Music Usage
  // Confirmation (and the Branded Content Policy for branded content).
  tiktok: {
    caption_max: 2200, description_max: 4000, photo_title_max: 90, photos_max: 35, video_seconds_max: 600,
    daily_quota: 15,
    privacy_levels: ['PUBLIC_TO_EVERYONE', 'MUTUAL_FOLLOW_FRIENDS', 'FOLLOWER_OF_CREATOR', 'SELF_ONLY'],
    options: ['privacy_level', 'allow_comment', 'allow_duet', 'allow_stitch', 'commercial', 'brand_organic', 'brand_content', 'is_aigc', 'auto_add_music', 'photo_title', 'consent'],
    formats: 'One video (MP4/MOV, 23-60 fps, up to 10 minutes; the account may allow less) or 1-35 photos (JPEG, resized to 1080p). No text-only posts.',
  },
};

const len = (s) => [...(s || '')].length;
const countLinks = (s) => new Set((s || '').match(/https?:\/\/\S+/gi) || []).size;

/**
 * Validate one target's effective content against platform rules.
 * @param {string} platform
 * @param {{content:string, media:object[], options:object, accountId:string}} t
 */
export function validateTarget(platform, { content, media, options, accountId }) {
  const d = { platform, account_id: accountId };
  const R = RULES[platform];
  for (const k of Object.keys(options || {})) {
    if (!R.options.includes(k)) throw err(400, 'invalid_options', `Option "${k}" is not recognized for ${platform}`, { ...d, option: k });
  }

  if (platform === 'tiktok') return validateTikTok(R, { content, media, options }, d);

  if (platform === 'instagram') {
    const fmt = options.format || 'feed';
    if (!['feed', 'story'].includes(fmt)) throw err(400, 'invalid_options', "format must be feed or story.", d);
    if (media.length < 1) throw err(400, 'media_required', "Instagram requires at least one photo or video.", d);
    if (fmt === 'story') {
      if (media.length !== 1) throw err(400, 'too_many_media', "A Story must contain exactly one media item.", d);
      if (content) throw err(400, 'validation_failed', "Stories cannot have captions. Leave content empty for this account.", d);
      const m = media[0];
      if (m.kind === 'video' && m.duration_ms != null) {
        const s = m.duration_ms / 1000;
        if (s < 3 || s > 60) throw err(400, 'media_invalid_format', "Story videos must be 3–60 seconds long.", d);
      }
      if (m.kind === 'video' && m.size > 100 * 1024 * 1024) throw err(400, 'video_too_large', "Story videos must not exceed 100 MB.", d);
      return;
    }
    if (media.length > R.media_max) throw err(400, 'too_many_media', "Instagram allows up to 10 media items per carousel.", d);
    if (len(content) > R.text_max) throw err(400, 'caption_too_long', `Instagram allows up to ${R.text_max} characters`, d);
    if ((content.match(/#[\p{L}\p{N}_]+/gu) || []).length > R.hashtags_max) throw err(400, 'validation_failed', "Instagram allows up to 30 hashtags.", d);
    if ((content.match(/@[\w.]+/g) || []).length > R.mentions_max) throw err(400, 'validation_failed', "Instagram allows up to 20 mentions.", d);
    for (const m of media) {
      // Photos of any shape are accepted: they are posted as a 1:1 copy (see publisher).
      if (m.kind === 'video' && media.length === 1 && m.duration_ms != null) {
        const s = m.duration_ms / 1000;
        if (s < 3 || s > 900) throw err(400, 'media_invalid_format', "Reels must be between 3 seconds and 15 minutes long.", { ...d, media_id: m.id });
      }
    }
    if (options.share_to_feed != null && typeof options.share_to_feed !== 'boolean') throw err(400, 'invalid_options', "share_to_feed must be a boolean.", d);
    return;
  }

  // ---- threads ----
  const textOnly = media.length === 0;
  if (len(content) > R.text_max) throw err(400, 'caption_too_long', `Threads allows up to ${R.text_max} characters`, d);
  if (countLinks(content) > R.links_max) throw err(400, 'too_many_links', "Threads allows up to 5 unique links per post.", d);
  if (media.length > R.media_max) throw err(400, 'too_many_media', "Threads allows up to 20 media items per carousel.", d);
  for (const m of media) {
    if (m.kind === 'video' && m.duration_ms != null && m.duration_ms > R.video_seconds_max * 1000) throw err(400, 'media_invalid_format', "Threads videos must not exceed 5 minutes.", { ...d, media_id: m.id });
  }
  const needsTextOnly = ['poll', 'link_attachment', 'text_attachment'].filter((k) => options[k] != null);
  if (needsTextOnly.length && !textOnly) throw err(400, 'option_requires_text_only', `${needsTextOnly.join(', ')} hanya untuk post tanpa media`, d);
  if (needsTextOnly.length > 1) throw err(400, 'invalid_options', "Choose one of poll, link_attachment or text_attachment.", d);
  if (options.poll) {
    const o = options.poll.options;
    if (!Array.isArray(o) || o.length < 2 || o.length > 4 || o.some((x) => typeof x !== 'string' || len(x) < 1 || len(x) > 25)) {
      throw err(400, 'invalid_options', "poll.options must contain 2–4 choices of 1–25 characters each.", d);
    }
  }
  if (options.link_attachment != null && !/^https?:\/\//i.test(options.link_attachment)) throw err(400, 'invalid_options', "link_attachment must be an http(s) URL.", d);
  if (options.text_attachment != null) {
    if (typeof options.text_attachment?.text !== 'string' || len(options.text_attachment.text) > 10000) throw err(400, 'invalid_options', "text_attachment.text is required and must not exceed 10,000 characters.", d);
  }
  if (options.topic_tag != null && (typeof options.topic_tag !== 'string' || len(options.topic_tag) < 1 || len(options.topic_tag) > 50 || /[.&]/.test(options.topic_tag))) {
    throw err(400, 'invalid_options', 'topic_tag 1–50 karakter, tanpa "." dan "&"', d);
  }
  if (options.reply_control != null && !R.reply_controls.includes(options.reply_control)) {
    throw err(400, 'invalid_options', `reply_control must be one of: ${R.reply_controls.join(', ')}`, d);
  }
  if (textOnly && !content && !options.poll && !options.link_attachment && !options.text_attachment) {
    throw err(400, 'validation_failed', "Threads posts without media must contain text.", d);
  }
  if (options.thread != null) {
    if (!Array.isArray(options.thread) || options.thread.length < 1 || options.thread.length > R.thread_parts_max) {
      throw err(400, 'invalid_options', "thread must contain 1–10 continuation parts.", d);
    }
    options.thread.forEach((p, i) => {
      const text = typeof p === 'string' ? p : p?.text || '';
      const mids = typeof p === 'string' ? [] : p?.media_ids || [];
      if (len(text) > R.text_max) throw err(400, 'caption_too_long', `Thread part ${i + 2} lebih dari 500 karakter`, { ...d, thread_part: i + 2 });
      if (mids.length > 1) throw err(400, 'too_many_media', `Thread part ${i + 2} allows up to one media item`, { ...d, thread_part: i + 2 });
      if (!text && !mids.length) throw err(400, 'validation_failed', `Thread part ${i + 2} kosong`, { ...d, thread_part: i + 2 });
    });
  }
}

function validateTikTok(R, { content, media, options }, d) {
  if (!media.length) throw err(400, 'media_required', 'TikTok needs one video or 1-35 photos.', d);
  const videos = media.filter((m) => m.kind === 'video');
  const photo = videos.length === 0;
  if (videos.length && media.length > 1) throw err(400, 'too_many_media', 'A TikTok post is either one video or photos only, not both.', d);
  if (photo && media.length > R.photos_max) throw err(400, 'too_many_media', `TikTok allows up to ${R.photos_max} photos per post.`, d);
  if (!photo && videos[0].duration_ms != null && videos[0].duration_ms > R.video_seconds_max * 1000) {
    throw err(400, 'media_invalid_format', 'TikTok videos can be at most 10 minutes long (the account may allow less).', { ...d, media_id: videos[0].id });
  }
  const max = photo ? R.description_max : R.caption_max;
  if (len(content) > max) throw err(400, 'caption_too_long', `TikTok allows up to ${max} characters for ${photo ? 'a photo description' : 'a video caption'}`, d);
  if (!R.privacy_levels.includes(options.privacy_level)) {
    throw err(400, 'invalid_options', 'Choose who can view this TikTok post (privacy_level). TikTok does not allow a default.', d);
  }
  for (const k of ['allow_comment', 'allow_duet', 'allow_stitch', 'commercial', 'brand_organic', 'brand_content', 'is_aigc', 'auto_add_music', 'consent']) {
    if (options[k] != null && typeof options[k] !== 'boolean') throw err(400, 'invalid_options', `${k} must be true or false.`, d);
  }
  if (photo && (options.allow_duet || options.allow_stitch)) throw err(400, 'invalid_options', 'Duet and Stitch apply to TikTok videos only.', d);
  if (!photo && options.auto_add_music) throw err(400, 'invalid_options', 'auto_add_music applies to TikTok photo posts only.', d);
  if (options.photo_title != null) {
    if (!photo) throw err(400, 'invalid_options', 'photo_title applies to TikTok photo posts only. Use the caption for videos.', d);
    if (typeof options.photo_title !== 'string' || len(options.photo_title) > R.photo_title_max) throw err(400, 'invalid_options', `The TikTok photo title can be at most ${R.photo_title_max} characters.`, d);
  }
  if (options.commercial) {
    if (!options.brand_organic && !options.brand_content) throw err(400, 'invalid_options', 'You need to indicate if your content promotes yourself, a third party, or both.', d);
    if (options.brand_content && options.privacy_level === 'SELF_ONLY') throw err(400, 'invalid_options', 'Branded content visibility cannot be set to private.', d);
  } else if (options.brand_organic || options.brand_content) {
    throw err(400, 'invalid_options', 'Turn on content disclosure (commercial) before choosing Your brand or Branded content.', d);
  }
  if (options.consent !== true) {
    throw err(400, 'tiktok_consent_required', "TikTok requires the person posting to agree to TikTok's Music Usage Confirmation (and the Branded Content Policy for branded content) before posting.", d);
  }
}
