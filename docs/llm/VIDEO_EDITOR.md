# Video Editor

Raw clips in, one edited 1080x1920 reel out, delivered as a draft in review.
Page: `#/video-editor` (`public/video-editor.js`). Server:
`src/services/video-editor/`. Added 2026-12-09 at the owner's request
("upload raw videos or paste Google Drive, get one polished 30–60 s video").

## Inputs
- Clips: up to 12 MP4/MOV uploads (existing media upload, `in_library=false`)
  and/or Google Drive links shared "Anyone with the link" (files or folders;
  folders are listed through Drive's public `embeddedfolderview`, videos are
  recognised by `.mp4/.mov/.m4v` names, max 12). Downloads go through
  `media.fromUrl` (SSRF-checked). Imported ids are written back to
  `clip_media_ids`, so a retry never downloads twice.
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
  downloads (no network to Google from the build session), render time and
  memory on the production VPS, Debian ffmpeg 5.1 locally (CI's production-
  image test runs it).
