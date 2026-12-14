# Video Editor

Raw clips in, one edited 1080x1920 reel out, delivered as a draft in review.
Page: `#/video-editor` (`public/video-editor.js`). Server:
`src/services/video-editor/`. Added 2026-12-09 at the owner's request
("upload raw videos or paste Google Drive, get one polished 30–60 s video").

## Inputs
- Photos and clips: up to 30 JPG/PNG/MP4/MOV uploads (existing media upload,
  `in_library=false`) and/or Google Drive links shared "Anyone with the link"
  (files or folders; folders are listed through Drive's public
  `embeddedfolderview`, photos and videos recognised by name). Photos become
  still shots with a slow zoom (zoompan at 2x, alternating in/out).
  Links are resolved into a saved queue of files (`drive_links` then holds
  file objects); each imported file leaves the queue for `clip_media_ids`, so
  a retry after a failed download resumes without downloading twice.

## Google Drive import (shared with the Media Library)
`src/services/video-editor/drive.js`. Videos and JPG/PNG photos are fetched as
the original bytes (`drive.usercontent.google.com/download`), keeping PNG
transparency; HEIC/HEIF/WEBP photos, and originals over the 8 MB photo limit,
are fetched as Drive's own JPEG rendition (`drive.google.com/thumbnail?sz=w3000`),
so no HEIC decoder is needed on the server. All downloads go through
`media.fromUrl` (SSRF-checked), with the Drive file name kept. The Media
Library's "Import from Google Drive" dialog (`public/drive-import.js`) calls
`POST /v1/media/drive/resolve {links}` then `POST /v1/media/drive/import
{id,name,kind,in_library}` once per file (progress per file; a large video
never holds one long request).
- Optional music from the per-user music library (`video_music`, files in
  `DATA_DIR/video-music`, ≤30 MB, ≤15 min, validated with ffprobe). Audio is
  kept out of the post media table on purpose: it is never published.
- Brief, target length 10–90 s (UI offers 15/30/45/60/90), on-screen text
  language, and an optional subtitles switch (owner's choice: per video).

## Pipeline (`jobs.js`)
1. Import Drive links. 2. ffprobe every clip (rotation-aware).
3. `analyze.js`: scene cuts (`select=gt(scene,0.3)`), sound ranges
   (`silencedetect`), shots split into ≤4 s windows, ≤36 candidates, one
   320 px key frame each.
4. Subtitles on: `transcribe.js`, OpenAI `whisper-1` with word timestamps on
   the Owner's own key (job creation refuses subtitles without one).
5. `edl.js`: the Concept agent (Settings, with the usual provider fallback via
   `generator.stageText`) gets key frames + transcript + brief + brand context
   and returns a JSON EDL (shots, trims, overlays, transitions, hook, caption).
   It is validated and repaired (`normaliseEdl`), fitted to ±10% of the target,
   and if no model answers a heuristic edit is used and a note says so.
6. Music: `beats.js` finds the beat grid (onset autocorrelation, fractional
   period, onset tracking) and cuts are moved onto beats (≤0.35 s).
7. `captions.js`: one ASS file — hook, overlays, word-by-word captions in
   fframes' "highlight" model (spoken / active / upcoming). Model text is
   escaped so it cannot inject ASS overrides.
8. `render.js`: one ffmpeg pass. Vertical clips fill the frame; landscape and
   square clips sit on a blurred copy. Light grade, xfade/acrossfade
   transitions, music ducked under the clips' sound (sidechaincompress with a
   long release), `loudnorm` to -14 LUFS, H.264 high/AAC, 30 fps, faststart.
9. `media.registerFile` + `generator.createReelDraft` (content_type `reel`,
   status `review`, final step `manual` so a human watches it first).

One render at a time server-wide (CPU-bound, shared VPS). Progress bumps
`updated_at`; the sweep fails `running` jobs idle for 15 min. Cancel kills
ffmpeg. Clips are protected from media GC while their job is queued, running
or failed (`inVideoJob` in `media.js`). Work files live in
`DATA_DIR/video-work/<job>` and are removed after each run and at start-up.

## Decisions
- fframes (Rust, per-template compile) and hyperframes (headless Chrome,
  ~1.5 GB per worker, telemetry, HeyGen cloud paths) were studied, not
  adopted: plain ffmpeg + libass does this at a fraction of the weight. What was
  borrowed is their models: a declarative EDL, per-word caption states,
  ducking, beat-aligned cuts, loudness normalisation.
- Music is never chosen for the user (copyright); they upload their own.

## Verified / not verified
- `test/video-editor.js` renders real ffmpeg clips end to end with stubbed
  providers (EDL, transcription), checks 1080x1920 output near the target,
  the draft and its approval, the heuristic fallback, cancel/retry, scope and
  validation, Drive link parsing and folder listing (stubbed), beat tracking
  on synthetic clicks. A local browser run uploaded clips + music through the
  page and got a finished reel; screenshots at 1280 px and 375 px.
- Not verified: a real model's edit quality, real Whisper output, real Drive
  downloads and Drive's thumbnail rendition for HEIC on real files (no network to Google from the build session), render time and
  memory on the production VPS, Debian ffmpeg 5.1 locally (CI's production-
  image test runs it).
