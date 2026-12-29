# Engineering handoff

Current state first, history underneath. This document had grown into a
755-line changelog with the state buried in it, which is the opposite of what a
handoff is for.

| Document | Purpose |
|---|---|
| [PRD.md](PRD.md) | What the product is for and what counts as working |
| [RULES.md](RULES.md) | Invariants a change must not break |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Modules, data ownership, prompt assembly |
| [RUNBOOK.md](RUNBOOK.md) | Tests, gates, deployment, troubleshooting |

## Current state

- Repository **lrmcorp/lrmsmmnew**, serving `https://lrmsosmed.playgo.id`.
  `lrmsocmedauto` is retired; do not deploy its Temporal/Postgres/Redis
  architecture or copy its environment.
- **Last verified deployed commit: `b3dce93`**, PR
  [#58](https://github.com/lrmcorp/lrmsmmnew/pull/58), deployment run
  [45329407921](https://github.com/lrmcorp/lrmsmmnew/actions/runs/45329407921),
  receiver and public health check both passing. #58 carries the login
  terminal over HTTP (SSE + POST) because the proxy in front of the app drops
  WebSocket upgrades. The release that changed application behaviour is
  `e54d94c` (PR #52); #53 to #58 fixed what stopped it reaching a server and a
  browser.
- **The owner signed Codex in to their ChatGPT plan on 2026-11-24** through the
  API & AI panel, reported by the owner ("codex logged in"); not observed by an
  agent. Still unverified: a real model answer, whether each generator stage's
  JSON schema is satisfied, and image generation.
- **Reply signature, Reply Audit, fast-reply KPI (2026-12-17, owner):** every
  DM and comment reply sent by a person gets `- R.L - Daily Dose` (initials of
  first + last name, `users.branch`; `src/services/signature.js`), added by
  the server and not doubled. `reply_log` records staff, branch (snapshots),
  account, customer, inbound time, reply time and response seconds; only the
  reply that ends a customer's wait gets a response time (DM: first inbound
  after our previous reply; comment: first reply only). KPI points per scored
  reply: <=5 min 10, <=15 min 7, <=1 h 4, <=4 h 2, <=24 h 1, later 0
  (`KPI_TIERS`). Owner page `#/reply-audit` (`GET /v1/reply-log`). Branch is
  set in Team & Access until Sign in with HRD exists. Not yet built: HRD SSO
  (the HRD Laravel app on `codex/hrd-browser-mvp` has no SSO or API and no
  business-unit field; which code runs hrd.hrgroup.id is unconfirmed —
  lrmagents calls `https://hrd.hrgroup.id` with an API token, so the deployed
  HRD may be another codebase), Admin role, KPI export to HRD (since built, see below), Lorium AI
  drafts (LRMagent at agent.hasseedev.com exposes `/v1/chat/completions` with
  a bearer token, agent `lorium`), Instagram Story features.
- **Operator, contact, verify token, auto-subscribe (2026-12-17, owner):** the
  public pages default to operator **CV. SUKMEN SAMAYA PRATAMA** and contact
  **office@lrmcorporation.com** (`metaCallbacks.js`); `.env` may override
  them, but the earlier setup values (`Liando Reyfort Management`,
  `EMAIL-BISNIS@domain.com`, `*@domain.com`) are ignored, so the stale server
  `.env` needs no edit. The webhook verify token can be saved by the Owner in
  API & AI (encrypted in kv `webhook:verify_token`, never returned, compared
  in constant time); it overrides `WEBHOOK_VERIFY_TOKEN`. Worker job
  `webhook_subscriptions` (30 min) subscribes every active Instagram account
  not yet subscribed. The Meta app passed business verification and is Live
  (owner, 2026-12-17); App Review for the two permissions is still pending and
  its screencast must be recorded by the owner with real accounts.
- **Polling instead of webhooks (2026-12-16, owner's decision):** the Meta app
  cannot go Live without business verification, so webhooks will not be
  delivered. DMs are now polled every minute (`messages` job, was 2 min;
  conversations + messages per changed conversation, deduplicated by
  `platform_message_id`). New comments are polled every minute by
  `syncRecentComments` (one call per Instagram account: recent media with
  `comments_count`; comments fetched only where the count changed), with the
  full 10-minute sweep kept. Mock gained `/__mock/ig/simulate/comment` and
  `webhook:false` on simulate/dm; e2e covers both without webhooks.
  **Limitation not solved by polling:** while the app is in Development mode,
  Meta returns only conversations with people who hold a role on the app
  (e.g. accepted Instagram Testers); DMs from ordinary customers stay
  invisible until the app is Live.
- **Meta app Live preparation (2026-12-16):** merged the owner's branch
  `meta-privacy-terms-pages` (public /privacy and /terms; Instagram accounts
  subscribe to `messages`,`comments` webhooks on connect; Owner endpoints
  GET/POST /v1/admin/webhooks). Added: /data-deletion now carries full
  deletion instructions (still shows a Meta confirmation code's status);
  `disconnect()` now also deletes conversations and direct messages, which
  the Privacy Policy and deletion callback already promised (red against the
  old code in `test/e2e.js`); an Owner panel on API & AI ("Instagram real-time
  webhooks", Subscribe all accounts). App Review pack in
  `docs/llm/meta-app-review/`. `PRIVACY_CONTACT_EMAIL`/`PRIVACY_OPERATOR` and
  `WEBHOOK_VERIFY_TOKEN` must be set in the server `.env` by the owner (no
  server access from the build session); .env is read at container creation.
- **Photos and Google Drive import (2026-12-14):** Media Library has "Import
  from Google Drive" (photos JPG/PNG/HEIC/WEBP and videos, files or folders);
  the Video Editor accepts photos (uploads and Drive) as slow-zoom stills, up
  to 30 items, and resumes a Drive import after a failed download. See
  `docs/llm/VIDEO_EDITOR.md`. Tested with stubbed Drive responses only.
- **Video Editor added (2026-12-09):** raw clips or public Google Drive links
  -> one edited 1080x1920 reel as a draft in review. ffmpeg-only pipeline;
  details, decisions and what is unverified in `docs/llm/VIDEO_EDITOR.md`.
  New tables `video_jobs` and `video_music`; the production image now installs
  `fonts-inter`; CI installs system ffmpeg for the test job. A real model edit,
  real Whisper and real Drive downloads have not been exercised.
- **Fallback extended to every provider (2026-11-26, owner's instruction):** a
  draft whose Image stage was Gemini still failed with `RESOURCE_EXHAUSTED`,
  because only `lrmplans` had a fallback. Now any failing stage continues along
  the owner's order on the Owner's saved keys: text Your plans -> DeepSeek ->
  Gemini -> OpenAI (from the failing provider onward; providers outside the
  order, e.g. Anthropic, try the whole list), images -> OpenAI (Gemini is never
  an image fallback, the plan never a fallback target). `noFallback` and
  `plans_owner_only` unchanged. `test/storytelling.js` now expects the Gemini
  Scheduler's OpenAI fallback call on retry.
- **Drafts follow the latest Settings (2026-11-25):** a draft used to keep the
  agent team copied at creation forever, so moving the Image stage off Gemini
  never reached 30 queued MANISKY drafts. Retry, Approve concept, Start planned
  and Regenerate slide now take the Owner's current Settings for every stage
  that has not run yet (`refreshAgents` in `generator.js`); finished stages keep
  their record. A draft created with a team that differs from Settings is a
  deliberate choice and is kept (`generator_runs.agents_pinned`, new column,
  default 0, so existing drafts follow Settings). Story-created runs follow
  Settings. Covered in `test/generator.js` (red against the old code).
- **Fallback for "Your plans" (owner's instruction, 2026-11-24, final
  revision):** a stage set to `lrmplans` that fails is retried on the Owner's
  own saved keys. Every text stage goes to DeepSeek, then Gemini, then OpenAI;
  a request carrying images still tries DeepSeek first, which gets the text
  only and an explicit note that it saw no images, then Gemini's vision model. The image stage goes to OpenAI images; the owner wants the image stage
  itself on OpenAI by default (it already is in `DEFAULT_AGENTS`). Lives in
  `src/services/provider-fallback.js`, wired in `generator.js`. Other providers
  are never redirected, connection tests pass `noFallback`, `plans_owner_only`
  is not rerouted. The stage's `usage` records `served_by`, `fallback_from`
  and `fallback_reason`. A fallback spends API credits.
- **DeepSeek provider added (2026-11-24):** OpenAI-compatible
  `https://api.deepseek.com/chat/completions`, models `deepseek-flash` (default)
  and `deepseek-v4-flash`, `response_format: json_object` with the schema in the
  system prompt; images are not sent and the system prompt says so. The model ids and
  JSON mode come from DeepSeek's change log as found by web search; the docs
  host was not reachable from the build session and **no call has been made
  with a real key**. Token limits are unknown.
- **Images on the plan (2026-11-24, at the owner's request after Gemini's quota
  ran out):** `lrmplans` is now `image: true`. The bridge's
  `POST /teammates/v1/images/generations` runs `codex exec` asking for Codex's
  built-in `image_gen` tool (feature `image_generation`, stable and on in CLI
  0.171; its bundled skill text says it needs no `OPENAI_API_KEY` and saves to
  `$CODEX_HOME/generated_images`), then returns the newest image file that
  appeared there during the turn and deletes it. Image turns are serialised
  because results are attributed by time window. Tested only with the fake CLI
  (`teammates/test/e2e.test.js`) and a stubbed bridge (`test/plans-bridge.js`);
  **a real image on the owner's plan has not been observed**, and plan rate
  limits for images are unknown.
- **Fixed after the first sign-in:** `settings()` swapped every provider without
  a saved key for a keyed one, so a stage saved as "Your plans" came back as
  OpenAI and would have spent the Owner's API key; the generator also warned
  "Add an API key for lrmplans". `lrmplans` now counts as available for the
  Owner, and `settingsView()` lists it as a `virtual` key while a plan is
  signed in. Covered in `test/plans-bridge.js` (red against the old code).
- **Every plan turn failed with `codex_failed` (exit 1) on the first real use.**
  Two argument bugs, both reproduced against the real Codex CLI 0.171 here:
  `-m codex` asked the API for a model named "codex" (the bridge's alias for
  the plan default), and `-i a.png "prompt"` swallowed the prompt as another
  image path ("No prompt provided"). The bridge now omits `-m` for the alias,
  uses `--image=<file>`, sends the prompt on stdin (`-`), and logs the tail of
  the CLI's output on failure. `teammates/test/fake-codex.sh` now parses like
  the real CLI; 8 bridge tests go red against the old code. The bridge must be
  pulled and restarted by hand for this to reach production (see below).
- **Then every plan stage failed as `generator_format`** ("truncated or could not
  be read") although Codex had answered: `generateText()` returned the plan's
  bare string while every caller reads `result.text`. It now returns
  `{ text, usage }` like every provider; Storyteller was affected the same way.
  First real answers on the plan, observed by the owner in the production
  container: a plain prompt and a JSON-schema prompt (`gpt-6.2-sol`, the plan
  default). A full generator run on the plan is still unconfirmed.
- **The plans bridge image is published** at
  `ghcr.io/lrmcorp/lrmsmmnew-teammates`, both `:latest` and the commit tag,
  confirmed against the registry rather than inferred from the workflow step.
  It was started **by hand** on the server on 2026-11-24 and is running. Before
  that it had never run, which the status page misreported as "Not signed in";
  see PR #57.
- **`/opt/lrmsmmnew/compose.yml` is not refreshed by a deploy.** It is written
  once by `bootstrap.py:90`; `receiver.py:56` only reads it. A service added to
  `deploy/compose.production.yml` therefore never reaches an existing server,
  and the operator has to update that file by hand. This cost the owner two
  failed attempts and deserves a real mechanism.
- **The receiver on the server is not refreshed by a deploy either.**
  `/usr/local/sbin/lrmsmmnew-receiver` is copied once by `bootstrap.py`, so the
  `teammates_image` support in `deploy/receiver.py` has never run there: deploys
  do not start or update the plans bridge. It is started by hand with
  `APP_IMAGE=$(cat current-image) docker compose --profile plans up -d teammates`
  and keeps whatever image it was started with until restarted the same way.
- **Compose cannot be run by hand without `APP_IMAGE`.** The receiver injects
  it, a manual command must pass it:
  `APP_IMAGE=$(cat current-image) docker compose --profile plans up -d`.
- Last verified checks: the English/SVG gates, **42 application e2e**, **113
  production-mode backend checks**, **36 plans-bridge checks**, 9 deployment
  tests and the real-browser redesign workflow.
- **Verify this rather than trusting it.** This line was once thirteen commits
  stale, naming PR #8 as deployed long after #15 and later had shipped. Check
  the latest successful `deploy.yml` run on `main` and update it on every
  release.

### What these numbers do not prove

Tests simulate the AI providers and Meta. No paid generation and no live
publication has been demonstrated. In particular, the whole body of prompt work
below — reference fidelity, framing variety, language, captions — has been
verified only as *reaching the model*, never as *changing what the model
returns*. That requires a human reviewing a **new campaign**; a retried draft
reuses its completed stages and proves nothing.

### Open on the account owner's side

Carried across several sessions and still unconfirmed:

| Item | Why it matters |
|---|---|
| Gemini API key, then **Use recommended team** in Agent team & models | Stored settings outrank defaults, so the cheaper provider split is not in effect until this is done |
| Manisky Brand Kit caption language set to English | The Generator's selector defaults to "From Brand Kit", so the session choice must otherwise be made every time |
| Upload the purple gradient logo to Manisky's Brand Kit | The server composites whatever the Brand Kit holds, which is still a flat black script |
| Confirm the mobile drawer, the 30-draft schedule move and the desktop logo | All deployed, none confirmed by the owner |
| Resolve the Meta **Insufficient Developer Role** / App Review state | Until Meta grants `instagram_business_manage_messages`, DM synchronization returns nothing however deep it pages; the history pass cannot create access that the token does not carry |

### Known flake

`npm test` has reported 39/40 twice — 2026-10-27 and 2026-11-01 — and the
failing check has never been identified either time, because the summary line
was captured without the `✗ name` that `test/e2e.js` prints to stderr just
above it. It passed all 28 runs attempted immediately after the second
occurrence, so it is real but rare, most likely publish-retry timing.

**If you see it, capture the name.** `npm test 2>&1 | grep -A2 '✗'` before
anything else; the summary line alone is useless for diagnosis.

## Recent implemented releases

### Post Story for Admins, branch label, Story KPI (2026-12-29)

- Owner decisions: Admins (chat_admin) may post Stories that go live at once
  on their own brand accounts (no approval); target **2 Stories per Admin per
  WIB day** (instructor session recordings that used to go only to the WA group);
  each Story carries a short bold branch label such as "Daily Dose Green Garden".
- Page `#/stories/post` (`public/story-post.js`), in every role's menu. One
  photo or one video (3–60 s), label prefilled from account `brand` + user
  `branch` (`defaultLabel`, no repeated brand), 9:16 preview with the label,
  today's count against the target.
- API (`src/services/admin-story.js`): `GET /v1/stories/post-now/defaults`,
  `POST /v1/stories/post-now` (idempotent per `request_id`, 202 + job),
  `GET /v1/stories/post-now/:id`. A job draws the label (sharp/pango, Inter Bold,
  white on a 55% dark pill, 4% of width, 16% above the bottom) into a copy:
  photos as JPEG, videos re-encoded H.264/AAC MP4 at most 1080 wide
  (`-preset veryfast -threads 2`, one job at a time). The unlabelled upload is
  deleted; the copy (`in_library=0`) is posted with `source='admin_story'` and
  purged after publish. Jobs interrupted by a restart are marked failed at boot.
  Jobs live in kv (`admin-story:*`).
- Admin allowlist now includes the media upload routes only; uploads by an Admin
  are forced out of the library server-side (`/media/upload`, `/media/uploads`).
  `/v1/media` and `/v1/posts` stay closed to Admins.
- KPI: `storyCounts` counts published `admin_story` Stories per creator per WIB
  day, capped at 2 a day. `/integrations/hrd/reply-kpi` adds per employee
  `stories_published`, `story_days_met`, `story_target` (2 × days up to today,
  Admins only) and `story_score` (0–100), plus `story_target_per_day` and
  `story_days`; every Admin is listed even without replies. Reply Audit shows a
  "Stories posted" section. **HRD does not use these fields yet**: the HRD repo
  needs a change (weight decided by the owner/HRD developer).
- Tested: `test/admin-story.js` (photo + video, label pixels, library
  exclusion, idempotency, other brand 404, 75 s video 400, KPI cap), CI 159,
  e2e 62, browser script at 375 px as an Admin (no horizontal overflow, file
  removed after publish). Not tested on a real Instagram account.

### Instagram Story video: publish now, file removed after (2026-12-29)

- Owner asked for Story video upload that publishes immediately and is removed
  from the server afterwards. Both already worked: New Post → Instagram Story
  accepts one video (3–60 s, up to 300 MB, chunked upload), Publish Story posts
  now, and `purgePublishedMedia` (every worker tick) deletes the file once every
  post using it is published. Only the Story hint text changed to say so.
- Checked with a browser script at 375 px against the mock Graph: 1080×1920
  8 s MP4 → Publish Story → target published with `format: story` → next purge
  set media `status='purged'` and the file was gone. Not tested on a real account.

### Generator: session page, truncated concepts, draft limit (2026-12-28)

- **Session page no longer redraws itself.** It polled every 5 s and redrew the
  whole page each time, replacing the Retry and Try again buttons under the
  pointer. `public/content-workspace.js` now redraws only when the session data
  changed, waits while a button is pressed or an input is focused, keeps an
  unchanged error message in place, and polls every 5 s only while a draft is
  queued or running (every 30 s otherwise). The Drafts index does the same.
  On phones the one-draft review view had no Retry at all; the side panel now
  shows **Try again** under the failure details.
- **Truncated concept answers are retried.** `generateText` reports a reply that
  stopped at the token limit (`finish_reason` length / max_tokens) as
  `truncated`, or `provider_truncated` when nothing usable came back. Concept,
  reviewer (revision) and visual stages retry once on the same model with about
  1.75x the budget and a reminder to keep fields short (`planWithRetry` in
  `generator.js`); the retry is recorded in `steps.<stage>.retried`.
  `provider_truncated` does not trigger the provider fallback chain.
  JSON wrapped in prose is now read from the first `{` to the last `}`.
- **DeepSeek thinking allowance.** `deepseek-flash` (and the legacy
  `deepseek-v4-flash`, now served by DeepSeek-V4.1-Flash) thinks by default and
  the chain of thought counts against `max_tokens` (API docs, Thinking Mode), so
  a budget sized for the answer ran out mid-JSON. DeepSeek requests now add
  16,000 tokens on top of the stage budget (maximum output is 384K).
- **Draft limit.** `src/services/draft-limit.js` replaces the six copies of the
  old check. Active = queued, running, concept_review, review; failed,
  cancelled, planned and approved never count (failed never counted before
  either; the old limit was 40 per *user* across all accounts, which is what
  blocked new sessions). Now 40 per account and 200 per user, with a message
  saying how many are active and that failed drafts do not count.
- Tested: generator suite (truncation retry, DeepSeek allowance, per-account
  limit), CI 152, e2e 62, redesign-browser, and a browser script at 1280 and
  375 px (no redraw for 16 s on a failed session, Retry/Try again click opens
  the cost dialog). Not tested against the real DeepSeek API.

### AI results in the media picker; full-size download (2026-12-28)

- The shared media picker (`pickMedia` in `public/app.js`, used by New Post
  "Add photo or video", the draft editor "Add media" and "Replace with photo")
  now also lists the member's own generator slides (from `/v1/generator/runs`),
  with tabs All · Team uploads · AI results. Posts and drafts already accepted a
  member's own media, so no server change was needed for reuse.
- `GET /v1/media/:id/download` serves the full-size file as an attachment: the
  original upload bytes when kept (`source_path`, e.g. a PNG), otherwise the
  stored file (AI results are full-size JPEG). Visible to the owner of the file,
  library media, or Brand Kit media of an assigned account. Media Library detail
  has a "Download original" button.
- Tested: browser at 375px (picker tabs, keyboard selection, slide added to the
  post, download from Media Library) and an automated download test. AI results
  of other members are not listed (generator jobs stay private).

### Logo stamp from the current Brand Kit, per account (2026-12-28)

Reported on @maplejoy.kids: generated images kept the old small colourful logo
after it was deleted from the Brand Kit. Cause: each draft saved its logo
reference (`generator_runs.reference_media_ids/roles`) when it was created, and
the image stage stamped that copy. The profile photo is never used.

- `referenceBytes` now takes the logo from the target account's Brand Kit as it
  is at image time (all `account_brand_assets` with category `logo`, up to 3).
  A draft's own logo is used only when the Brand Kit has no logo. With the stamp
  turned off, no logo is used or reserved.
- Several Brand Kit logos are colour variants: `composeProtectedAssets` stamps
  exactly one, the one whose brightness differs most from the background where
  it lands (brown monogram on light, cream on dark). Variants are never tinted
  or faded by the model's `logo_tint` / `logo_soft`.
- Per-account settings in `accounts.logo_stamp` (`src/services/logo-stamp.js`):
  `enabled`, `position` (`auto` keeps the model's quiet-corner choice and the
  busy-corner move; a fixed corner is never moved), `width_pct` (4–30, logo
  width as a share of the image width, 5% margin). API
  `GET/PUT /v1/generator/accounts/:id/logo-stamp` (session, account scope,
  audited `brand.logo_stamp.update`); UI card "Logo stamp" on the Brand Kit tab.
- Images already generated keep the logo baked into them; only new images,
  redone slides and new drafts use the new logo.
- Tested: compositor unit test (variant choice, 11% bottom-right, fixed corner,
  sources unchanged) and a pipeline test where a draft saved with an old logo is
  stamped with the Brand Kit monogram, and nothing when off. Not checked against
  the real @maplejoy.kids Brand Kit files.

### MCP: scheduling straight from Claude (2026-12-26)

The existing remote MCP server (`/mcp`, Streamable HTTP, OAuth 2.1 + PKCE +
dynamic client registration) gained an opt-in OAuth scope **`schedule`**. On
the consent page the user picks "Baca, kirim draf, dan jadwalkan post" (stored
scope `read write schedule`); without it a connector stays draft-only as
before. `resolveBearer` exposes `auth.schedule`. Code: `src/mcp.js`
(`registerScheduling`), `src/services/mcp-scheduling.js`, table
`media_imports`.

- Tools (OAuth with `schedule`, and Owner API keys): `list_drive_files`,
  `import_media` (public Drive link file/folder, connected Drive `drive_file`,
  or URL; background job, videos up to 300 MB), `get_media_status`,
  `schedule_post` (type feed | reel | story, Instagram only, WIB time
  `"2026-12-30 09:00"` or ISO with offset, required `idempotency_key` stored as
  `mcp:<key>`; same key + same body replays, different body is 409),
  `list_scheduled`, `update_post`, `cancel_post`. `list_accounts` now also
  returns `connection_expires_wib`. API-key clients keep the older
  `create_post`, `update_scheduled_post`, `cancel_scheduled_post`.
- Rules: Reels/Story videos must be MP4 and vertical 9:16 (warning when not
  exactly 1080×1920); Story has one item and no caption; scheduling after an
  account's `token_expires_at` is refused (`connection_expires_before_post`).
  Account scope via `assertAccount`/`assertPostEdit`. Audit actions
  `mcp.media.import`, `mcp.post.schedule` (not on replay), `mcp.post.update`,
  `mcp.post.cancel` with user, via=oauth, time and post id; no tokens.
- Tested: e2e step with simulated Drive and Instagram (photo + 1080×1920 video
  from a connected folder, photo from a public Drive link, feed/reel/story
  scheduled and visible in `/v1/calendar`, duplicate request = one post,
  landscape reel refused, connection end refused, other account refused for a
  Representative, cancel, audit content). Not tested with the real Claude
  connector against production, or with a real 100 MB+ Drive video.

### New Post: "Instagram Story" post type (2026-12-26)

New Post opens with **Post type: Feed post | Instagram Story** (also
`#/compose?type=story`, and a Home quick action). Story mode: only Instagram
accounts can be chosen ("Select all" skips the others), the caption box is
hidden, exactly one photo or one video (3–60 s) is required, and every target
is sent with `options.format='story'` and no caption. Publish now and Schedule
both work. The per-account Format select remains for feed posts. Tested in the
browser at 375px against the simulated Instagram (published as a Story, empty
caption); not tested against a real Instagram account in this change.

### Google Drive as the media source (2026-12-26)

Private brand folders are read through a Google Cloud **service account**
(scope `drive.readonly` only). Code: `src/services/gdrive.js`, simulated
Drive `src/services/gdrive-mock.js` (META_MOCK=1), UI `public/drive-library.js`,
original-photo slides `src/services/photo-compose.js`.

- **Setup (Owner, API & AI → Google Drive media):** upload the service account
  JSON key. It is checked with Google, stored encrypted in `kv`
  (`gdrive:service-account`) and never returned (only `client_email`). Then
  connect folders per account by pasting the folder link; each folder must be
  shared with the service account e-mail as Viewer.
- **Index:** `drive_folders` (per account) and `drive_files` (metadata only:
  Drive id, name, kind, mime, size, dimensions, md5/version, path, dates).
  Sync walks every subfolder and every `files.list` page, deletes rows not seen
  (deleted/moved/unshared files), runs in the worker every
  `GDRIVE_SYNC_MINUTES` (default 10) and on Refresh. Max 20,000 files/folder.
- **Scope:** folders/files are visible only for accounts in the user's scope
  (Owner all; Representative their accounts). Admin (chat only) has no Drive
  access (`CHAT_ADMIN_ALLOW`). Key and folder changes: Owner, dashboard only.
- **API:** `GET/PUT/DELETE /v1/drive/settings`, `GET/POST /v1/drive/folders`,
  `DELETE /v1/drive/folders/:id`, `POST /v1/drive/sync`, `GET /v1/drive/files`
  (100 per page, cursor, `account_id`, `brand`, `folder_id`, `type`, `q`),
  `GET /v1/drive/files/:key/thumb` (server proxy, cached in
  `DATA_DIR/drive-cache/thumbs`, capped at 200 MB),
  `POST /v1/drive/files/:key/use` (server copy as a normal media row).
- **Copies:** using a file (New Post picker, generator) makes an
  `in_library=0` media copy, reused per Drive version (`gdrive-copy:*` in kv).
  Existing cleanup rules keep it while any scheduled post uses it, so a post
  still publishes after the original moves in Drive. HEIC is fetched through
  Drive's own JPEG rendition (the server cannot decode HEIC); empty or
  unreadable files return 422 `drive_file_unreadable` and create nothing.
- **Generator:** image source "Drive: style" (one Drive photo per content as a
  visual reference) or "Drive: original photo" (role `photo`, one per slide,
  composed by `composePhotoSlide`: cover crop 1080×1080 or 1080×1920, bottom
  gradient with the title on slide 1, then the original logo; no image model).
  Plans take `drive_photos: {mode, folder_id | file_keys}`; folder picks skip
  photos the account used in its last 12 posts/drafts (`drive_usage`) and
  photos given to another content of the same campaign.
- **Tested:** e2e step with the simulated Drive (328 files in pages and
  subfolders, search/filter, scope, sync add/delete, cached thumbnails, HEIC to
  JPG, empty file refused, post published after the original was moved, 12-post
  rule across a 3-content plan, pixel check of original-photo mode, no write
  calls, read-only scope). Browser check at 375px and desktop.
- **Not yet verified:** a real Google service account and a real Drive folder
  (Limitless Fitness first), real HEIC renditions from Drive, and an
  original-photo run through the full AI pipeline (concept/visual still use
  the text agents).

### Media Library shows every file (2026-12-26)

- The API always paged the library (at most 100 per page), but the Media
  Library page, the New Post picker and the older media page only read the
  first page, so files past the newest 100 looked gone. They now follow
  `next_cursor` (`allMedia()` in `public/ui.js`).
- The cursor is now `<created_at>~<id>` so a fast batch upload with identical
  timestamps is not skipped between pages; a bare `created_at` cursor still works.
- The New Post picker has "Import from Google Drive" (same dialog as the Media
  Library, up to 50 files per import, folders included).
- Unchanged and re-tested: library files are never garbage-collected; files of
  pending/publishing posts are never removed. Files are removed from disk only
  after every post using them has published (`purgePublishedMedia`, by design:
  "Media is removed from the server after publishing").

### Video Editor motion graphics with Remotion (2026-12-26)

- New per-video **Animation** choice (`video_jobs.style`): `motion` (default for
  new jobs) renders with Remotion; `clean` keeps HyperFrames. Fallback order:
  Remotion, then HyperFrames, then the single-pass ffmpeg render, with a note.
- The composition (`remotion/src/*.jsx`) follows the MIT claude-remotion-skill
  rules: theme object, spring entrances moving 2-3 properties, staggered words,
  faster exits, Ken Burns on photos, breathing idle text, mesh/footage/type/
  grade/grain+vignette layers. Effects were made cheap for a software render
  (no CSS blur on large layers, quarter-size blurred backdrop, no blend modes):
  about 0.1-0.3 s per frame here, so a 60 s reel takes roughly 5 minutes.
  Chrome runs with `gl: 'swiftshader'`: with the image's Chrome 158 headless
  shell, `swangle` was about 3x slower and made the first image test run so
  long that the #102 deploy was cancelled (nothing was published).
- Bundled once in a Docker build stage (`remotion/bundle.mjs` ->
  `/app/remotion-bundle`); the server image only gets `@remotion/renderer`,
  `remotion`, React and the bundle (about 70 MB), and reuses the HyperFrames
  Chrome headless shell. One render at a time, `concurrency: 1`.
- Media reach Chrome only from a 127.0.0.1 server answering generated names
  (`a<N>.<ext>`) from the job's own folder; text goes in as React props.
- **Licence:** Remotion is source-available and needs a paid Company License
  for companies over three people. It only runs with `REMOTION_LICENSE_KEY`
  set in `.env` (passed to Remotion so renders are counted); without it the
  card says clean cuts were used. CI uses `REMOTION_EVALUATION=1` in the image
  test only.
- Tests: `test/video-editor.js` 10 tests; with Remotion enabled locally a full
  job rendered with Remotion and passed the final check (-14 LUFS). Not yet seen:
  a render on the VPS or with real phone footage.

### TikTok posting and Instagram 1:1 photos (2026-12-25)

- **TikTok** is a third platform (`accounts.platform='tiktok'`): Login Kit web OAuth
  (`/connect/tiktok`), Content Posting API Direct Post (`src/meta/tiktok.js`).
  Access tokens last 2 hours; `freshToken()` refreshes them with the rotating
  refresh token (`accounts.refresh_token_enc`, `access_expires_at`, one refresh
  at a time per account). `token_expires_at` holds the refresh-token expiry.
- Video: `FILE_UPLOAD` in chunks, or `PULL_FROM_URL` when the media URL starts
  with `TIKTOK_VERIFIED_URL_PREFIX`. Photos (1-35): pull only, so they need that
  prefix verified in the TikTok developer app; photos over 1080p get a resized
  copy (`tiktok-photo:<id>` kv). Each post re-reads creator info, is tracked by
  its `publish_id` (stored in `post_targets.container_id`, resumed on retry,
  cleared when TikTok reports FAILED), and gets its public id/permalink later
  from `refreshMissingPermalinks` when moderation finishes.
- Composer follows TikTok's Content Sharing Guidelines (`public/tiktok-compose.js`):
  nickname shown, privacy from `creator_info` with no default, interactions off
  by default and greyed when disabled, commercial disclosure with the required
  labels, Music Usage Confirmation / Branded Content Policy declaration. The
  server requires `privacy_level` and `consent:true` (`tiktok_consent_required`).
  `GET /v1/accounts/:id/tiktok/creator-info` feeds the page.
- TikTok accounts are excluded from comment, insight and DM jobs (publishing only).
  Generator approvals do not set TikTok options; post to TikTok from New Post.
- TikTok URL prefix verification for `https://lrmsosmed.playgo.id/` uses the static
  file `public/tiktok*.txt`; keep it deployed. `/privacy` and `/terms` cover TikTok.
- Unverified live: no real TikTok app keys or account were used. Until TikTok
  audits the app, TikTok only accepts posts to private accounts as "Only me".
  TikTok's guidelines also say an app limited to a team's own accounts is not
  an acceptable use, so the audit may be refused.
- **Instagram feed photos are posted 1:1**: non-square photos get a 1080x1080
  copy at publish time (whole photo centred on a blurred copy, never cropped;
  `ig-square:<id>` kv). Stories and Reels are unchanged; the aspect-ratio
  rejection was removed and the composer preview shows the square.
- Tests: e2e 59/59 (new TikTok step; IG 1:1 step), CI node suite 144, browser
  suite PASS. `API_RATE_LIMIT` env (default 120/min) is raised to 1000 in e2e
  because the shared test user hit the limit as the suite grew.

### Video Editor renders with HyperFrames (2026-12-25)
The owner asked for the video-editor skill's workflow with HyperFrames as the render engine.
- `src/services/video-editor/hyperframes.js` turns the edit into an HTML + GSAP composition (index.html + compositions/captions.html) rendered by `@hyperframes/producer@0.10.70` (pinned) in a pinned Chrome headless shell (158.0.8127.107, baked into the image at build time under /opt/hf-chrome, its own early layer so releases share it). Uploads are hard-linked into the job folder under generated names; all text is escaped; strict mode fails a render with a missing clip instead of black frames.
- Edit craft from the skill: hard cuts (fade only for a time/place change; slide/zoom/flash no longer chosen), a 112% punch-in on a cut back into the same take, slow move on photos, landscape footage on a blurred copy of itself, a hook card for the first 2.6 s, 3–5 word captions with at most one emphasised word inside the 9:16 safe zone, music about 16 dB under speech (ducking automation) and a fade out. The edit prompt adds the skill's hook/structure/filler rules and a ban on generic AI copy; on-screen lines with that wording are dropped (`deslop`).
- Footage intake (`footage.js`): VFR, HDR, HEVC/ProRes or rotated clips get a 30 fps H.264 SDR working copy before analysis; originals are untouched.
- Final check (`qa.js`) on every render: two-pass loudnorm to -14 LUFS / TP -1.5 (picture copied), then frame size, length, sound, black (≥0.5 s) and frozen (≥1.5 s, not on photos) stretches and loudness. Problems appear as "Check:" notes on the job card; a HyperFrames render that fails the check, or any HyperFrames error, falls back to the previous single-pass ffmpeg render (noted on the card). The card shows the engine, length and LUFS.
- Server load: one render at a time (existing queue), 1 Chrome worker (`HYPERFRAMES_WORKERS`), caches under /tmp/hf removed after each render, telemetry/update checks off, page network restricted. Measured here: about 6× real time per second of 1080×1920 output with 1 worker (8 s video ≈ 50 s); a 60 s reel ≈ 5–6 min. Image grows about +500 MB (Chrome ≈ 283 MB + libraries + ≈ 90 MB npm), shared across releases; the receiver now keeps only current + previous images.
Tested: `test/video-editor.js` 8/8 with Chrome (pipeline asserts engine=hyperframes and loudness), 144/144 CI node suite without Chrome (ffmpeg fallback), npm test 58/58. Not yet seen: a render on the VPS itself, real phone footage, memory under the VPS's limits.


### Security and bug sweep (BugHunter review, 2026-12-25)
Four reviews (sign-in, access control, untrusted input, end-to-end UI) ran against a local copy with simulated Instagram; no production traffic. Fixed:
- Sign-in: `next` paths go through `safeLocalPath` (no `/\evil.com` open redirect); the sm.hrgroup.id handoff is bound to the browser that started sign-in (`lrmsmm_hrg_bind` cookie, only its hash travels); password sign-in is limited (10 failures per login name, 50 per IP, 15 min), uses async scrypt and a dummy hash for unknown users; HR Group/HRD email linking never re-points an account linked to another HRD id and links an Owner by email only when Keycloak says `email_verified`; OAuth consent shows the host access is sent to; cross-site GET to HR Group logout is ignored.
- KPI: replying to our own account's comment earns nothing; replies sent through MCP or an API key are logged with `reply_log.channel` (`mcp`/`api`) and no response time; only `dashboard` replies score. Non-dashboard sends cannot use the 24 h–7 day Human Agent window.
- Story repost: one repost per customer Story mention, whoever presses it (409 `already_reposted`; mentions list `reposted_post_id`; the UI shows "Reposted"); a replayed `request_id` with another Story is 409; publishing is kicked at once. The page uses the shared Company → Accounts scope.
- Privacy: disconnect / Meta deletion also deletes `reply_learning` and clears customer handle and text in `reply_log` (timing kept for KPI).
- Video music: uploads must be real audio by magic bytes; ffprobe/ffmpeg get `-format_whitelist`, so a DASH/HLS manifest cannot make the server fetch URLs.
- Other: other members' unapproved draft caption/brief no longer shown in Story memory; portal page name no longer treated as a `replace` pattern; a bad `X-File-Name` no longer 500s; the urlencoded parser only runs on the Meta callbacks; Calendar shows Publish-now posts; Admins have no Personal settings link (profile lives in HR Group) and a role label; the overdue popup no longer covers the page bottom; Lorium Test saves typed values first; Meta's reason is shown on platform errors; leftover Indonesian UI text translated.
- Deploy receiver (needs a one-time manual reinstall on the VPS): keeps the 3 newest backups and 1 failed-data copy, and removes old LRMsmm images only (never a global prune).
Tested: `npm test` 58/58, CI node suite 143/143, receiver unittest, browser suite. Not tested against real Meta or real HR Group accounts.


- **No blank page on load (2026-12-22).** `public/index.html` shows a Loading
  indicator inside `#app` until the first route renders. An inline guard reloads
  once (per minute) if `app.js` never started within 12 s, then shows a Reload
  button after 15 s. Load failures, uncaught errors and slow loads are sent with
  `sendBeacon` to `POST /client-error` (no session, 20/min/IP, 8 kB), logged as
  `[client-error]` and listed for the Owner at `GET /v1/admin/client-errors`
  (memory, last 200). Cause of the owner's blank pages was not observed directly;
  production loaded normally when checked.
- **HR Group portal on its own host (2026-12-22).** `HR_PORTAL_HOSTS` (default
  `sm.hrgroup.id`) serves the portal at `/` on that host (`/hr` redirects to `/`).
  Keycloak only accepts redirect/post-logout URIs on lrmsosmed.playgo.id (checked:
  sm.hrgroup.id callback and logout return 400), so sign-in started there runs on
  the main address with `portal=<host>` in the flow and returns through a one-time,
  host-bound, 2-minute `/auth/hr-group/handoff` link that sets the session on the
  portal host. Sign-out returns via `/auth/hr-group/portal-return?h=<host>` (only
  listed hosts). Tested with X-Forwarded-Host in e2e; how sm.hrgroup.id reaches the
  VPS (DNS/Cloudflare/proxy) was not visible from the session.
- **HR Group portal at /hr (2026-12-21).** Same app and server: `/hr` serves the
  versioned shell with `data-portal="hr"`, HR Group title and icon; the client
  swaps the logo (sign-in page and sidebar), the brand colour and the sign-in
  side panel. Sign in with HR Group from `/hr` uses `next=/hr`, so staff land on
  `/hr`; a refused sign-in returns to `/hr?signin_error=`. Owner settings in
  API & AI -> HR Group portal (`GET/PUT /v1/admin/portal/hr`): name, colour,
  optional "by LRMsmm" credit, and a PNG/JPEG/WebP logo (1 MB, stored as
  `DATA_DIR/portal-hr-logo.png`, 160 px high). The default logo is HR Group's own
  from hrd.hrgroup.id (`public/brand/hr-group-logo.png`). Public read
  `GET /portal/hr`. Signed out, `/hr` redirects straight to the HR Group
  username/password form (`/auth/hr-group/start?next=/hr`); the portal page shows
  only after a refused sign-in (`?signin_error=`), with a single Sign in with HR
  Group button and no password form. Sign-out from `/hr` goes through
  `/auth/hr-group/logout`: it ends the LRMsmm session and the akun.hrgroup.id
  session (end_session with `id_token_hint` from the encrypted `lrmsmm_hrg_idt`
  cookie and `post_logout_redirect_uri=<PUBLIC_URL>/hr`, which Keycloak accepts),
  so the next visit asks for the password again. Each sign-in attempt has its own flow cookie
  (`lrmsmm_hrg_flow_<state prefix>`, 30 minutes), so a second tab or a reload
  cannot invalidate one in progress; a lost flow (`hrg_state`) restarts once on
  its own (`lrmsmm_hrg_retry` guards the loop) and lands on `/hr` when the
  browser has the `lrmsmm_portal` cookie. Tested in e2e and a local browser run; not yet seen with a
  real HR Group account.
- **Admins open Messages (2026-12-21, #87).** The draft-count request on every
  page load is closed to chat_admin and failed the first screen; Admins skip it.
- **Real HR Group claims (2026-12-21).** admin.hrgroup.id confirmed: scope
  `openid profile email hrgroup-org`; claims `hrd_user_id, hrd_role, all_brands,
  brand_codes, brand_names, primary_brand, unit_codes, unit_names, primary_unit,
  groups`. Defaults now request `hrgroup-org` (`HRG_SCOPE` overrides) and read
  brand = `primary_brand` (+ `brand_names`; a code is mapped to its name through
  `brand_codes`), branch = `primary_unit`. Saved old placeholder claim names
  (`branch`, `unit`) fall back to the new defaults. Discovery lists `hrgroup-org`;
  a real sign-in has not been observed, so the claim value formats are assumed.
- **One brand per staff; superadmin is Owner (2026-12-18).** Owner request: only
  the superadmin holds several brands. `brandAccountIds` uses only the first unit
  HR Group sends; Owners see every account anyway. A verified HR Group sign-in by
  an email in `HRG_OWNER_EMAILS` (default `superadmin@hrgroup.id`) becomes Owner
  (never demoted by sign-in). Tested in e2e with the Keycloak mock; the real
  superadmin sign-in has not been observed.
- **Versioned app shell (2026-12-18).** Cloudflare serves `.js/.css` with
  `max-age=14400` despite the app's `no-cache`, so after a deploy browsers mixed
  cached and new ES modules and showed a white page. `GET /` now serves
  `index.html` with every stylesheet/script suffixed `?v=<content hash>` and an
  import map that versions each module's relative imports (`src/server.js`,
  `versionedShell`). e2e step "App shell pins scripts…". The Cloudflare Browser
  Cache TTL setting itself was not changed.
- **Owner from HR Group and server promotion (2026-12-18).** A sign-in whose
  configured role claim or Keycloak client roles (`resource_access.lrmsmm.roles`)
  contain `owner` makes the person an Owner (audited as `user.role_from_sso`);
  sign-in never demotes. On the VPS, an existing member can be promoted with
  `docker exec -i lrmsmmnew-app-1 node --no-warnings scripts/promote-owner.js <email>`
  (audited, prints no secrets). Tested in e2e; not yet run on production.
- **Brand access from HR Group (2026-12-18).** Owners mark each account with a
  brand (Companies & Accounts → account menu → Set brand…; `PUT /v1/accounts/:id/brand`,
  `GET /v1/brands`). Names are canonicalised in `src/services/brands.js`
  (Daily Dose, Limitless, Sunrise Padel; anything else kept as typed). Each HR
  Group or HRD sign-in stores the person's units in `users.hrd_units` (claim may be
  a string, a comma list, an array or objects with name/code), replacing the
  previous ones. `scopeOf` = manual account grants ∪ company grants ∪ (accounts
  whose brand matches a unit − `user_account_denies`). Owners exclude brand
  accounts per person in Team & Access (`excluded_account_ids` on `PATCH /v1/users/:id`);
  manual grants always win. Owners are unaffected. Tested with the Keycloak mock
  (e2e step "Brand access…"), including a unit change on the next sign-in. Not
  verified: the real SSO claim name/format (the admin.hrgroup.id developer will
  confirm it; set the claim name in API & AI → Sign in with HR Group → unit).
  Promoting an existing SSO user to Owner is done in Team & Access → Role; sign-in
  never changes an existing person's role.
- **Sign in with HR Group / Keycloak (2026-12-18).**
  - Owner's choice: admin access goes through Keycloak `ridho15/hrgroup-keycloak`
    (realm `https://akun.hrgroup.id/realms/hrgroup`, client `lrmsmm`, redirect
    `https://lrmsosmed.playgo.id/api/v1/auth/hr-group/callback`, given by the
    owner). KPI still goes to hrd.hrgroup.id.
  - `src/services/hrg-sso.js`: authorization code + PKCE S256, confidential
    client (`client_secret_post`), state/nonce/verifier in an encrypted 10-minute
    cookie `lrmsmm_hrg_flow`. The ID token comes from the token endpoint, so
    iss/aud/exp/nonce are checked, not the signature (OIDC Core 3.1.3.7);
    userinfo is merged when `sub` matches. Users are linked with
    `linkHrdUser` (HRD id claim, else email; new people become `chat_admin`
    with no accounts; `active=false` and role `candidate` are refused).
  - Routes: `GET /auth/hr-group/start?next=`, `GET /api/v1/auth/hr-group/callback`
    (errors redirect to `/?signin_error=`), Owner `GET/PUT /v1/admin/hr-group`,
    `POST /v1/admin/hr-group/test`. `/auth/state.hr_group_login`.
  - Env `HRG_*` (defaults to the values above); the secret is `HRG_CLIENT_SECRET`
    or kv `hrg-sso:secret` (encrypted, pasted in API & AI, never returned).
    Claim names default to `hrd_user_id`, `branch`, `unit`, `hrd_role` and are
    editable in API & AI. The real claim names were not confirmed: this session
    could not reach akun.hrgroup.id or read the Keycloak repo.
  - Sign in with HRD (password pass-through) still works; switch it off once
    HR Group sign-in is proven. Logout is local only (no Keycloak end-session).
  - Tested with `src/services/keycloak-mock.js` (e2e step "Sign in with HR Group").

- **Fast-reply KPI to HRD (2026-12-17).**
  - HRD pulls points: `GET /integrations/hrd/reply-kpi?fromDate=YYYY-MM-DD&toDate=YYYY-MM-DD`
    (WIB days, max 62), signed like HRD's Time Tracking calls:
    `X-HRG-Timestamp` (unix s, +/-5 min) and `X-HRG-Signature` = hex
    HMAC-SHA256 of `{ts}.{path?query}`. Returns `employees[]` with
    `hris_user_id` (from `users.hrd_user_id`), `email`, `replies`,
    `scored_replies`, `kpi_points`, `within_5_minutes`,
    `median_response_seconds`, `score` (avg points x 10, 0-100), `rank`.
  - Secret: Owner creates it in API & AI "Fast-reply KPI for HRD"
    (`POST /v1/admin/hrd-kpi/secret`), shown once, kv `hrd-kpi:secret`
    encrypted; env `HRD_KPI_SECRET` is a fallback. Last pull is recorded.
  - HRD side is NOT in this repo. The code that serves hrd.hrgroup.id matches
    ridho15/hrghrd (Laravel; lrmcorp/hrghrd main is only a README). A patch
    adds `SocialReplyKpiClient`, config `services.lrmsmm_kpi`
    (`LRMSMM_KPI_URL`, `LRMSMM_KPI_SECRET`), a `social` KPI part (weight 30,
    beside attendance 50 / punctuality 20 / computer 30, renormalised when
    missing) and a bonus of +1 per 20 points (max +10, score capped at 100).
    It is kept in `docs/llm/hrd-reply-kpi.patch` until someone with access
    applies it to the HRD repo and deploys HRD.
  - Tested: e2e step "Fast-reply KPI points reach HRD through a signed pull".

- **AI reply drafts from Lorium, with learning (2026-12-17).**
  - Staff press "Draft with AI" in Messages and Comments. LRMsmm calls LRMagent
    `POST {base}/chat/completions` with `agent_id` (default `lorium`) and a
    one-off `conversation_id`. The draft fills the textarea, and staff edit and
    send it. Nothing is sent automatically, which matches the App Review text.
  - Connection settings live in API & AI ("AI reply drafts (Lorium)"). The base
    URL defaults to `https://agent.hasseedev.com/v1`; the token is kv
    `lorium:token`, encrypted and never returned. Env `LORIUM_API_BASE` and
    `LORIUM_API_TOKEN` are fallbacks.
  - Probed on 2026-12-17: `/v1/chat/completions` is public and returns 401
    without a token. The real token lives on the LRMagent VPS
    (`~/cowagent/.env.api-token`) and must be pasted by the Owner.
  - Reply knowledge: one note per account (`reply_knowledge`). Every save keeps
    a revision (`reply_knowledge_versions`, the last 50). Owners,
    Representatives and Admins of the account can edit it.
  - Learning (`reply_learning`): every reply sent from LRMsmm is stored with the
    customer text it answered and the AI draft when there was one; `edited`
    marks a correction. Drafts include up to 6 similar past exchanges, chosen by
    word overlap with corrections ranked higher, plus the knowledge note. This
    is retrieval over LRMsmm's own records; it does not write to Lorium's vault.
  - Tested with the in-process mock (`src/services/lorium-mock.js`). A real
    Lorium draft has not been produced from LRMsmm yet.

- **Instagram Story in the generator, and Story reposts (2026-12-17).**
  - The generator format select has "Instagram Story (9:16)". This sets
    `generator_runs.image_format='story'` for single drafts, plans and story
    sessions. A Story draft has one slide and targets Instagram accounts only.
  - OpenAI is asked for 1024x1536 and Gemini for `aspectRatio: 9:16`. The image
    prompt adds a vertical safe-area instruction, and the result is cropped to
    1080x1920 before the logo is composited.
  - Approving a Story draft creates a post with `options.format='story'` and no
    caption.
  - Reposts live in `src/services/stories.js` and on the `/stories` page:
    - Customer Story mentions come from the DM `story` field, stored as
      `story_mention` attachments. They are offered for 24 hours.
    - `POST /v1/stories/repost` looks the file up on the server; it never
      accepts a client URL. It downloads the file and publishes it now as a
      Story to the mentioned account only (owner rule, 2026-12-22): any other
      account in `account_ids` returns 400 `repost_other_account`. Sharing an
      account's own live Stories to other accounts (`/v1/stories/live`) was
      removed. Idempotent per `request_id`.
  - Tested with the Graph mock. Real Story mentions and the Stories edge have
    not been seen live; Instagram's CDN links may expire before download, which
    returns `story_download_failed` (HTTP 422 since 2026-12-24: a 502 body was
    replaced in production, the owner only saw "HTTP 502 without a valid JSON
    response"). Media URL downloads now send a User-Agent.

- **Sign in with HRD and the Admin role (2026-12-17).** `/auth/login` tries the
  local password, then the HRD Sanctum API (`HRD_API_BASE`, default
  `https://hrd.hrgroup.id/api/v1`; empty disables it). Production was probed:
  `POST /api/v1/auth/login` returns 422 for an empty body and `GET /auth/me`
  returns 401 without a token, matching the ridho15/hrghrd `AuthApiController`.
  LRMsmm calls login, reads `/auth/me`, then revokes the token with
  `/auth/logout`; neither the password nor the token is stored. Users link by
  `users.hrd_user_id`, else by email. A new HRD person becomes `chat_admin`
  ("Admin") with no accounts; candidates and inactive staff are refused. The unit
  (Daily Dose / Limitless / Padel) is read from the HRD branch, unit or entity
  name into `users.branch`. Existing LRMsmm roles are never changed by HRD.
  `chat_admin` is an allowlist in `src/routes/api.js` (`CHAT_ADMIN_ALLOW`):
  conversations, comments, `/stories/*` (Story repost, not built yet) and the
  reads the shell needs; dashboard only, no MCP or API keys. The role key is not
  `admin` because `src/db.js` still migrates legacy `admin` rows to `owner` on
  every boot. Tested with the in-process HRD mock (`src/services/hrd-mock.js`);
  a real HRD sign-in has not been tried.


| Release | Changes | Evidence |
|---|---|---|
| #4 | Generator, Draft Konten and Calendar mockup alignment | `docs/redesign/qa/fidelity/` |
| #5 | Company/account tables, Brand Kit, Audit; native calendar drag/drop, retarget, undo and duplicate; asset policy | `docs/redesign/qa/accounts-brand-audit/` |
| #6 (`8c2103f`) | H1 Beranda, scoped actions, timeline/account health and accurate KPIs | `docs/redesign/qa/home/` |
| #7 (`874511c`) | Named story-memory sessions, selection, rename and deletion | `docs/redesign/qa/story-memory/` |
| #8 (`e31af9a`) | Reference-first images, original asset composition, PNG source retention and real Ide cepat prompts | `docs/redesign/qa/visual-quick-ideas/` |
| #15 (`5c851a4`) | Hallmark craft on Generator CSS and reference-led visual agents | `HALLMARK_GENERATOR.md` |
| #16 (`7bd0b83`) | Required `art_direction` contract, anti-slop policy list, measured logo placement | `HALLMARK_GENERATOR.md`, `BRAND_CUTOUTS_AND_MOCKUPS.md` |
| #17 (`e1b8b08`) | Provider rejection reasons stored instead of a generic guess | `ACCOUNT_AGENT_SESSIONS.md` |
| #18 (`9ad08d7`) | `gpt-image-2.5-sunburst` replaces the retired `gpt-image-1`, plus superseded-id remapping | this page |
| #19 (`134b559`) | `input_fidelity` sent only to the gpt-image-1 line | this page |
| #20 (`685581e`) | Current Claude models; `claude-opus-4-1` and `claude-sonnet-4-5` remapped | this page |
| #21 (`248243d`) | One-wordmark rule in the image prompt and a blocking review check | this page |
| #22 (`79dc499`) | Handoff documents brought up to the deployed state | this page |
| #23 (`a979212`) | Reference inspection restricted to vision-capable models | `HALLMARK_GENERATOR.md` |
| #24 (`a4fdd99`) | Logo as a coordinated watermark; text kept off the artwork | `BRAND_CUTOUTS_AND_MOCKUPS.md` |
| #25 (`c9220c9`) | Mass selection and deletion on the Drafts index | `ACCOUNT_AGENT_SESSIONS.md` |
| #26 (`18bf786`) | Headline voice rule: the account, not the category | `HALLMARK_GENERATOR.md` |
| #27 (`86a1972`) | One run and one creative per account in a campaign | `ACCOUNT_AGENT_SESSIONS.md` |
| #28 (`4c1c8fd`) | `hero-center` placement, reference reading, image-prompt budget | `HALLMARK_GENERATOR.md` |
| #29 (`e11075c`) | Smaller logo boxes, brand-name ban, product detail held, on-image language | `HALLMARK_GENERATOR.md` |
| #30 (`d8042cf`) | Per-content shot types and emptiest-area logo seating | this page |
| #32 (`f2b0a31`) | One output language per run; brand name out of the quoted headline | this page |
| #33 (`338266d`) | Logo sized as a small signature and aligned to the artwork margin | this page |
| #34 (`8413a6c`) | Product rotation across a campaign and a typographic non-product format | this page |
| #35 (`0c50c16`) | Per-session story content types and the 10,000-character session direction | this page |
| #36 (`fa10d84`) | Posting times spread automatically to fit the count and the date range | this page |
| #37 (`3976789`) | Storyteller on claude-sonnet-5-5; presets no longer override a role's provider | this page |
| #38 (`b65982b`) | Text-only stages on Gemini Flash and a way back to the recommended team | this page |
| #39 (`49f75ed`) | Liando Reyfort Management logo and favicon | this page |
| #40 (`e7e8f82`) | Captions written as short paragraphs, and an editor with room for them | this page |
| #41 (`824afad`) | Save failures report their reason; Approve no longer aborts silently | this page |
| #42 (`278f2a6`) | Blocking posts are named; a campaign moves as one from its first post | this page |
| #43 (`25f08ed`) | Composed content briefs stay within the limit; edits validate only what they change | this page |
| #44 (`bccfcba`) | The phone navigation drawer can open below 760px | this page |
| #45 (`76c40dc`) | Brand Kit assets can be selected and deleted in bulk | `BRAND_CUTOUTS_AND_MOCKUPS.md` |
| #46 (`474ef50`) | PRD added; handoff, architecture and rules restructured | this page |

## Current user-facing behavior


- Company → multiple social accounts; users may hold several companies and direct
  account assignments. Owner and Representative have different menu/API access.
- Generator supports Campaign and continuing Storyline. Concepts are reviewed
  before images in the normal UI; completed content requires final approval before
  entering the publishing calendar. API/internal options may request earlier media
  production; they do not replace final publication approval.
- Storyline uses Storyteller → Social Media Manager → Scheduler, followed by the
  content production agents. Provider/model choices and private user API keys are
  configurable. Paid actions include cost context in application dialogs.
- Account details → Memori cerita: create/select/rename/delete a named session or
  delete an individual memory. Generator continues the selected session. Each
  session owns its Bible, memory and episode progression; brand assets/rules are
  shared for the account. Old memory migrated to **Cerita awal**.
- Ide cepat calls the configured Conceptor and fills a detailed editable prompt
  from Brand Kit, selected memory, the user's prior proposals, published posts
  and authorized Instagram feed imagery when available. It does not publish or
  create images. Other members' private proposals are excluded.
- Uploaded style references precede logo/product inputs. Image generation makes
  the surrounding design; server composition overlays full original protected
  assets with proportional sizing. Final QC receives completed slides and sources.
- Newly uploaded PNGs retain a private original for composition, including alpha;
  the public publishing derivative is JPEG. Cleanup accounts for both copies.
- Beranda actions respect account scope, include partial failures and overdue DMs,
  and provide real Owner reconnect requests. Counts wait for account loading.

## Retried drafts reuse their completed stages


`processRun` skips any stage whose status is already `done`
(`if(steps.visual?.status!=='done')`). This is deliberate: a retry must not charge
the user again for concept, revision and visual work that succeeded.

The consequence cost real time during the 2026-10-27/28 work. Every image reviewed
that session came from **retried** drafts whose visual stage had completed before
the `art_direction` contract shipped. Those runs reused their old slide prompt,
`plan.art_direction` was `undefined`, `formatArtDirection` returned an empty string
and the whole block was omitted. The art direction therefore never reached the
image model, and the output still showed the flat-lay and props the new policy
names and refuses.

**Only a new campaign exercises a visual-stage change.** When judging whether
prompt work has any effect, create a fresh run; do not retry an existing draft, and
do not conclude a visual-stage change failed until a run that actually executed
that stage has been reviewed. As of this writing the art-direction work still has
no such review.

## Deployment incident: ghcr.io unreachable from the VPS


On 2026-10-27 two consecutive `deploy.yml` runs failed at **Deploy to the dedicated
VPS receiver** while build, non-root production-image test and image publish all
passed. The receiver could not reach the registry:

- first attempt: `docker login` succeeded, then the manifest `HEAD` timed out after
  60s (`dial tcp 20.205.243.164:443: i/o timeout`);
- second attempt: `docker login` itself timed out (`Client.Timeout exceeded while
  awaiting headers`).

Failing earlier on the second attempt looked like a degrading path and was reported
as sustained. It was not: a plain re-run roughly five hours later
([40633566477](https://github.com/lrmcorp/lrmsmmnew/actions/runs/40633566477))
succeeded with no change to the VPS, the workflow or the registry.

Lessons for the next occurrence:

- The receiver pulls **before** stopping the running container, so a pull failure
  leaves the current release serving and changes nothing. It is not an outage.
- Do not route around it. The deploy account is a forced-command receiver with no
  shell and no Docker-group access, and altering DNS, firewall, proxy or the
  registry as an incidental fix is forbidden by `AGENTS.md`.
- Re-run, then wait. Mirroring the image to another registry is a real option only
  if ghcr.io stays unreachable for an extended period, and it needs the user's
  decision and a new secret.
- `githubstatus.com` was outside the session container's allowed network domains,
  so a GitHub-side incident could not be confirmed either way.

## Known limitations and follow-up checks


0. **The art-direction work is unverified against a real run.** Every slide
   reviewed on 2026-10-27/28 came from a retried draft that skipped its completed
   visual stage, so no paid generation has yet received an `art_direction` block.
   Whether reference fidelity actually improved is unknown. A new campaign, not a
   retry, is required to find out. Do not report this work as effective until then.
1. Visual similarity is not measured as a percentage. JPEG encoding/scaling means
   exported pixels are not bit-identical. Source composition currently uses fixed
   reserved logo/product panels, not arbitrary reference-derived placement.
2. PNG originals converted before #8 cannot be reconstructed; re-upload when the
   original PNG/alpha is needed. Existing JPEG sources still remain usable.
3. At most four production reference images per run; Storyline reserves slots for
   its selected products/logo. A large catalog is not all attached to every image.
4. Instagram feed imagery is best-effort. Missing permission/CDN/media access must
   remain visible as unavailable; agents must not claim to have seen it.
5. Scheduler suggestions are contextual/heuristic, not measured optimal hours from
   account analytics. The calendar, conflicts and permission rules remain binding.
6. Deleting one memory rebuilds its summary from retained episodes and clears the
   previous generated Bible to avoid restoring deleted facts. It does not renumber
   surviving episodes or delete generated drafts, jobs, schedules or published posts.
7. Home's failed-post period uses post update time because no target failure timestamp
   exists. A thirty-day follower delta requires real baseline/current snapshots.
8. ChatGPT custom connectors depend on workspace/package support. No automatic
   reading of ChatGPT Projects or `sandbox:` image links is promised.
9. Backend readiness is not proof of live Meta publication/DM synchronization. Check
   target results and actual provider errors before diagnosing Meta configuration.

## Next-agent checklist


1. Inspect branch, `git status`, diffs and applicable AGENTS instructions before editing.
2. Read the current user task and the matching mockup notes; don't restart completed work.
3. Verify the actual frontend route/module, then follow it into services and schema.
4. Preserve data/permission/idempotency boundaries; use temporary fixture data.
5. Run relevant tests plus required CI gates; add durable coverage for concrete risks.
6. Update these documents for changed behavior. State unresolved items truthfully.
7. If pushing/deploying is authorized, inspect the PR checks and actual deployment
   conclusion, including receiver and public health steps. Attach created PRs in
   tools that support task artifacts. Do not stop at "image built".

## Incident and decision history

Newest first. Each entry records what was reported, what actually caused it and
what was decided, because several of these were misdiagnosed the first time and
the reasoning is the part worth keeping.

### Plans bridge: bugs found by reviewing and running it: 2026-11-23

A self-review of the plans bridge, plus running it rather than reading it, found
five real defects. Four were mine from the same day.

- **A compose change that would have broken the next deploy.** `INTERNAL_TOKEN:
  ${PLANS_BRIDGE_TOKEN:?...}` was written on the assumption that an inactive
  profile is not interpolated. It is: compose interpolates the whole file before
  applying profiles, so without that variable in `.env` *every* `docker compose`
  command failed, application included. Confirmed with `docker compose config`
  and fixed to `:-`, with the requirement enforced at the bridge's startup
  instead. The previous commit's claim that the deployment was untouched was
  wrong.
- **The terminal's WebSocket leaked on navigation.** The panel listened for an
  `lrm:dispose` event that nothing in this app dispatches. This app disposes a
  view through the `cleanupFor` WeakMap; the panel is registered there now.
- **Client disconnects did not stop a turn.** The route passed `req.signal`,
  which Express 5 does not provide, so the whole thing was a no-op and a caller
  that gave up left Codex running for the full timeout. An AbortController tied
  to the response close replaces it.
- **A failed first turn made the next one resume a thread that never existed.**
  Resume state was recorded when a conversation was first seen rather than when
  a turn completed. It is now only the on-disk marker, which also removes an
  unbounded in-memory set.
- The deploy pipeline carried no second image at all; it does now, behind
  `ENABLE_PLANS_BRIDGE`, with the receiver validating the bridge digest against
  its own repository.

Each fix has a test that was confirmed to fail without it: the abort and timeout
tests kill a hanging fixture and leave no orphaned process, the resume test fails
against the old `sessions.js`, and the browser check of Settings → AI plans was
verified by breaking the panel and watching the suite go red.

Still unverified, unchanged: no image build (no Docker daemon), no real sign-in,
no real model answer, and image generation on a plan remains untested.

### "Your plans": the owner's ChatGPT subscription as a provider: 2026-11-23

Built the plans bridge the owner asked for: a separate `teammates/` container
running the **official** OpenAI Codex CLI, signed in to their own ChatGPT plan,
behind an OpenAI-shaped API the application calls like any other provider. Full
design in [PLANS_BRIDGE.md](PLANS_BRIDGE.md).

The brief was written for the owner's other system, which is Python and has
WhatsApp. This is Node and has neither, so point 5 was ported to
`src/llm/providers.js` rather than copied, and "owner's own console or WhatsApp"
became the workspace Owner check.

**The flags were verified against the real CLI, not from documentation**, because
`developers.openai.com` does not resolve from this container. `@openai/codex@0.171.0`
was installed and inspected: `--device-auth` exists but is hidden from
`codex login --help`, and `exec` carries `--output-schema`, which the generator's
structured stages need and the brief did not mention.

Two findings came out of running the real binary rather than the fixture:

- A fresh `codex-home` volume has no `CODEX_HOME`, and the CLI then refuses every
  call with *"that path does not exist"*. The bridge creates it at startup; without
  that, the first deploy would have looked like a broken login.
- `codex exec` can block for the whole request timeout when it cannot reach
  OpenAI. It does not affect the signed-out path, because a turn checks
  `codex login status` first (local, instant) and returns 409 before reaching
  `exec`.

**Unresolved, and deliberately not claimed either way: image generation.** The
owner asked for images on their plan. The CLI binary contains `imagegen`,
`image_gen.generation`, an `imagegen_premium` feature flag and `gpt-image-1/1.5/2`
ids, so the machinery exists; whether it is reachable from `codex exec`, on a
given plan, and can write a file the bridge could return, needs a signed-in
account to test. (Superseded 2026-11-24: the flag was flipped at the owner's
request; see the images entry near the top.)

**Not verified:** the image has never been built (no Docker daemon here), there
has been no real sign-in and no real model answer, and whether Codex satisfies
each stage's JSON schema in practice is unknown. Building and promoting the
second image is also not wired into `deploy.yml`, which handles one image; the
service is behind a compose profile so the current deployment is untouched.

### Security audit with Cloudflare's methodology: 2026-11-07

Ran `cloudflare/security-audit-skill` (vendored at `.agents/skills/security-audit/`)
across the whole codebase: seven parallel hunters over access control, injection
and SSRF, cryptography and secrets, the AI/LLM and MCP surface, business logic,
client-side and availability, and obvious exposures with supply chain.

Every claim below was re-verified against the source before it was acted on, and
two agent claims did not survive that check:

- One hunter reported that MCP and REST were consistent for OAuth principals. It
  had compared only the `/posts` family; nineteen other mutating routes were
  reachable. The claim was wrong and the finding was real.
- A different hunter proposed `sessionOnly` on the destructive routes. That would
  also have blocked **API keys**, which are the owner's own credential and a
  documented automation path, so it would have shipped a functional regression.
  The boundary that was actually crossed is OAuth, and the gate now names it.

**Fixed in this pass** (each with a regression test confirmed to fail without the
fix):

| Finding | Severity | Fix |
|---|---|---|
| OAuth REST surface far exceeded the MCP OAuth tool set: `DELETE /accounts/:id`, `/admin/*` reads, media and comment routes all reachable by any client that completed the open consent flow | high | `src/routes/api.js`: the `/posts` denylist became a fail-closed allowlist, so a route added later is closed to OAuth by default |
| Decompression bomb at ingest: a 260 KB PNG carrying 268 M pixels decoded on the shared event loop | high | `src/services/media.js`: ingest now passes the 40 MP ceiling every other untrusted-pixel entry point already used |
| SSRF in `fromUrl`: `redirect:'follow'` never re-checked a hop, and the `dns.lookup` result was discarded because `fetch` re-resolves | high | folded onto the pinned-DNS, per-hop-revalidating pattern `ai-images.js` already implemented, and onto its stronger `publicAddress` list |
| Meta app secrets fell back to constants committed in this repository; the deploy scripts write them empty, and empty is falsy | high | `src/config.js` keeps the mock values only under `META_MOCK`; the webhook and account-deletion callbacks now return 503 rather than verify against an empty key |
| `completeUpload` deleted the media row on failure but left the file; no collector iterates anything but rows, so the bytes were unreachable forever | high | the catch now clears the file, as `saveBuffer` already did |

**Reported and NOT fixed** — these need either a decision or a change too large to
make safely in an audit pass. They are real; none is a style point:

- `purgePublishedMedia` is quadratic and runs on every 15 s worker tick: measured
  5.5 s of blocking at 8 000 media rows, which one member can create. Needs a
  reference table or a bounded candidate set, i.e. a schema change.
- `purgePublishedMedia` also ignores library membership and uploader: publishing
  one post can delete another member's team-library original.
- Rate limiting keys on the credential, and a user may mint 25 API keys, so one
  principal has 26x the intended budget.
- No aggregate storage quota anywhere; `usage()` is computed and only reported.
- No rate limit or lockout on `/auth/login`, `/auth/register`, `/auth/password`,
  and `verifyPassword` is a synchronous ~42 ms scrypt on the request thread.
- No idempotency bound to the actual publish call: a transient error after Meta
  commits can republish. MCP `create_post` dedupe is also defeated whenever
  `media_urls` is used, because the hash includes server-minted media ids.
- `ALLOW_INITIAL_SETUP` fails **open** (`!== '0'`) while `ALLOW_SIGNUP` fails
  closed. The live deployment is past setup so its window is shut, but the
  `install.sh` and root-compose paths would hand Owner to an anonymous visitor.
- Approval is not bound to the content that publishes: an approved scheduled post
  stays fully mutable.
- A partially-published post cannot be cancelled, so the human stop control is
  lost while a pending target is still queued.
- No CSP or `frame-ancestors`.
- `VPS_SSH_KEY` is a repository secret, which bypasses the `environment:
  production` gate the deploy workflow declares.

**Confirmed sound**, so the next agent need not re-derive it: no DOM XSS (the
`html:` sink in `h()` has zero call sites, verified independently twice), no SQL
injection, no command execution, no path traversal, no committed credentials in
the tree or in history, AES-256-GCM with per-operation random IVs and no
plaintext fallback, correct PKCE and refresh rotation, HMAC verification done on
the raw body with `timingSafeEqual`, and paid generation reachable only with a
session and the caller's own provider key.

### Public Privacy Policy and Terms pages: 2026-12-14

Meta will not switch an app to Live without a reachable Privacy Policy URL, and
Instagram messaging webhooks need a Live app. Production had none
(`/privacy` returned "Cannot GET"). `src/routes/metaCallbacks.js` now serves
`/privacy` and `/terms` (no sign-in, no data; operator name and contact email
from `PRIVACY_OPERATOR` / `PRIVACY_CONTACT_EMAIL`). Verified state on 2026-12-14
before this change: all 8 active Instagram accounts sync with status `empty`
(0 conversations, a successful call), webhook stats `received: 0`, Threads
OAuth redirects with the configured app and `/connect/threads/callback`, and
0 Threads accounts connected. Covered by one e2e step; not yet deployed.

Same release: Instagram Login webhooks reach an account only after
`POST /me/subscribed_apps` with that account's token, and nothing called it,
so webhook stats stayed at 0 even with the callback configured.
`finishConnect` now subscribes `messages,comments` best-effort (a failure never
fails the connection) and records the outcome under `webhook-sub:<account>`.
Owner-only `GET /v1/admin/webhooks` lists it; `POST /v1/admin/webhooks/subscribe`
re-runs it for every active Instagram account, for accounts connected before
this release. Meta still sends nothing until the app is Live, and DMs from
people without an app role still need Advanced Access for
`instagram_business_manage_messages`. Verified only against the mock.

### An empty DM inbox was diagnosed as a permission failure three times: 2026-11-03

After the paging release the inbox was still empty on two live accounts, and
the sync panel reported, for both: `Meta returned 0 conversations; 0 messages
saved`.

This was called an ungranted `instagram_business_manage_messages` three times
before the panel was actually read, and that was wrong. A missing permission
makes Graph return error code 10, which this codebase maps to
`permission_missing` and prints as "DM permission has not been granted". What
the panel showed was a **successful** call returning an empty list, which is a
different fault entirely. The endpoint
(`graph.instagram.com/v{ver}/{ig-user-id}/conversations?platform=instagram`) and
the token were both confirmed good by that 200.

The cause, confirmed with the owner: the **Meta app is still in Development
mode**. In Development mode the Graph API returns data only for people holding a
role on the app, and omits everyone else silently rather than refusing. Recent
DMs existed on both accounts, so Meta's "Requests folder inactive over 30 days
are never returned" rule was not the explanation either.

What was decided:

- No code fix reaches this. App Review must pass and the app must be switched to
  Live. The owner's earlier **Insufficient Developer Role** message is the same
  blocker seen from the other side.
- The empty-state advice now names Development mode **first**, because it
  previously listed only Connected tools and app permissions, and that omission
  is what cost three rounds of misdiagnosis on a live account.
- To verify the pipeline before App Review completes, add an Instagram account
  as a **tester** on the Meta app and DM from it: Development mode does return
  conversations involving role holders. That is also the only way to prove the
  paging walker against real Instagram rather than a stubbed `fetch`.

**Lesson for the next agent.** Read the sync panel before naming a cause. The
status codes this service already distinguishes (`permission_missing`,
`account_expired`, `rate_limited`, `invalid_response`, and a successful-but-empty
result) each mean something different, and guessing between them wastes the
owner's time on a live system.

### DM synchronization only ever saw the newest page: 2026-11-03

Reported as "DMs cannot be synchronized, not even the earlier ones". The inbox
was asking Instagram for one page of 25 conversations and one page of 25
messages each, and nothing ever asked for the page after that, so no amount of
re-synchronizing could reach a message older than the newest 25 in a thread.
Raising the limit was not the fix: Graph API caps the page size, and depth comes
from following `paging.next`.

What was decided:

- `src/meta/instagram.js` gained a shared `pagedData` walker, copied in shape
  from `listComments`, which already paged. `listConversations` and
  `conversationMessages` now take `{ limit, maxPages }` instead of a bare
  number. `conversationMessages` starts from the nested `messages.limit(N)`
  field and then follows that field's own cursor onto the `/messages` edge.
- The two-minute tick stays **shallow**, one page, because it only has to
  notice what is new and a deep walk every two minutes would spend the
  account's rate limit for nothing. A **deep** pass runs once per account
  automatically, recorded under `messages-backfill:<account>`, and again
  whenever asked. Page counts and sizes are configurable via `DM_*` env vars.
- The deep pass also skips the "conversation unchanged since last sync" shortcut
  that the shallow pass relies on, since the entire point is to reach messages
  older than the newest one already stored.
- `POST /v1/messages/sync` takes `history: true`, and the inbox has a second
  button, **Load earlier messages**, because an endpoint no interface reaches is
  not a feature the owner has.

**What this does not prove.** The walker is verified against a stubbed `fetch`
serving three pages, and the test was confirmed to fail without the paging
change. Nothing here was run against real Instagram: while Meta reports
**Insufficient Developer Role** and `instagram_business_manage_messages` is
ungranted, a deep pass returns exactly what a shallow one did, which is nothing.
Connecting the account in the product does not change that; the permission is
the blocker, not the depth.

### The phone navigation drawer could never open: 2026-11-01


Tapping the menu button on a phone dimmed and blurred the page but showed no
menu. The scrim was appearing and the panel was not.

`index.html` carries a `<style id="critical-ui">` block for first paint, and it
contains `@media(max-width:760px){ ... .side{display:none} ... }`. That block
sits at line 15, **after** the `<link>` to `app.css` at line 11. Equal
specificity, later in document order, so it beat `app.css`'s `.side{display:flex}`
permanently rather than only until the stylesheets arrived. `.side` is the
drawer itself, so below 760px no amount of `.side-open` could reveal it:
`app.css` sets `transform: none` when open, and a transformed `display:none`
element is still nothing.

Measured in a real browser at 390px: before, `display:none` with a zero-size
box while `body.side-open` and the scrim were both present; after,
`display:flex` at 260x844 and x=0, above the scrim.

The fix is the smallest one that keeps the block's purpose: the critical rule
becomes `body:not(.side-open) .side{display:none}`, so first paint still hides
the sidebar on a phone and the open state falls through to `app.css`. Moving
the whole block above the stylesheet links is the more principled fix and was
deliberately not done: every other rule in it currently overrides the sheets,
and changing that wholesale is a far wider blast radius than this bug warrants.

`test/redesign-browser.cjs` now asserts, at 375px, that the drawer is hidden,
that opening it gives a panel over 200px wide fully slid in with
`display:flex`, and that closing hides it again. **Verified that it fails
without the fix**: reverting the rule alone produces `the phone navigation
drawer is visible when opened`. The assertions deliberately perform no
navigation, because two extra route changes were enough to trip the
application's own rate limiter and break a later assertion in that suite.

### Why every edit on that campaign failed: 2026-10-31


`Brief is required and must not exceed 10,000 characters.` on a schedule move,
and the same on a caption edit the day before. One cause.

`createPlan` stores each content's brief as the campaign brief plus that
content's own idea:

```js
`${body.brief}\n\n${idea.title}: ${idea.brief}`
```

Nothing bounded the sum. The reported session's own direction was at the field's
maximum (its counter read `10,000 / 10.000`), so every one of its thirty
contents was stored over the limit. Creation never checks the composed value, so
the campaign was created happily and only later edits failed.

`updateContent` then re-validated the **stored** brief on every PATCH, even when
the caller sent none. A caption edit sends `content` alone, a schedule move
sends `scheduled_at` alone, and both were refused by a rule about a field
neither of them touched.

Both halves fixed. `composeContentBrief` caps the stored brief at `BRIEF_LIMIT`,
eliding the shared campaign part because the content's own idea is what makes it
different. `updateContent` validates only what the request actually changes, so
drafts stored before this fix become editable again with no migration, and an
over-long brief the caller does send is still refused, now naming its length.

This is what the diagnostics in #41 were for: the previous report said only
"Something went wrong", and the message that replaced it pointed straight at the
cause.

### Naming the posts that block an approval, and moving a campaign as one: 2026-10-31


Approving a 30-draft campaign reported `4 posts do not have a future schedule.
Edit their schedules first.` and stopped there. Counting them is no help across
thirty drafts: the notice now lists each blocking post by its time and title,
each one opening that draft on a click, with `Select only these N` to narrow the
selection and `Move them to the future` to fix them in place. Eight are listed
and the rest counted.

`reschedule` asked for a number of days. That made the user do the arithmetic
and could not express "start on Monday at nine". It now asks for the new time of
the **first** selected post, prefilled with its current slot, and every other
selected post moves by that same delta, keeping its spacing. A new first time in
the past is refused with the reason, since those posts still could not be
approved.

`inputDialog` gained an optional `type`, defaulting to `text`, so the schedule
is picked rather than typed.

**Verified in a real browser** against a seeded campaign of eight drafts, three
of them in the past, because this logic lives inside the workspace closure and
the browser suite is coupled to its own fixtures (see RUNBOOK). The notice named
the three; `Move them to the future` with 5 Nov 09:00 produced 09:00, 10:00 and
11:00, their one-hour spacing intact, leaving the other five alone; selecting
all and moving the earliest from 4 Nov 00:16 to 10 Nov 07:30 moved all eight by
that same delta. No console errors.

Checked while there and **not** a bug: `fmtSlot` renders WIB correctly. A time
three hours in the past showed as 21:17 against `Intl` in `Asia/Jakarta` giving
21:17 for the same instant.

### A failed save hid its reason and silently blocked Approve: 2026-10-30


Reported together: editing a draft showed "Could not save. Something went wrong.
Try again.", and pressing Approve on a 26-draft selection did nothing at all.

They are one chain. `approve()` in `content-workspace.js` began with

```js
for(const saver of drawerSaves){await saver.flush();if(saver.error)return;}
```

so once any open drawer's autosave was in an error state, Approve returned
without a word. It now names the problem and tells the user to fix or close that
draft first.

`autosave` discarded the server's message and printed `common.error`. `errMsg`
already produces a good sentence from a validation failure, so the information
existed and was thrown away at the last step. `errorReason` in `ui.js` now
reports what the server said, falling back to the status and code. This is the
third generic message this week that sent diagnosis the wrong way, after
`Invalid request_id or session direction` and `Brief and request_id are
required`.

**The underlying save failure is not diagnosed.** `updateContent` was exercised
against a plan-created run carrying rotated references, in `review` status with
real media, over caption-only, caption-with-schedule, caption-with-media and
repeat saves. Every one succeeded, and `getRun` returns `media_ids` as an array,
so the client's `mids.join(...)` comparison is sound. `audit()` swallows its own
errors and cannot fail a request. The next report will carry the server's actual
message; do not guess before then.

### Captions came back as one block of prose: 2026-10-30


A reviewed caption ran as a single unbroken paragraph. The display was not at
fault: both the phone preview and `.cap` already set `white-space: pre-wrap`, so
newlines would have rendered. The caption genuinely had none.

Nothing asked for them. The JSON contract said only `Caption <=2200 characters`,
and a model writing into a JSON string does not add real newlines unless told
to. `caption-policy.js` holds `CAPTION_SHAPE`: a hook of one or two lines, which
is all a reader sees before "more", then one to three short paragraphs separated
by blank lines, a closing line of its own, and hashtags on a final line. It says
explicitly to use real newline characters.

It is applied at every stage that writes or keeps a caption, because a caption
that gains its paragraphs at one stage and loses them at the next is no better
than one that never had them: the concept and revision contract, the Storyteller,
the Manager as a correction to make rather than approve, the visual stage which
now carries the caption forward "including its blank lines", and the Final
Reviewer as a check.

The draft editor's caption box was four rows, which could not show a
multi-paragraph caption or leave room to add one. It is now twelve rows, 260px
minimum, and vertically resizable.

### Application branding: 2026-10-30


The interface used a text wordmark built in CSS. It now uses the Liando Reyfort
Management lockup supplied by the owner, in `public/brand/`:

| File | Size | Use |
|---|---|---|
| `lrm-logo.png` | 2000x569 | the lockup, sidebar and sign-in |
| `lrm-logo-light.png` | 2000x569 | the same artwork in white, for dark panels |
| `lrm-mark.png` | 419x569 | the monogram alone |
| `lrm-mark-light.png` | 419x569 | white monogram |
| `favicon.png` | 512x512 | the monogram centred on white, also the apple-touch-icon |

Each is trimmed from the supplied artwork and kept at its **native** pixel size,
and the stylesheet sets **width only**, so the browser scales every instance on
the artwork's own proportions. The square icon pads the monogram rather than
stretching it. Measured in a real browser: rendered 160x46, ratio 3.5153 against
the source's 3.5149, a sub-pixel difference.

`theme-color` moves from the old green to `#ffffff`, since the mark is black on
white. The product name in the title, strings and documentation is unchanged:
renaming LRMsmm was not asked for and touches far more than branding.

Noted while checking the rendered pages and **not** fixed here, to keep this
change to branding: the Home page's "Today's schedule" card links out with the
label `Kalender`, which the English UI gate does not catch.

### Text-only stages on Gemini Flash: 2026-10-30


Chosen by the account owner to cut running cost without waiting on OpenAI's
Sign in with ChatGPT approval. The split is by what a stage actually does:

| Stage | Provider | Why |
|---|---|---|
| concept, revision, manager, scheduler | `gemini / gemini-2.5-flash` | moves text around; Flash is multimodal, so the references it receives still arrive |
| storyteller | `anthropic / claude-sonnet-5-5` | carries a session's whole arc |
| visual | `anthropic / claude-opus-5` | reads the uploaded references at full detail |
| final | `anthropic / claude-sonnet-5-5` | looks at the finished images before a human does |
| image | `openai / gpt-image-2.5-sunburst` | no alternative at this quality |

Gemini also has a free tier, so these stages may cost nothing at this volume. A
missing Gemini key is not a failure: `settings()` already falls back to whichever
provider the account has a key for.

**Stored settings still win, and that is why `resetSettings` exists.** An account
that saved an agent team once could never pick up a better default. `DELETE
/v1/generator/settings` removes the stored row so the defaults apply again, and
the Agent team dialog offers it as "Use recommended team" behind a confirm. It is
audited as `generator.settings.reset`.

Tests that identified a stage by `response_format.json_schema` or read
`messages[1].content[0].text` were asserting the OpenAI request shape, not the
thing they were about. They now read the schema and the user text from whichever
shape the provider uses. Expect more of these whenever a role's provider moves.

### Storyteller on Claude Sonnet, and why a preset overrode it: 2026-10-30


The Storyteller carries a whole session's arc and ran on `gpt-4.1-mini`, which
is also the model that returned a content type the session could not produce.
Its default is now `anthropic / claude-sonnet-5-5`, chosen by the account owner.

A default alone would not have reached this account. `applyPreset` in the
workspace set **every** text role to one provider, `keys.has('openai') ? 'openai'
: ...`, so choosing Economy, Balanced or Quality moved the Storyteller back to
OpenAI whatever its default said. A preset picks the model tier, not the
provider: each role now keeps its own provider whenever there is a key for it,
and only moves when there is none.

A saved configuration still wins. Anyone who has saved AI settings keeps the
stored Storyteller model until they change it in the interface or press a preset
again, which is deliberate.

`test/storytelling.js` identified requests by `response_format.json_schema`,
which is the OpenAI shape, so every storyteller assertion broke the moment the
role moved to Anthropic. The helpers now read the schema, the user text and the
attached images from whichever shape the provider uses, which is what those
tests were always about.

### The count and the date range decide, not the posting times: 2026-10-30


Twelve posts over six days with two chosen times was refused, and twelve posts
over three days was impossible. Capacity was `days x chosen times`, minus any
time already past today and any slot held by an existing draft, so a session
started in the afternoon lost its first day and the workspace told the user to
extend the range. The count and the range are what the user actually decided.

`public/schedule-times.js` holds `perDayFor(count, days)` and
`fillPostingTimes(times, perDay)`. The times the user chose are always kept;
extra ones are placed in the widest gaps between them, within 06:00-21:00 WIB
and at least thirty minutes apart, rounded to five minutes so they read like a
person set them. Twelve posts over three days becomes four a day on its own:
`11:19, 15:00` becomes `08:40, 11:19, 15:00, 18:00`. `slotsFor` starts at the
arithmetic need and adds one more time a day until the posts fit or a day cannot
hold another, which also absorbs times already past and slots reserved by other
drafts. `createPlan` returns the effective `posting_times`.

The module is shared verbatim by the workspace and the scheduler, because the
gate that decides whether a session may start and the code that places the posts
must agree. It is dependency-free and holds no DOM or database access.

**Behaviour change, deliberate.** A plan whose chosen times have all passed today
no longer fails: a later time is added that same day. A capacity error now means
the range genuinely cannot hold the count, and its message says so rather than
suggesting more times. Two tests asserted the old refusals and were updated, not
loosened: `test/generator.js` same-day planning and
`test/account-specialist-session.js` six episodes in two days.

### Two Storyline session failures: 2026-10-30


**"Carousels require at least two slides. Automatic repair also failed."** The
Storyteller returned `content_type: carousel` for a one-image session. The system
prompt did ask for carousels only when `requested_slides` is at least two, but
`sessionSchema` offered `['image','carousel','reel']` unconditionally, so a
lightweight model could pick a type the session could not produce, and the whole
session died on it. The schema is now built per session: `storyContentTypes`
offers `carousel` only at two or more slides and `reel` only when the account has
an uploaded video, and the prompt names the same list. The `validate` check stays
as the backstop. This also removes the matching "Reels must use a video available
in the account catalog" failure for accounts with no video.

**"@manisky.id: Invalid request_id or session direction."** The workspace
appended its own rules (language, emoji, asset preservation) to the user's text
before sending: `direction: (brief.value + '\n' + rules).trim()`. The field's
`maxlength` is 10,000 and so is the server's limit, so a brief typed to the end
of the field always went over and failed the session. The campaign path sliced
to 10,000 instead, silently cutting the rules off the end.

Those rules were pure duplication: they are prepended to every agent's
instructions, the language also travels as `caption_language`, and asset
preservation is appended server-side at every stage. The client now sends the
user's own text unchanged.

Both validators were also splitting one message across unrelated faults. A
full-length direction reported itself as an invalid `request_id`, which sent
diagnosis the wrong way. Each fault now has its own message and an oversized one
states the actual length and the limit.

### One product per content, and not every content a product: 2026-10-30


Twelve posts in a campaign showed the same product twelve times. The cause was
in the workspace, not the agents: it picks the **first** product asset in the
Brand Kit and attaches it to the whole plan, and `createPlan` then wrote one
reference set across every run.

`catalogProducts` reads the account's own `account_brand_assets` of category
`product`, ordered by the Brand Kit's own order, and `rotateProductReference`
swaps this content's product into the client's reference set while keeping its
logo and visual picks and respecting the four-reference contract. Twelve
contents against twelve products use twelve different ones; against four they
cycle evenly. Each rotated set is validated like any other before it reaches a
run, and with fewer than two products nothing changes.

Separately, a feed of nothing but product photographs reads like a catalogue.
`SHOT_TYPES` entries now carry a `product` flag and one of the six is a
typographic card: one short line in the account's voice, no product, no
packaging, no hands. `product:false` also filters the product references out of
that run **before** the concept stage reads them, so no stage can drift back to
a packshot with words over it, `mockupDirection` is empty and
`steps.image.product_mockup` is false. One content in six is type-led; the ratio
is the length of the list and the position of that entry in it.

### Logo sized as a signature: 2026-10-29


Corner placements were 20% of the width by 7% of the height, which still read as
a banner at the top of the slide. They are now **13% by 4.5%**, roughly a third
of the previous area, and `hero-center` drops from 34% by 13% to 24% by 9%.

Placement was tidied at the same time. Every corner box sits on the same 6%
margin the artwork uses, and the three bottom boxes now end exactly on it
(`top: .895` + `height: .045` = `.94`), so the mark lines up with the frame
rather than floating near it. `protectedLayout` tells the model the mark is a
small signature and not to open an oversized empty band or a header strip for
it, since the reserved area shrinking is useless if the composition still leaves
a banner-sized gap.

Two assertions in `test/protected-composition.js` had to be corrected rather
than loosened: they compared integer pixel positions against float boundaries
and compared two rounded aspect ratios for exact equality, both of which only
held by luck at the old sizes. They now compare against the floored boundary and
assert each rendered box matches its source ratio to within one pixel.

### The brand name in the quoted headline: 2026-10-29


Release #29 banned the brand name from drawn lettering, and it still appeared.
The ban was only in the image prompt, while the headline is authored one stage
earlier. The Visual Conceptor wrote "… dengan MANISKY" into the slide prompt as
quoted on-image text, and the prompt also says quoted text is rendered verbatim,
character for character. Two rules, flat contradiction, and verbatim won.

Fixed at all three points. The Visual Conceptor is now given the account's own
banned words and told the headline must read complete without them.
`stripBrandFromQuotes` then removes those words from inside the quoted spans of
every slide prompt, together with a connector that only existed to introduce
them, so "Manicure Cantik Tanpa Kerumitan dengan MANISKY" becomes "Manicure
Cantik Tanpa Kerumitan"; a quote that was nothing but the brand is dropped
entirely. Only quoted spans are touched, so the brand described as printed on
packaging in the scene is left alone. The image prompt now says the ban outranks
the verbatim rule. The Final Reviewer flags lettering in the wrong language and
any brand name drawn as lettering.

### One output language per run: 2026-10-29


A session set to English produced an Indonesian headline and caption, and the
headline ended "dengan MANISKY" beside the composited mark.

The language was stated in three places that could disagree. The workspace
prepends the session choice to every agent's instructions. The account's Brand
Kit compiles "Write captions and on-image text in Bahasa Indonesia." into
`brand_notes`, which travel into the prompt twice: as `reference_notes` inside
`referenceDirection`, and as `brand_rules` inside the account specialization. The
JSON contract added "Write caption in the brief's language", and the brief is
whatever the user typed. Both competing statements sit *later* in the system
prompt than the session choice, so the session choice lost — the same
self-contradiction that caused the duplicate wordmark.

`output-language.js` resolves it once: session choice, else the Brand Kit default
parsed from the notes, else `id`. `generator_runs.caption_language` stores the
answer at creation (empty on older rows, which fall back to the Brand Kit exactly
as before). `stripLanguageDirectives` removes every language sentence and the
`Caption language:` marker from the notes before they are embedded, the contract
line is gone, and `outputLanguageClause` states the answer last and says in words
that it outranks the brand rules, the account profile and the brief's own
language. It is appended to the planner, concept, revision, visual, image and
Final Reviewer prompts, and to the Storyteller and Manager. `quickIdea` no longer
hard-codes Bahasa Indonesia: the brief it writes becomes the campaign brief, so
that one line was enough to carry Indonesian through the whole pipeline.

The language is derived state, so it stays out of the idempotency hash on both
paths, like `base_revision`.

### Logo seated in the emptiest area: 2026-10-28


`resolveLogoPlacement` measured every slot but only moved the mark when its
requested slot was outright busy (greyscale stdev above `BUSY_STDEV`) *and* a
calmer slot read below 75% of it. A mark in a merely-adequate corner therefore
stayed there while a genuinely empty corner went unused, which is what "not
properly seated where the blank space most" described.

Relocation now also fires on a plain margin: `PREFER_CALMER_BY = 5` stdev above the
calmest corner is enough on its own, with the old busy/`CLEARLY_CALMER` rule kept
for the clearly-occupied case. `CORNER_PLACEMENTS` excludes `hero-center` from both
sides of the decision: a hero mark owns the centre by design, so it is never
relocated and never a fallback to drift into.

Still a measurement of *quietness*, not of contrast. A flat area the logo's own
colours disappear into reads as ideal. Contrast remains a human review point.

### Identical layouts across one campaign: 2026-10-28


Every content in a campaign came back with the same composition and only the text
differed. Nothing in the pipeline asked for variety: each content's visual stage
runs independently, gets the same references, the same art direction and the same
policy, so the model converges on the one arrangement that best fits the brand. The
art direction is deliberately prescriptive about palette, light and typography, and
that is correct — the repetition was in *framing*, which nothing had an opinion
about.

`generator.js` now assigns a shot type. `SHOT_TYPES` holds five compositional
archetypes (product as sculptural hero in empty space; tight crop on finish and
texture; held or in use with the person partly cropped; type-led frame with the
product small against a calm area; off-centre lifestyle moment). `shotTypeFor(row)`
finds the row's position among its same-plan, same-account siblings ordered by
`created_at, id` and returns `{index,total,shot}`, cycling through the list. The
visual system prompt opens with that assignment and states plainly that the other
contents in the campaign are getting different framings on purpose, and that
palette, light, typography and treatment still come from the references — only the
framing is assigned. A run with no campaign siblings gets `null` and no clause.

Position is derived at prompt time rather than stored, so a retried draft that
re-runs its visual stage keeps the same index. Six contents reuse the first shot
type; that is intended, five distinct framings is the variety the complaint was
about.

### Duplicate brand wordmark: 2026-10-28


A reviewed slide carried two brand wordmarks: the original the server composites
into the reserved header, plus one the image model drew. A third, printed on the
product box in the scene, is legitimate packaging.

The rule against drawing a logo existed but sat early in the prompt in a single
clause, while `referenceDirection` immediately above it asked the model to carry
over the references' **text hierarchy**. The uploaded references are the brand's
own marketing images and prominently feature its wordmark, so reproducing it read
as following the instruction. The prompt contradicted itself and the earlier,
weaker clause lost.

`protectedLayout` now states the rule where a logo will actually be composited,
late in the prompt and as its own block: one official mark is added by the server,
so brand lettering drawn as a design element is a duplicate. It resolves the
conflict in words — a reference's text hierarchy means its type sizes, weights and
spacing, and the position its wordmark occupies is reserved empty space. Brand
lettering genuinely printed on the product or packaging in the scene stays allowed.
The Final Reviewer counts brand marks per slide and treats a second drawn one as
blocking. This improves the odds and guarantees human review; no server-side check
detects drawn lettering, and a generative model cannot be made to comply.

### Anthropic models refreshed: 2026-10-27


Read from Anthropic's own deprecations page, which **corrected an earlier claim
in this session**. `claude-sonnet-4-5` was reported here as already retired; it
is not. The accurate status at the time of writing:

| Model | State | Date |
|---|---|---|
| `claude-opus-4-1-20250805` | **Retired** | 2026-08-05 — requests fail |
| `claude-sonnet-4-5-20250929` | Deprecated 2026-09-30 | Retires **2026-11-30** |
| `claude-haiku-4-5-20251001` | Active | Not sooner than 2026-10-15 |

So the Concept Reviewer was **not** broken: the dateless `claude-sonnet-4-5`
alias resolves to the deprecated dated snapshot, which still works until
2026-11-30. `claude-opus-4-1` was genuinely retired and was still offered in the
picker, so any user who had selected it was failing.

The catalog is now `claude-sonnet-5-5` (default), `claude-haiku-5-5`
(lightweight) and `claude-opus-5-5` (detailed), and the Concept Reviewer default
moved to `claude-sonnet-5-5`. Sonnet 5.5 is also cheaper than Sonnet 4.5 per
token, so this is not a cost increase.

`RETIRED_MODELS` was renamed `SUPERSEDED_MODELS` because its meaning widened: it
now covers ids that fail today **and** ids with a published retirement date, so
`claude-sonnet-4-5` migrates ahead of 2026-11-30 instead of breaking on it.
`claude-haiku-4-5` is Active and is deliberately left alone — being older than
the current generation is not a reason to override someone's choice.

Checked while reading that page: `temperature`, `top_p` and `top_k` return 400
from Anthropic API version `2026-10-21`. This application sends none of them and
pins `anthropic-version: 2023-06-01`, so it is unaffected.

### Retired image model: 2026-10-27


**OpenAI shut `gpt-image-1` down on 2026-10-23.** Every Image Creator run failed
with a provider HTTP 400 from that date. The stage error said "Check the model
and provider account", which was a guess from the old generic error path, and the
rejection left no entry in OpenAI's request logs. This was unrelated to the visual
quality work deployed on the 27th, which merely coincided with it.

The default and catalog now use `gpt-image-2.5-sunburst`, with
`gpt-image-2.5-flare` also selectable. `RETIRED_MODELS` in `src/llm/providers.js`
maps a retired id to its replacement wherever a stored configuration is read:
saved agent settings, a settings save, and the agents snapshotted into an older
`generator_runs` row, so retrying a draft created before the shutdown reaches a
live model. Only retired ids are remapped; a working model a user chose is left
alone.

### input_fidelity belongs to the gpt-image-1 line only

Moving to `gpt-image-2.5-sunburst` surfaced a second rejection, reported by the
new diagnostics as `invalid_input_fidelity_model / image_generation_user_error`.
`generateImage` sent `input_fidelity: 'high'` on every OpenAI edit request. Only
the gpt-image-1 line accepts it; gpt-image-2 and later hold each supplied
reference at high fidelity on their own and reject the parameter outright. It is
now sent only when the model id matches `^gpt-image-1`, which keeps it working
for `gpt-image-1.5` until that model's 2026-12-01 shutdown. **Omitting it does
not reduce reference fidelity on 2.5**, so brand/product reference behavior is
preserved rather than traded away.

### The rest of the catalog is also stale

Deliberately **not** changed in this release, at the user's direction, but due:

- OpenAI text `gpt-4.1-mini` (default for five agents), `gpt-4.1`, `gpt-4o`,
  `gpt-5.1-codex-mini` — superseded by the GPT-5.6 line (`sol`, `terra`, `luna`).
- Anthropic: **done 2026-10-27**, see below.
- Gemini `gemini-2.5-flash` (Final Reviewer default) is deprecated and limited to
  projects that already used it; `gemini-2.5-flash-image` has conflicting shutdown
  dates reported (2026-10-02 vs 2027-03-15). `geminiModels()` reads Gemini's live
  catalog, so that provider partly self-heals; the hardcoded defaults do not.

Sourcing: the Anthropic lineup was read from the official docs. OpenAI's and
Google's documentation hosts were unreachable from the session container, so
those points come from search results and secondary sources that conflict on some
dates. Verify against each provider's own deprecation page before acting.

### Visual quality update: 2026-10-27


Generated slides ignored the account's uploaded references and reproduced a
generic marketplace flat-lay, with the server logo composited over the generated
headline. Fixed in three places: a required `art_direction` contract carrying the
Visual Conceptor's concrete observations into every image prompt, an explicit list
of refused defaults in `VISUAL_DESIGN_POLICY`, and measured logo placement in
`protected-composition.js` that will not stamp the original over lettering.
See [Hallmark Generator](HALLMARK_GENERATOR.md) and [cutouts and mockups](BRAND_CUTOUTS_AND_MOCKUPS.md).

Verified with mocked providers only: 69 production-mode backend checks, 40
application checks, 6 deployment tests, the English/SVG gates and the real-browser
redesign workflow. No paid image was generated and no post was published, so the
visual improvement itself is **not** demonstrated — it needs a real run reviewed by
a human. `test/browser-storytelling.cjs` and `test/browser-components.cjs` fail on
this checkout both before and after this change: they still expect the retired
Indonesian interface. They are not part of CI and were left alone.

### Brand asset update: 2026-10-23


Automatic white/transparent-margin preparation and in-scene product mockups
supersede the older full-photo product overlays. Logos still use source cutouts.
See [cutouts and mockups](BRAND_CUTOUTS_AND_MOCKUPS.md) for modes, limits and tests.

### Current implementation update: 2026-10-23


The current fix adds English UI/error messages, per-account agent context, direct
Drafts session navigation, capacity guidance and bounded malformed-story repair.
See [account-agent sessions](ACCOUNT_AGENT_SESSIONS.md). The earlier deployment
record above remains historical until the new release passes the actual receiver.
Preserve main’s Brand Kit raw-length fix, personal AI settings entry, available-key
provider defaults, Codex Responses adapter and ffmpeg/ffprobe CI setup.

- **2026-12-24, DM replies up to 7 days (Human Agent tag).** Between 24 hours and
  7 days after the customer's last message, `sendMessage` sends with
  `messaging_type=MESSAGE_TAG, tag=HUMAN_AGENT` (every LRMsmm DM reply is typed by
  a person). Conversations expose `reply_mode` (`standard` | `human_agent` | null)
  and `reply_window_ends_at` is the effective end (24 h or 7 d). If Meta refuses
  the tag (Human Agent not approved in App Review), the API returns 422
  `human_agent_unavailable` with Meta's reason. Customer photos now show in the
  thread instead of "[attachment]". Tested with the Graph mock only; whether the
  live app has the Human Agent feature is unknown.
