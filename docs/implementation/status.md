# Implementation handoff and evidence ledger

Updated: 2026-12-29. Status: design accepted; product implementation not started.

Tracking issue: [#1 — implement M0–M4](https://github.com/romanticamaj/gDownloader/issues/1).

## Start here

Read AGENTS.md, the [implementation plan](../superpowers/plans/2026-11-17-extension-implementation.md),
[experience spec](../specs/video-download-experience.md) and
[acceptance matrix](../testing/video-download-acceptance.md). Inspect actual checkout
and installed tooling before acting. Planning is published on
`docs/video-capture-requirements`; start from that branch (or a descendant containing
the plan), not foundation-only main. Recheck Git status and preserve unrelated edits.

The [extension design](../plans/2026-12-26-extension-design.md) and
[ADR 0003](../decisions/0003-zero-bundler-extension.md) were **accepted on 2026-12-29**
and supersede the task breakdown (T0–T9, pnpm/WXT/React) in the plan below. Requirement
IDs, acceptance IDs E01–E24 and the TDD rules remain in force.

Next ready work: the first `pending` row below whose dependencies are done. No extension, `npm` scripts or product tests exist yet; do not claim them
until the task that creates them lands. The design owns task definitions; this file owns
current progress.

| Task | State | Depends on | Evidence |
|---|---|---|---|
| G-mux measurement (Chromium, 2 GB+) | **done** — pass | — | [capability evidence](capability-evidence.md), [ADR 0004](../decisions/0004-container-conversion.md) |
| 0.1 core: sniff, hls, dash, plan | **done** | — | See evidence below |
| 0.2 core: identity, naming, estimate | **done** | 0.1 | See evidence below |
| 0.3 core: job state machine, scheduler | **done** | 0.1 | See evidence below |
| 1.1 manifest, service worker, app shell | **done** | — | See evidence below |
| 1.2 package check and build script | **done** | 1.1 | See evidence below |
| 1.3 Playwright harness and mock site | **done** | 1.1 | See evidence below |
| 1.4 design tokens, components, static prototypes | **done** | 1.1 | See evidence below |
| 2.1 content script detection | **done** | 0.1, 1.3 | See evidence below |
| 2.2 network observation and matching | **done** | 2.1 | See evidence below |
| 2.3 page list, badge, on-video button | **done** | 2.2, 1.4 | See evidence below |
| 2.4 per-site permission flow | **done** | 2.1 | See evidence below |
| 3.1 stage store and job store | **done** | 0.3, 1.3 | See evidence below |
| 3.2 transport | **done** | 3.1 | See evidence below |
| 3.3 multi-job engine | **done** | 3.2 | See evidence below |
| 3.4 assembly and container conversion | **done** | G-mux, 3.1 | See evidence below |
| 3.5 destinations and receipts | **done** | 3.4 | See evidence below |
| 4.1 downloads page tables | **done** | 3.3, 1.4 | See evidence below |
| 4.2 progress, details, controls | **done** | 4.1 | See evidence below |
| 4.3 locales, themes, accessibility | **done** | 4.2, 2.3 | See evidence below |
| 4.4 Doctor | **done** | 3.5 | See evidence below |
| 5.1 source expiry and guided refresh | **done** | 3.3, 2.2 | See evidence below |
| 5.2 failure classes, quota | **done** | 3.3 | See evidence below |
| 5.3 resume after tab close and restart | **done** | 3.3 | See evidence below |
| 5.4 message validation and boundaries | **done** | 2.3, 3.3 | See evidence below |
| 6.1 large-file and memory measurement | **done** | 3.5 | See evidence below |
| 6.2 privacy policy, permission rationale | pending | 2.4 | None |
| 6.3 package, docs, regression checklist | pending | all | None |
| Release gates R1–R10 (design §9.4) | pending | all | None |

Definition of done, the compatibility and interruption matrices, release gates and stop
conditions are in the [design §9](../plans/2026-12-26-extension-design.md). The older
T0–T10 table is superseded and removed; its history is in Git.

## Task evidence format

For each completed task, append:

```text
Task / requirement IDs / acceptance IDs:
Commit or working-tree revision and owned paths:
RED command + expected observed assertion failure:
GREEN command + result:
Broader checks and browser/OS/permission context:
Artifact bytes/hash and receipt (if applicable):
Remaining limitations / dependency gate / next ready task:
```

Mark completed only after its real gate passes. A test runner import error is not
TDD RED. Mocked browser APIs are unit evidence only. Record failures by name and
never hide pending native/large-file tests behind a green aggregate status.

## Task evidence

### 0.1 core: sniff, hls, dash, plan — 2026-12-29

- Requirements / tests: VID-03, VID-06 (recognition by content), ASM/SEC limits; informs E20, E21.
- Paths: `extension/src/core/{errors,constants,select,sniff,hls,dash,plan}.mjs`, `scripts/lib/core-purity.mjs`, `test/core/{sniff,hls,dash,plan,purity}.test.mjs`.
- RED: `node --test "test/**/*.test.mjs"` against empty stubs — 23 of 24 failed on assertions (undefined results, missing rejections).
- GREEN: same command — 24/24. The planner tests are the experiment's own cases moved to ES modules; new cases: `describeHls` separates handled features from refused layouts, `buildPlan` loads child playlists through an injected reader, non-http(s) resources are refused, core purity is checked on raw text.
- Broader: `npm test` (core plus the 48 reference tests) passes on macOS, Node 22.
- Not covered: no network, storage or browser behavior; `experiments/` is unchanged and still the reference.

### 0.2 core: identity, naming, estimate — 2026-12-29

- Requirements / tests: IDENTITY-01, RESUME-02, NAME-01/02, INFO-01/02; pure parts of E07, E21, E23.
- Paths: `extension/src/core/{identity,naming,estimate}.mjs`, `test/core/{identity,naming,estimate}.test.mjs`.
- RED: against empty stubs 14 of 15 new tests failed on assertions; the remaining one compared two undefined values and was strengthened to assert the key's content.
- GREEN: `npm test` — 39 core tests pass (87 with the reference suite).
- Behavior: layout identity is the shape of the plan (paths below the directory shared by a track's resources, byte ranges, rendition, duration), independent of signatures in query, host or any directory; reuse needs an equal layout and a matching content probe. Titles are ranked by how closely they belong to the video; identifiers are not titles; names are sanitized for Windows, macOS and Linux and reserved case-insensitively. Estimates state their basis; unknown stays null.
- Not covered: hashing and the actual content probe (engine, task 3.x); DOM extraction of title candidates (task 2.3).

### 0.3 core: job state machine, scheduler — 2026-12-29

- Requirements / tests: VID-05, QUEUE-01/02, LEASE-03; pure parts of E06, E09, E14.
- Paths: `extension/src/core/{job,scheduler}.mjs`, `test/core/{job,scheduler}.test.mjs`.
- RED: 13 of 13 new tests failed against empty stubs.
- GREEN: `npm test` — 52 core tests pass (100 with the reference suite).
- Behavior: queued → resolving → downloading → assembling → exporting → completed, with paused, typed waiting, failed and canceled; completion requires a destination receipt; each start is a new epoch and older writers are refused; an export failure resumes at export. Two active jobs, six requests globally, three per job, one assembly, a per-job buffered-byte ceiling, fair round-robin allotment, typed failures (403 is not treated as expiry) and capped finite retries.
- Not covered: persistence, real concurrency and timing (engine, tasks 3.1–3.3). The limits are starting policy, not measured optima.

### 1.1 manifest, service worker, app shell — 2026-12-29

- Requirements / tests: SEC-01 (no site access at install), QUEUE-03 (downloads page exists as an extension page).
- Paths: `extension/{manifest.json,sw.js,app.html,panel.html,app.css}`, `extension/_locales`, `extension/icons`, `extension/src/app/{open-app,app-main,panel-main}.mjs`, `scripts/make-icons.mjs`, `test/app/open-app.test.mjs`, `test/e2e/helpers/extension.mjs`, `test/e2e/shell.e2e.mjs`. Removed the placeholder `apps/`, `packages/` and `tests/` folders of the superseded layout.
- RED: `openApp` unit tests 3/3 failed against a stub. The browser smoke test was shown to fail (0/2) when a page logs an error, then pass again.
- GREEN: `npm test` 109 pass; `npm run test:e2e` 2 pass — the unpacked extension loads in Chromium 161 (Playwright 1.66.1, headless, macOS arm64) with a running service worker, no page or console errors, `host_permissions` empty, and the panel opens the downloads page once and focuses it on the second request.
- Permissions requested at install: `storage`, `unlimitedStorage`, `scripting`, `activeTab`, `webRequest`. Optional: `downloads`, `notifications`, and site access per origin.
- Not covered: the real toolbar popup (the panel page is opened in a tab by the test); any Chrome version other than 161 — `minimum_chrome_version` 122 is taken from API documentation and is untested; visual design (task 1.4).

### 1.2 package check and build script — 2026-12-29

- Requirements / tests: SEC-01 (declared permissions cannot drift), third-party policy; design §3.5.
- Paths: `scripts/build-extension.mjs`, `scripts/lib/package-check.mjs`, `test/scripts/package-check.test.mjs`, `extension/store/permissions.md`, `package.json` scripts, `.github/workflows/ci.yml`, command sections of AGENTS.md, README and contributor docs.
- RED: 6/6 package-check tests failed against a stub that reported one problem and built an empty zip.
- GREEN: `npm test` 112 pass; `npm run check:ext` → PASS; `npm run build` writes a zip whose hash is stable across runs.
- What it enforces: exact permission lists; core purity; files referenced by the manifest, markup and relative imports exist; no remote resources, remote imports, `eval` or `new Function`; equal locale keys; vendored files match their recorded SHA-256 and carry a license; only expected file types ship.
- Not covered: the CI workflow file is changed but has not run yet on this branch (it triggers on pull requests and on main).

### 1.3 Playwright harness and mock site — 2026-12-29

- Purpose: the synthetic web site every browser test uses; no test contacts a real site.
- Paths: `test/helpers/{media-fixtures,mock-site}.mjs`, `test/helpers/mock-site.test.mjs`, `test/e2e/mock-site.e2e.mjs`, `test/e2e/helpers/extension.mjs`.
- Fixtures (generated with FFmpeg on first use into the OS temp directory, never committed): a 12 s H.264/AAC clip as a direct MP4; HLS as MPEG-TS with a two-variant master, as fMP4, as separate video and audio renditions, and as byte ranges of one file; DASH with number templates, a timeline, and single-file representations; a second video with the same layout and different content; encrypted, live, protected and multi-period manifests.
- Server behaviors: Range and If-Range, a no-Range mode, signatures in the path (after the mount or directly above the file) or the query with rotation, a session cookie requirement, a Referer requirement, one-shot faults (status, Retry-After, connection cut after N bytes), content swap, a second origin for frames, and a log of every request.
- Checks: `npm test` 120 pass (3 of them exercise the site and fixtures over HTTP); `npm run test:e2e` 3 pass in Chromium 161. Tests that need FFmpeg skip with a reason when it is missing.
- Observed: Chromium 161 plays HLS natively — a `<video>` with a playlist `<source>` requests the master, a variant and segments by itself and reports the playlist as `currentSrc`. Detection must therefore treat an http(s) `currentSrc` by content, not assume it is a file.
- Not covered: MediaSource players that fetch manifests from script (added with task 2.2's pages).

### 1.4 design tokens, components and static prototypes — 2026-12-29

- Requirements: priority 1 (design), UI-01..UI-04 groundwork, A11Y; design §4.
- Paths: `extension/app.css`, `extension/fonts/` (Geist, Geist Mono, OFL texts), `extension/src/core/format.mjs`, `extension/src/app/{strings,prefs}.mjs`, `extension/src/app/view/{dom,parts,downloads,panel}.mjs`, `extension/src/content/overlay.js`, `extension/{app,panel}.html`, `extension/src/app/{app,panel}-main.mjs`, `test/gallery/states.mjs`, `test/core/format.test.mjs`, `test/app/{strings,contrast,prefs}.test.mjs`, `test/e2e/{design,overlay}.e2e.mjs`, `docs/design/DESIGN.md`, `docs/design/screens/` (24 screenshots).
- RED: 8 unit tests failed against stubs (formatting 4, strings 2, contrast 2); prefs 3/3 failed; the three design browser tests failed against empty renderers; the persistence test failed before the pages were wired; the on-video test found no button against a stub.
- GREEN: `npm test` 132 pass; `npm run test:e2e` 8 pass (Chromium 161, macOS arm64); `npm run check:ext` PASS.
- What is real now: the downloads page and the panel render from view models, switch language (English, Traditional Chinese) and theme (system, dark, light) and remember both. With no engine yet they show their empty states; settings and Doctor controls are disabled until their tasks wire them.
- What the tests assert: every state × 2 themes × 2 languages (and 480 px for the page) has no horizontal overflow and no unnamed control; each queue state shows a glyph and a word; the rail has 48 cells that map which parts exist, keeps a gap visible and is labelled; hostile titles stay text; bundled fonts load; keyboard focus is visible; text contrast ≥ 4.5 and graphics ≥ 3 in both themes, computed from the stylesheet; the on-video button sits top right of a video, ignores hostile page styles, cannot be reached by page scripts, works by pointer and keyboard, follows scrolling and removes cleanly.
- Deviation: the design notes live in `docs/design/DESIGN.md` rather than inside `extension/`, so they are not shipped to users.
- Not covered: a person using a screen reader; Windows high-contrast; the panel inside the real toolbar popup (opened as a tab here); the on-video button injected by a real content script (task 2.3; here it is added with a script tag).

### 2.1 content script detection — 2026-12-29

- Requirements / tests: VID-01, VID-02, VID-03, VID-04 (element side), IDENTITY-01; E01, E02, E04 (classification), E05 (staleness). G-detect is measured for the element side only; the network side is task 2.2.
- Paths: `extension/src/content/detect.js` (sensor, classic script), `extension/src/core/candidates.mjs` (bounding, classification, ordering, staleness), `extension/src/app/scan.mjs`, `test/core/candidates.test.mjs`, `test/app/scan.test.mjs`, `test/e2e/detect.e2e.mjs`, `test/e2e/helpers/extension.mjs` (`hosts` option).
- RED: candidates 5/5 and scan 2/2 failed against stubs; the two detection browser tests failed against a sensor that reported nothing.
- GREEN: `npm test` 139 pass; `npm run test:e2e` 11 pass (Chromium 161.0.8219.4, macOS arm64, Playwright 1.66.1); `npm run check:ext` PASS.
- Measured in the browser: one scan of a page finds a video present at load, one inserted later, one declared only by `<source>`, one in an open shadow root, one in a closed shadow root (through `chrome.dom.openOrClosedShadowRoot`), one in a cross-origin frame (bound to its frame id and URL, named after the top page), a hidden one (flagged not visible), a MediaSource player (Blob URL: needs the network side), a camera-style stream (unsupported) and an empty element (needs playback). A page script that plants its own `__gdl` object cannot add candidates. Changing `src`, calling `load()` on the same address, replacing the element during in-page navigation and reloading each make the earlier candidate stale. Without site access the scan reports `no-access` and injects nothing.
- Permissions in the test: a copy of the extension with `host_permissions` for the mock site's two origins, because Chrome's permission prompt cannot be pressed by automation. The shipped manifest is unchanged (no host access at install).
- Not covered: the real permission prompt and `activeTab` after a toolbar click (task 2.4 and the owner's manual checklist); fullscreen and picture-in-picture; frames the extension is not allowed to read inside an allowed page; `about:blank` and `srcdoc` frames.

### 2.2 network observation and candidate matching — 2026-12-29

- Requirements / tests: VID-03, VID-04, VID-06, IDENTITY-01; E04, E05, E20; gate G-detect (record in capability-evidence).
- Paths: `extension/src/core/observed.mjs` (what to remember, what a playlist is, which sources a video has), `extension/src/app/observer.mjs` (service worker side, session storage), `extension/src/app/resolve.mjs` (bounded content checks), `extension/sw.js`, additions to `core/candidates.mjs` and `content/detect.js` (browser document id, declared sources, load start times), `test/core/observed.test.mjs`, `test/app/observer.test.mjs`, `test/e2e/observe.e2e.mjs`, `stopWorker` in the e2e helper.
- RED: observed 9/9 against stubs, then 2 added rules failed before their change, one more after a browser finding; observer and resolver 4/4 against stubs; one candidates test before the new fields. `resolveAll` first failed on a missing export (not a behavioural RED), so its test was re-run against a build with the rule disabled and failed as expected.
- GREEN: `npm test` 157 pass; `npm run test:e2e` 15 pass (Chromium 161, macOS arm64); `npm run check:ext` PASS.
- Found by the browser tests, not predicted: the fixture pre-roll and programme have the same length, which exposed that the "same length" tie-break must not apply when the element is playing a file. Playwright does not report a stopped extension worker; closing its DevTools target does stop it, and a later response restarts it.
- Decisions: several playlists with nothing to tell them apart resolve to `ambiguous` (a chooser) rather than a guess, which is the fallback G-detect names. Content checks are capped at 12 addresses per look, 64 KB each unless the head is a playlist, 4 MB for a whole playlist, 8 s each.
- Not covered: the chooser's interface (task 2.3); pages whose player runs in a worker; sites that sign each playlist request for one use (the content check is a second request).

### 2.3 page list, badge, on-video button — 2026-12-29

- Requirements / tests: VID-01, VID-02, NAME-01, NAME-02 (suggestion and collision between listed videos), INFO-01, INFO-02, SEC-01; E03, E07, E21.
- Paths: `extension/src/core/panel-model.mjs` (what the panel shows for each video: state, facts, choices, size, name, room), `extension/src/app/describe.mjs` (facts and size of one source), `extension/src/app/read.mjs` (bounded reads, moved out of `resolve.mjs`), `extension/src/core/request-policy.mjs` (who may be asked, and with what), `extension/src/app/panel-main.mjs` and `view/panel.mjs` (live list, source choice, quality choice), `extension/src/app/badge.mjs`, `open-panel.mjs`, `site-scripts.mjs`, `extension/src/content/page.js`, `extension/sw.js`, `dashVariants` in `core/dash.mjs`; tests `test/core/panel-model.test.mjs`, `test/core/request-policy.test.mjs`, `test/app/describe.test.mjs`, `test/app/page-wiring.test.mjs`, `test/e2e/panel.e2e.mjs`.
- RED: describe 5/5, panel model 6/6, badge/opener/registration 6/6 and request policy 5/6 then 6/7 failed against stubs on their assertions; the four browser tests failed first for want of the interface (and once on a syntax error, which is not a behavioural RED: they were re-run and failed on assertions before passing).
- GREEN: `npm test` 186 pass; `npm run test:e2e` 19 pass, three runs in a row (Chromium 161, macOS arm64); `npm run check:ext` PASS (57 files); `python3 scripts/check_repository.py` PASS.
- Measured in the browser: a master playlist's size came from three one-byte range requests spread over the video and the true total fell inside the stated range, for both qualities; a file's size came from one such request (plus the 64 KB look that tells a file from a playlist); no segment was downloaded. A hostile title reached the list as text and the file name without path or markup characters. Top frame and inner frame were both counted on the badge; a video added later raised it and appeared in an open panel; navigation cleared it.
- Decisions: size is stated only from the playlist, the server, or measurement, otherwise "unknown". Before the user asks for anything, the session goes only to the origin of the frame holding the video, other origins are read only if the browser was seen loading that exact address, and no such read follows a redirect (two review rounds; limits recorded under G-detect). Page scripts are registered for exactly the origins the extension has been granted; task 2.4 adds the asking and revoking.
- Not proved, listed for the owner's manual check: the toolbar panel opening from the on-video button. `chrome.action.openPopup()` reports success under automation but no panel can be observed there; the test proves the click reaches the worker, the right video is recorded, and the same page opened with that key marks and focuses it. The fallback window is covered with a fake only. Reading the active tab through `activeTab` after a real toolbar click is likewise unproved; opened as a tab without site access, Chrome withholds the address and the panel shows the off-limits state.
- Not built yet: the Download button is shown but disabled until a download can be carried through to a saved file (3.5). The low-space remark is covered by the model test and the gallery, not against a real full disk.
- Test honesty fixes made on the way: several browser tests drew over a page before its own script had finished, or accepted a plausible intermediate state; `open()` now waits for the page's first draw and the observation test waits for the final picture. One unit test of the old reference experiment (`a broken file transfer resumes…`) failed once under heavy machine load and passed on every re-run; it was not changed.
- Ledger repair: the evidence blocks for 1.2, 1.3, 1.4, 2.1 and 2.2 were written at the time but never landed in this file, because the helper that inserts them looked for a heading that task 1.2 renamed. They are restored here in task order from the files written then, unchanged.

### 2.4 per-site permission flow — 2026-12-29

- Requirements / tests: SEC-01, VID-01 (permitted frames only), VID-03 (finding the playlist under per-site access); E02, the sender part of E19.
- Paths: `extension/src/core/site-access.mjs` (patterns, summary), `extension/src/app/site-access.mjs` (ask, list, give up, what follows a grant or removal, which page-script messages are heard), `extension/sw.js`, `extension/src/app/site-scripts.mjs` (`matchOriginAsFallback`), `extension/src/content/page.js` (stand down), `extension/src/content/detect.js` and `core/candidates.mjs`/`core/observed.mjs` (addresses a page loaded, from its resource timing list), `app/scan.mjs`, `app/resolve.mjs`, settings and panel wiring; tests `test/app/site-access.test.mjs`, additions to `test/core/candidates.test.mjs`, `test/core/observed.test.mjs`, `test/app/observer.test.mjs`, `test/e2e/site-access.e2e.mjs`.
- RED: site access 7/7 against stubs; resources and merging 3/3 against stubs; the resolver test before the merge. In the browser: the per-site test failed with the merge switched off and the self-written-frames test failed without `matchOriginAsFallback` (both re-run to see it); the settings test failed until the page was wired.
- GREEN: `npm test` 197 pass; `npm run test:e2e` 22 pass, twice in a row (Chromium 161, macOS arm64); `npm run check:ext` PASS (59 files); `python3 scripts/check_repository.py` PASS.
- Measured, and it changed the design: with access to one site, `webRequest` reports nothing for a playlist that site loads from another origin. The page's resource timing list does. Details under G-detect in the capability evidence.
- Proved in the browser: per-site access finds, describes and sizes a playlist on another origin, read without cookies; videos in `srcdoc`, `about:blank` and `blob:` frames are counted and listed; the settings page lists the watched sites from Chrome's own record; a removal Chrome refuses is said on the page and the list stays true; a page told to stand down removes its buttons and reports nothing further.
- Proved with fakes only, listed for the owner's manual check: Chrome's permission prompt (asking for a site, asking for all sites), a real removal and the worker's reaction to it (forgetting that site's tabs, telling their scripts to stop, dropping the registration), and page scripts starting on already-open tabs after a grant. Automation cannot press Chrome's prompt, and the test browser's hosts are install-time access that Chrome will not remove; a binary search for a test switch found none.
- Limits: under per-site access a playlist on an origin that allows only the site itself to read it is listed as unreadable (the page-side request path is task 3.2). A request made by a worker is in neither witness. One site cannot be dropped while "all sites" is on; the panel sends the user to settings for that.
- Test honesty: `waitForFunction` with an async predicate returned at once in one test, so a wait that looked like a check was not one; such waits now poll from the test's side (`eventually`) and are followed by an assertion on the value.

### 3.1 stage store and job store — 2026-12-29

- Requirements / tests: RESUME-01, QUEUE-01/02 (durable records); E12, the durable-record part of E10; gate G-stage (record in capability-evidence).
- Paths: `extension/src/app/stage-store.mjs` (parts in the private file system, checkpoint, reconcile, epoch fence), `extension/src/app/job-store.mjs` (one storage key per job, checked on load, change notices across pages, recovery of cut-off jobs), `extension/src/core/job.mjs` (`interrupted` event, `isJobRecord`); tests `test/app/stage-store.test.mjs`, `test/app/job-store.test.mjs`, `test/core/job.test.mjs`, `test/e2e/stage.e2e.mjs`; helpers `test/helpers/fake-opfs.mjs`, `without` option in `test/e2e/helpers/extension.mjs`.
- RED: stage store 8/8 and job store 6/6 failing against stubs; the `interrupted` transition failing as an unknown event. In the browser, the first quota test failed for a real reason (the override is not applied with `unlimitedStorage`), which became its own measured test; the close-and-reopen test was re-run with size checking switched off and failed on the cut part.
- GREEN: `npm test` 216 pass; `npm run test:e2e` 27 pass, twice in a row (Chromium 161, macOS arm64); `npm run check:ext` PASS (61 files); `python3 scripts/check_repository.py` PASS. One stage test (a checkpoint that cannot be written) was added after the code and passed at once: it documents behaviour, it did not drive it.
- Proved in the browser: parts and checkpoint survive closing the page and restarting the browser; unfinished, uncheckpointed, cut and missing parts are found and removed; kept parts read back byte for byte; a stale writer is refused; a job stored as running returns to the queue; running out of room is reported as `quota` without losing earlier parts (on a copy without `unlimitedStorage`); one page at a time holds the engine lock.
- Limits: no per-part hash; a full disk under `unlimitedStorage` not staged; nothing here downloads yet — the engine that uses these stores is 3.2–3.3, and the Download button stays disabled.
- Next ready: 3.2 transport (G-transport), including the page-context read for addresses only the page vouches for.

### 3.2 transport — 2026-12-29

- Requirements / tests: RESUME-01 (valid continuation only), SEC-01; E11 at the level of one request, the relay part of E19; gate G-transport (record in capability-evidence).
- Paths: `extension/src/core/transfer.mjs` (range planning, validators, what a partial answer must look like), `extension/src/app/transport.mjs` (open one unit, typed failures, idle timeout, the ladder of contexts), `extension/src/app/page-fetch.mjs` and `extension/src/content/relay.js` (a fetch made through the source page, with flow control), `extension/src/app/read.mjs`, `resolve.mjs`, `panel-main.mjs` (addresses only the page vouches for are read through the page); mock site options `allowOrigin`, `requireOrigin`, `expose`; tests `test/core/transfer.test.mjs`, `test/app/transport.test.mjs`, `test/app/page-fetch.test.mjs`, `test/app/read.test.mjs`, `test/e2e/transport.e2e.mjs`, additions to `test/e2e/site-access.e2e.mjs` and `test/app/observer.test.mjs`.
- RED: transfer 4/4, transport 6/6 and relay 6/6 failing against stubs; then the hidden-header cases (3) and page-context reads (2) failing against the first implementation. The mock-site option first failed on a missing import (not counted), then on the assertion. In the browser, the strict-network test fails (`needs-playback`) with page routing switched off.
- GREEN: `npm test` 238 pass; `npm run test:e2e` 33 pass, twice in a row (Chromium 161, macOS arm64); `npm run check:ext` PASS (65 files); `python3 scripts/check_repository.py` PASS. One read test (long playlist with a hidden range header) passed at once: the existing code already handled it.
- Measured, and it changed the design: a page sees neither `Content-Range` nor `ETag` of another origin, and `If-Range` there needs a preflight most servers refuse. The transport therefore accepts "206 with exactly the asked length" in that one situation and gets the file size from a second request.
- Review follow-up closed: addresses only the page vouches for are now read through the page's context (resolver and describe step), not by the extension.
- Limits: redirects are never followed; no third-origin session; page context without site access needs a real toolbar click (manual list); `connect-src` policies not measured; nothing here retries or resumes — that is the engine (3.3), which is also where E11's "only a valid continuation appends" is proved end to end.
- Next ready: 3.3 multi-job engine.

### 3.3 multi-job engine — 2026-12-29

- Requirements / tests: QUEUE-01/02, RESUME-01/02, SEC-01; E09 (limits, fairness, bounded memory), E10 (pause, cancel, continue after the page or the browser closes), E11 end to end (only a proven continuation appends).
- Paths: `extension/src/app/engine.mjs` (the one writer of job records after creation: admit, allot, resolve, prove identity, fetch, retry by failure class, hand over to assembly and delivery), additions to `extension/src/core/request-policy.mjs` (`intent: 'download'`: parts named by an allowed playlist may sit on another origin, without the session, never on the local network from the web), `extension/src/app/stage-store.mjs` (`reset`, notes), `extension/src/app/transport.mjs` (`readText`, `maxBytes`); tests `test/app/engine.test.mjs`, `test/e2e/engine.e2e.mjs`, helper `test/helpers/fake-net.mjs`.
- RED: the policy, stage and transport additions each failed on their assertion first; engine 17/17 failing against a stub that does nothing; `resupply` failing with `Missing expected rejection` against a stub. Mutations of the finished engine (identity probe skipped, request grants ignored, permission check removed, checkpoint on stop removed) were each caught; removing the layout-key comparison alone was not, because the probe and the stage's own key check also refuse it.
- GREEN: `npm test` 261 pass; `npm run test:e2e` 38 pass, twice in a row (Chromium 161, macOS arm64, host access to the mock site's two origins); `npm run check:ext` PASS (66 files); `python3 scripts/check_repository.py` PASS.
- Measured in Chromium against the mock site, by the server's own request log: three downloads of 24 parts — two run, one waits, never more than six requests open at once nor three per download, 72 requests for 72 parts; pause leaves no request open and none is made while paused; a part cut mid-body and a 503 are fetched again; closing the downloads page and then the whole browser mid-download ends in the same bytes (SHA-256 of all staged parts in order) with at most 19 parts repeated per interruption (16-part checkpoint interval, three in flight, one identity check); a CDN that admits only the page is fetched through the page after one refused direct request, the job waits with `source-gone` when that page closes and finishes after being pointed at the reopened page; a file is fetched in ranges under `If-Range`, and without range support in one piece that starts over after a break.
- Behaviour fixed here: a restarted job resolves its source afresh and reuses finished parts only when the layout is the same and a freshly fetched part equals the staged one; otherwise it waits (`content-changed`, `layout-changed`) with the work kept, and only an explicit restart clears it. 403 is `access-denied` and is asked once; 404 waits as `not-found`; 429/5xx and network failures back off (500 ms doubling, five waits, `Retry-After` respected); a request the extension has no access to read becomes `waiting: permission` naming the origin; quota waits as `quota`.
- Limits: assembly and delivery are stand-ins in these tests (they digest the staged bytes); the real ones are 3.4 and 3.5, and until then the Download button stays disabled and the engine is not wired into `app.html`. The engine runs only while a downloads page is open. No per-part hash from the server exists, so identity rests on layout, validators and one probe part. A whole-file source without ranges is not probed again on resume. Limits 2/6/3 are starting policy, not tuned. The restart here is Playwright closing and relaunching Chromium on the same profile; a real user restart is on the manual list.
- Review follow-up closed (same day): a host name that resolves to the local network passed the literal-address check. Requests made on the word of the public web are now pinned to public addresses by the browser (`targetAddressSpace`), a secure playlist cannot name plain-http parts elsewhere, and a browser that cannot enforce the pin makes no pinned request from the extension's context. RED: policy 3, transport 1, pin 2 failing first; the Chromium test downloads from the loopback server under a `*.test` name when the pin is removed. GREEN: `npm test` 267, `npm run test:e2e` 39 twice. Measurement in capability-evidence (G-transport addendum).
- Next ready: 3.4 assembly and container conversion.

### 3.4 assembly and container conversion — 2026-12-29

- Requirements / tests: ASM-01, the conversion priority of the design (§0.1); E24; gate G-mux in the product path (addendum in capability-evidence).
- Paths: `extension/src/core/assembly.mjs` (recipe: join or rewrap, the timeline rule, the summary), `extension/src/app/remux.mjs` (packet copy into MP4/M4A with the library passed in), `extension/src/app/parts-reader.mjs` (many staged parts read as one file, at most six open), `extension/src/app/assemble.mjs` and `assemble-worker.mjs` (page side and worker), additions to `stage-store.mjs` (`sizes`, `path`, `file`) and `engine.mjs` (assembly failures, audio-only naming); tests `test/core/assembly.test.mjs`, `test/app/{remux,parts-reader,assemble}.test.mjs`, `test/e2e/assemble.e2e.mjs`; fixtures `hls-long` and `other/old.m3u8` in `test/helpers/media-fixtures.mjs`.
- RED: assembly 6/6, parts reader 3/3, remux 7/7, assembler 5/5, stage 1 and engine 2 failing against stubs or the earlier code. Two faults were found by the tests after the first implementation: a seventh part was open for a moment while the oldest was being closed (the unit test was tightened to fail on it, then fixed), and a stream whose picture the library cannot read came out as a sound-only file (now refused when a picture was promised). Mutations: the promised-picture check and the timeline rule are each caught; read-ahead is a speed property and is not.
- GREEN: `npm test` 292 pass (FFmpeg present, none skipped); `npm run test:e2e` 42 pass, twice in a row (Chromium 161, macOS arm64); `npm run check:ext` PASS (72 files); `python3 scripts/check_repository.py` PASS.
- Measured in Chromium, the saved file checked with ffprobe and a full FFmpeg decode: HLS with transport-stream parts, HLS with fragmented-MP4 parts, HLS with separate picture and sound, DASH with numbered parts and DASH with single files each become an MP4 with 360 video frames, the sound packets the manifest addresses, the index before the media and no fragments; a plain file fetched in five ranges arrives with the same SHA-256; sound only becomes M4A; a stream in MPEG-2 fails as `assembly: unsupported-codec`, saves nothing and keeps its parts. E24: 324 parts (25.6 MB, 10 min 49 s) with eight 30 ms overlaps convert with 19,440 frames, the dropped sound packets counted and the largest step back reported as about 30 ms, lengths agreeing with the playlist; a worker stopped midway leaves nothing locked and the next conversion succeeds.
- Decided on measurement: packets are copied by our own loop rather than the library's conversion call — the same speed in Node on a 40-minute input (about 1.1 s against 1.3 s) and it lets the corrections be counted. Out-of-order packets are left out, not shifted, so picture and sound cannot drift; the library's own choice for a picture that steps back (keeping it as dependent frames) is not followed — the group is left out and counted.
- Limits: the 2 GB+ measurement of G-mux was made with the gate's own worker; this product path is measured at 25 MB here and is due at 2 GB+ in 6.1. Peak memory of the product worker is not measured yet. Saving is a page download in these tests; destinations and receipts are 3.5. The room kept for the index still over-estimates (about 2 % of the file). Codecs other than H.264 and AAC are not exercised beyond the refusal case. A picture that steps back by more than a frame loses that group of frames: counted, not repaired. Discontinuous sources are still refused before download.
- Next ready: 3.5 destinations and receipts.

### 3.5 destinations and receipts — 2026-12-29

- Requirements / tests: DEST-01, DEST-02, SAVE-01; E16, E17 and the destination parts of E08; gate G-dir (recorded as needs-user-interaction, see capability-evidence); ADR 0002.
- Paths: `extension/src/core/destination.mjs` (the two kinds of destination, the subfolder rule, what counts as a receipt, why Chrome stopped a save, the label shown), `extension/src/app/destinations.mjs` (Downloads backend, chosen-folder backend, the router that refuses a receipt that proves nothing), `handle-store.mjs` (folder handles in IndexedDB), `destination-prefs.mjs`, `enqueue.mjs` (panel to engine), `engine-host.mjs` (the real parts put together under the Web Lock), changes to `engine.mjs` (save failures by kind, the stage handed to the save, destinations checked at enqueue), `core/job.mjs` (the chosen folder is part of a download's identity), `app-main.mjs`, `panel-main.mjs`, `view/downloads.mjs`, `strings.mjs`; tests `test/core/destination.test.mjs`, `test/app/{destinations,destination-prefs,enqueue}.test.mjs`, additions to `test/app/engine.test.mjs` and `test/core/job.test.mjs`, `test/e2e/{destinations,download}.e2e.mjs`; helper options `add`, `saveTo` and the `BENCH` page.
- RED: destination model 5/5 then 1, backends 10/10 then 2, engine 2, job identity 1, preference 1, request and delivery 3, all failing against stubs or the earlier code; in the browser, the chosen-folder test against the stub store and the three whole-flow tests against the disabled button and settings. GREEN: `npm test` 318 pass (FFmpeg present, none skipped); `npm run test:e2e` 50 pass, twice in a row (Chromium 161, macOS arm64); `npm run check:ext` PASS; `python3 scripts/check_repository.py` PASS.
- What is real now, measured in Chromium with the files read back from disk: the Download button in the panel queues the video as shown (source, quality, typed name), opens the downloads page in the background if none is open, and the engine there downloads, converts and saves through `chrome.downloads`. A stream became a playable MP4 under the typed name (frame count and full decode checked), a plain file arrived with the same size and, at engine level, the same SHA-256; a subfolder of Downloads set in settings is used; a file already there is not overwritten (Chrome picks the next name and the receipt carries it); sound only is saved as `.m4a`. The job completes only on Chrome's own completed record with the size that was handed over; the receipt holds the download id, the name Chrome used, the subfolder and the byte count, never a path.
- Failure paths measured in Chromium: a file standing where the subfolder should be makes the job wait for the destination with its six parts kept, and after the obstacle is gone a retry saves without one more request to the server; without the `downloads` permission nothing is saved and the job waits for that permission by name. With fakes: disk full, a save cancelled or interrupted, a short file (removed, not counted), stopping mid-save (the download is cancelled), and a save that finished just before the page died (recognised on the next start by its id and size instead of being saved twice).
- Found by measurement: Chrome renames a download by the blob's type — `audio/mp4` turned `.m4a` into `.mp4`, an untyped blob became `.txt` — so the finished file is handed over as `application/octet-stream`, which kept every name in a fourteen-case probe. Playwright makes the browser save downloads under random names; the tests hand naming back to Chrome with the profile's download folder pointed at a temporary one.
- Chosen folder (G-dir): the backend writes in 4 MiB pieces, never overwrites, checks the size after closing, removes its own partial file on any failure, and on a retry leaves alone anything under its reserved name that it did not write. In Chromium a real folder of this machine handed to the settings page becomes the destination by name with no path stored, is remembered across a browser restart, and — because automation cannot press the browser's permission question — the job then waits `permission: folder` with nothing written there and nothing saved to Downloads instead. The same writing code was run in Chromium against the browser's private file system (9 MiB, same SHA-256, next free name, stop leaves nothing). A successful save into a real chosen folder has not been observed and is on the owner's manual list.
- Limits: the permission questions (`downloads`, a site, a folder) and the folder picker itself were not exercised — the extension was loaded with `downloads` already granted; granting from the panel or a waiting row, and the automatic retry when a permission arrives, are code read, not test. Progress numbers on the downloads page are not wired yet (4.2); the page redraws on every job change. One engine runs per browser profile, on the downloads page; closing that page stops downloads until it is opened again. Two saves racing for one name in a chosen folder within the same instant are not guarded beyond the listing. 2 GB+ through these backends is 6.1. Screenshots of settings and history were regenerated.
- Owner's manual list, added by this task (all 待站長確認): Chrome's question for the `downloads` permission, asked from the panel and from a waiting row, and the download continuing after "Allow"; the folder picker opening from settings; granting write access to a chosen folder and a file actually arriving in it; the same after a browser restart ("Allow access" again); a folder that was renamed or unplugged; "Show file" opening the system file manager.
- Follow-up the same day (own review of the tests): several waits in `download.e2e.mjs` did not assert what they waited for, and one expected a button label that does not exist; with the asserts in place the whole-flow test failed about one run in eight. Cause, reproduced deterministically in `observe.e2e.mjs` (RED: `needs-playback` where `ready` was expected): when the page script first met a video whose source was already set but whose load had not been announced yet, it recorded "an earlier load of unknown age", and a playlist fetched a few milliseconds before the announcement was then refused as belonging to that earlier load. `content/detect.js` now remembers the source the element was met with and does not assume an earlier load when the first announcement is for that same source. GREEN: 16 of 16 runs of the racing arrangement recognised the stream (1 of 8 failed before); `npm run test:e2e` 51 pass. An overloaded machine (load average above 40) makes browser launches time out; that is the test bench, not the extension.
- Second follow-up, found while writing the 4.1 tests: a transport stream whose picture is in a codec the converter cannot read (MPEG-2) was saved as a sound-only MP4 whenever nothing had said in advance that a picture was expected — a quiet loss. `core/ts-probe.mjs` now reads the stream's own table of what it carries, and `remux.mjs` refuses with `unsupported-codec` when that table lists a picture and none could be read; a stream that really is sound only is still converted. RED: the earlier test asserted the sound-only result on purpose and was changed to expect the refusal (it then failed); table reading 2/2 failing against a stub. GREEN: `npm test` 324 pass; the MPEG-2 fixture and FFmpeg-made H.264 segments are read correctly from real files. Limit: only the first 2 MiB are examined and a program table longer than one packet is not followed (then nothing is claimed and the earlier behaviour applies).
- Next ready: 4.1 downloads page tables.

### 4.1 downloads page: queue and history — 2026-12-29

- Requirements / tests: QUEUE-03; E22.
- Paths: `extension/src/app/receipt-check.mjs` (is a finished file still where it was saved), `engine.mjs` (`move-up`, `move-down`), `app-main.mjs` (what the list adds to a stored job, clearing history, the repeated file check), `view/downloads.mjs` (source and destination on each unfinished row, the line of queued jobs, the moved-file state, failure wording by cause), `strings.mjs`, `app.css`; tests `test/app/receipt-check.test.mjs`, an addition to `test/app/engine.test.mjs`, `test/e2e/downloads-page.e2e.mjs`, `test/e2e/design.e2e.mjs` and the gallery states.
- RED: file state 2/2 against a stub; reordering 1 (unknown command); the three browser tests against the earlier page (no move buttons, no file state, a failed row that only said "Failed"). GREEN: `npm test` 324 pass (FFmpeg present, none skipped); `npm run test:e2e` 54 pass, twice in a row (Chromium 161, macOS arm64); `npm run check:ext` PASS; `python3 scripts/check_repository.py` PASS.
- Measured in Chromium through the real page and its engine (E22): seven downloads brought to seven different states — saved, waiting for the source after a 403, failed in conversion, two running, one queued, one paused — are listed with their typed state and reason; after closing the whole browser and starting it again the stored entries are the same, in the same order and under the same file names; the four that were at rest are unchanged, the three on their way are back in line and finish (five files on disk). Each unfinished row names the site it came from (a button that opens the page again) and where it will be saved.
- The queue: a queued job can be moved up or down; the buttons at the ends are disabled and a running job has none; the order is the engine's and is the same after a reload; the job moved ahead finished before the one it passed.
- History: removing one entry, then all, leaves every saved file on disk (three files counted before and after). A file renamed outside the browser is shown as "Saved, file since moved" with an explanation and without "Show file"; the stored job stays `completed`.
- Found by measurement: Chrome looks whether a saved file still exists only when asked through `downloads.search`, and at most about once in ten seconds; a search inside that window returns the old answer. The page therefore asks again every 11 seconds while it is in view, and the moved file was recognised within 45 seconds in the test.
- Limits: for a chosen folder the check needs read access that the browser withdraws on restart, so after a restart nothing is claimed about those files; a download erased from Chrome's own list is likewise "not known". Progress numbers and the rail are still not fed by the engine (4.2). Reordering trades places with a neighbour; there is no drag. The page redraws on every job change. Screenshots of the queue and history were regenerated.
- Next ready: 4.2 progress, details, controls.

### 4.2 progress, details, estimates, controls — 2026-12-29

- Requirements / tests: QUEUE-03, INFO-02 (during the transfer), RESUME-01 as shown to the user; the during-transfer half of E21. The before-enqueue half of E21 (fields with their source, the estimate range containing the true size, the probe budget) was measured in 2.3.
- Paths: `extension/src/core/progress.mjs` (speed over the last seconds, what a row shows, the estimate kept with a job), `engine.mjs` (the report now names the parts on disk in one row across tracks, how many were kept from an earlier run, the phase and the conversion fraction), `assemble.mjs` (conversion progress per call), `stage-store.mjs` `stagedProgress` (what a job at rest has on disk, read without opening it for writing), `enqueue.mjs` (the panel's estimate goes with the request), `app-main.mjs` (measuring once a second, redrawing only the moving pieces), `view/downloads.mjs`, `strings.mjs`; tests `test/core/progress.test.mjs`, additions to the engine, stage-store and enqueue tests, `test/e2e/progress.e2e.mjs`, `test/e2e/design.e2e.mjs`.
- RED: meter and row 3/3 and estimate 1/1 against stubs; engine report 2 (no part list, no phase); staged progress 1; estimate kept with the job 1, with the request 1; the two browser tests against the unwired page (no part count; no bytes against a size); the queued row's estimate in the design test. The assertion on the conversion percentage was written after its drawing code and passed at once; it was then shown to fail with that code removed, and the code restored. GREEN: `npm test` 332 pass (FFmpeg present, none skipped); `npm run test:e2e` 56 pass, twice in a row (Chromium 161, macOS arm64); `npm run check:ext` PASS (81 files); `python3 scripts/check_repository.py` PASS.
- Measured in Chromium through the real page and engine, against a 324-part stream served with a delay: the row counted parts against the playlist's total, showed bytes so far with the estimate made beforehand as a labelled range, and after a second of evidence a speed and a time left; the rail filled with the parts. The pause button kept the focus while the numbers beside it changed (the row is patched, not rebuilt). Pausing stopped all requests and removed the speed at once; the row then showed what was on disk, and showed the same after the page was loaded again. Resuming said how many parts were kept, fetched no more than the missing parts plus one, and the saved file had the playlist's whole length (649.1 s), picture and sound, and decoded without error. A file served in ranges showed bytes against its size. Cancelling a running download removed its row and its staged parts.
- Found by measurement: the count a row showed at the moment of pausing could be a few parts lower than what was on disk, because parts being written when the pause arrived still landed. The row now keeps its last numbers, without a speed, until the run has really stopped, and then reads the disk.
- Decisions: no speed before one second of evidence and none after eight seconds without bytes; no time left while stalled; time left comes from bytes when the size is known and from parts otherwise; a total the bytes have passed is dropped rather than shown above 100 %; the estimate made beforehand is shown only as "about", and not at all once the bytes exceed its upper end.
- Limits: in a second downloads tab (one that does not hold the engine) rows show what is on disk at each change of state, not live numbers. A single file fetched in ranges counts its ranges as parts. Conversion progress was measured through the engine with a stand-in and drawn from a fixed state; the fixtures convert too fast to observe it in the browser. Low free space before start is still covered by the model test and gallery only. Screenshots of the queue were regenerated.
- Next ready: 4.3 i18n, theme, accessibility.

### 4.3 locales, themes, accessibility — 2026-12-29

- Requirements / tests: the design priority of the extension design (AA contrast, keyboard operation, a reduced-motion alternative); the string and contrast checks of §7; part of release gate R8.
- Paths: `extension/src/core/announce.mjs` (which changes of state are said aloud), `view/dom.mjs` `keepFocus` (the keyboard's place across a redraw), `view/downloads.mjs` `announceText`, `app-main.mjs`, `app.html` (a polite live region), `app.css` (wrapping down to 320 px, `.sr-only`), `strings.mjs` (words that agree with a count); tests `test/core/announce.test.mjs`, an addition to `test/app/strings.test.mjs`, `test/e2e/a11y.e2e.mjs`; `docs/design/DESIGN.md`; screenshots.
- RED: announcements 2/2 against a stub; counts 1 ("1 parts kept from before"); in the browser, focus after pausing from the keyboard was on the page body, no live region existed, and the queue scrolled sideways by 46 px at 320 px wide (history by 90 px). Two expectations of the tests themselves were wrong and were corrected, not the product: a group of radio buttons is one Tab stop by design, and a download added after the page opened is rightly announced. The rendered-contrast check passed on first run; it was then shown to report text in its background's colour and light text over a lightening layer, so that a pass means something. GREEN: `npm test` 335 pass; `npm run test:e2e` 59 pass, twice in a row (Chromium 161, macOS arm64); `npm run check:ext` PASS (82 files); `python3 scripts/check_repository.py` PASS.
- Measured in Chromium: every piece of text in 22 state-and-theme combinations of the downloads page and the panel meets AA against what is behind it, computed through each translucent layer and every colour stop of a gradient beneath; Tab reaches every control of the queue, history, settings, Doctor and the panel once, in reading order, each with a ring of at least 2 px and inside the view; no state scrolls sideways at 320 CSS px in either language; with reduced motion asked for nothing animates and no transition has a duration; under the forced-colours media query a full rail cell is filled and outlined and an empty one only outlined. On the real page, pausing with Enter left the focus on Continue in the same row, continuing with Space kept it in the row, cancelling moved it to the list's region, and the live region said "Long lecture: Queued", "…: Paused", "…: Canceled".
- Decisions: only a download being added, stopping, running again after a stop, finishing or being cancelled is announced; steps in between are not. Words typed into a field and not yet taken up survive a redraw unless the redraw brings a value of its own. The on-video button keeps one dark appearance in both themes, since it sits on video, and takes its language when the page loads.
- Screenshots: every state of the downloads page and the panel now exists in all four combinations of theme and language (51 files), as R8 asks; the on-video button has its two states in one appearance.
- Limits, on the owner's manual list: a screen reader pass by a person; real Windows high contrast (the emulation applies the media query but does not repaint with system colours); contrast is arithmetic on resolved colours, not a reading of pixels, and does not cover text over the page's video behind the on-video button; the panel was walked as a tab, not inside the toolbar popup.
- Next ready: 4.4 Doctor.

### 4.4 Doctor — 2026-12-29

- Requirements / tests: §7 task 4.4 ("every item has a passing and a failing test").
- Paths: `extension/src/app/doctor.mjs` (seven checks, one run at a time, removing leftovers, what the browser states about itself), `doctor-sample.mjs` (a 6,956-byte synthetic transport stream made by this project with FFmpeg from its test pattern and a sine tone; the command is in the file), `app-main.mjs`, `view/downloads.mjs`, `strings.mjs` (31 sentences in each language), `app.css`; tests `test/app/doctor.test.mjs`, `test/e2e/doctor.e2e.mjs`; gallery states and screenshots.
- RED: the nine tests of the checks failed against a stub (most on reading a result that was not there rather than on a compared value, since the stub returned no checks; the first on its compared list); browser facts 1; the two browser tests against the page without a Doctor. The test that the built-in sample converts passed at once: it checks a data file against the existing converter and is not a behavioural RED. GREEN: `npm test` 346 pass (FFmpeg present, none skipped); `npm run test:e2e` 61 pass, twice in a row (Chromium 161, macOS arm64); `npm run check:ext` PASS (84 files); `python3 scripts/check_repository.py` PASS.
- The checks, each with a passing and a failing case in the unit tests: temporary storage (written, read back, removed; full; refused), free space (enough; under 2 GB; under 100 MB; not stated), save location (Downloads with and without leave to save; a chosen folder that is writable, must be allowed again, or is forgotten), conversion self-test (ok; a refusal; a result without the picture; a crash; nothing left staged in each case), sites (some; all; none; allowed but with no page script registered), what is on disk (nothing; parts of unfinished downloads; parts of no download), browser (new enough; too old; lacking something; version not stated). A check that throws is a failed check and the rest still run.
- Measured in Chromium on the real page: nothing runs until asked; on a fresh install storage, conversion, disk and browser pass, free space is stated as measured, the save location and the sites are shown as "check this" with the reason; the conversion self-test staged the sample and converted it through the real worker and left nothing behind; a forgotten folder is shown as not working; two sets of parts belonging to no download are found, removed with the button, and the check then passes; the outcome is said in the live region.
- Decisions: the Doctor reads and tests; the only things it changes are its own probe file and self-test stage, the leftovers the user asks it to remove (looked at again at that moment, so a download begun since is not touched), and the page script registration when asked to put it right. Nothing is sent anywhere.
- Not built: two checks the design suggested that need a particular page or video — what was detected on the current page, and fetching a small piece of a given source. The Doctor runs on the downloads page, which has no current page; the panel already says why a video cannot be downloaded.
- Limits: free space is the browser's estimate for the extension's storage, not the disk the Downloads folder is on. The "register again" action is covered by the unit test of its trigger and was not exercised in the browser. The folder checks in the browser cover only the forgotten folder; a granted folder needs the real picker (owner's list).
- Next ready: 5.1 source expiry and guided reopening.

### 5.1 Source expiry, reopening the page, identity-checked reattach — 2026-12-29

- Requirements / tests: LEASE-01/02/03, RESUME-02, IDENTITY-01; E13, E14, E15, E23.
- Paths: `extension/src/core/lease.mjs` (a stated deadline and who stated it; judged at the moment of use), `core/reattach.mjs` (which sources of a page may be offered), `app/source-watch.mjs` (looks at open tabs showing a waiting job's page), `app/engine.mjs` (`offer`, the optional `refresh` provider, the lease check when a download starts, bounded asking), `engine-host.mjs`, `app-main.mjs` (the row's button brings the open page forward), `view/downloads.mjs`, `strings.mjs`; tests `test/core/lease.test.mjs`, `test/core/reattach.test.mjs`, `test/app/source-watch.test.mjs`, `test/app/engine.test.mjs`, `test/e2e/source-refresh.e2e.mjs`; gallery state `queue-source` with four screenshots.
- RED: lease 4 and reattach 4 against stubs (compared values); engine 6 (three on the compared waiting reason, which the tests first named `forbidden` where the engine has always said `access-denied` — corrected in the tests — and then on `offer` not existing; three on the missing feature); source watch 5 of 6 against a stub (the sixth, "nothing waits, nothing is looked at", cannot fail against a stub and is a guard only); browser 2 against the page before wiring (one first on a selector of mine, corrected; then both on the job staying as it was). GREEN: `npm test` 366 pass, none skipped (FFmpeg present); `npm run check:ext` PASS (87 files); `python3 scripts/check_repository.py` PASS; `npm run test:e2e` 63 pass three times in a row (Chromium 161, macOS arm64). One earlier round had one failure: Chromium did not start within 180 s for a conversion test that this task does not touch; it did not recur.
- What is delivered:
  - A deadline is kept only when an adapter or the manifest states it; never from numbers in an address or cache headers, and unknown is never "expired". It is checked when the download starts, so time in the queue or asleep counts; a clock set back behind the sighting counts as close to the end. Past the deadline with nobody to ask, no request is sent and the job waits with `expired`.
  - A job waiting for its source can be offered up to four sources. One is attached only when the layout is the same and a saved part fetched again has the same bytes; then only the missing parts are fetched. Measured with the signature in the directory directly above the parts, at the head of the path and in the host name: the dead address is not asked again, and one saved part is fetched once more as proof.
  - Other content under the same layout, or another layout: not attached, the job waits with `not-same-video`, its own source and every staged byte unchanged; the row then also offers starting over.
  - With the page open, the engine asks it when a request is refused or a stated deadline is near, at most twice per job until someone acts; a page with nothing new, or one that fails, leaves the job waiting with its work.
  - In Chromium: the link is rotated mid-download; the row says the link expired or was refused and offers the page; the button brings the open tab forward rather than opening a second one; nothing happens while the page still shows the dead link; after the page is loaded again and plays, the download completes without further action, asks nothing more of the dead address, fetches fewer than all parts, and the saved MP4 has every frame and decodes cleanly. With other bytes under the same names it is not attached, the staged files are the same before and after, and no part is requested during the following 11 s.
- Decisions: the extension never reloads the page, signs in, or plays; it only looks at tabs already showing the job's page, every 5 s while a job waits for its source. An address already offered to a job is not offered again until the job is started over. Sign-in data is never copied: requests go through the browser session as before.
- Limits:
  - No part of the product states a deadline today (no adapter does, and the manifests read here carry none), so the deadline paths are covered by the engine tests only. A deadline is checked when a download starts, not on a timer during a long transfer; a link dying mid-transfer is handled when a request is refused.
  - A job that stopped before anything was saved has nothing to compare: it takes the page's source only when exactly one is in question. A page that swapped its video in the same place before the first part was saved would be taken as the same.
  - Finding the page relies on the site still being allowed; the page's address must be the same apart from its fragment.
  - The second downloads tab does not run the watcher (only the tab that runs the engine does).
  - 429 with Retry-After and the finite retry policy are from task 3.2 and unchanged here. A logged-in real site is on the owner's list.
- Correction, same day (found by the automated security review of the commit, then measured): the first version could attach a source without proof. (1) It compared a video's "place" using a key of three parts, while the real key has four, so in the product the comparison never matched and every candidate of the page was offered. (2) A job with no saved part skipped the byte comparison, and a layout alone was accepted. A browser test with two videos on one page showed the second video being attached to the first one's download: after a reload the elements are numbered in the order they start playing, and a playlist the page loaded is listed under every element it could belong to. Position is therefore not used at all now, and the rule is: **a source is attached only when a saved part fetched again from it has the same bytes.** A job with nothing saved is never attached and its page is not asked; it waits with `nothing-saved` and says to add the video again; the offered address is not even read. RED: reattach 2, source watch 1, engine 2 (compared values), and the browser test above. GREEN: `npm test` 367 pass; `npm run check:ext` PASS; `npm run test:e2e` 64 pass twice in a row.
  - This replaces two statements above: the limit "a job that stopped before anything was saved takes the page's source when exactly one is in question" no longer applies (it takes none), and a stated deadline that passes in the queue leaves a not-yet-started job waiting with `expired` whether or not its page is open. A download with saved parts still asks its page first.
  - All candidates of the job's kind on the page are offered, four at a time, up to sixteen listed; each costs one playlist read and at most two part reads to refuse.
- Second correction, same day (again from the automated review, then reproduced): the byte proof compared the earliest saved unit. For a stream with an init segment that unit is the init, which videos encoded alike share byte for byte; and two videos of a series can open with the same parts. Both were reproduced in engine tests — the other video was attached and the job completed with it. Now the proof compares media, the latest saved part first and the earliest second; an init is compared only when it is all a track has (so a changed init is still noticed) and an init alone counts as nothing saved. RED: engine 2 (wrong video attached). GREEN: `npm test` 369 pass; `npm run check:ext` PASS; `npm run test:e2e` 64 pass three times in a row.
  - This also applies to an ordinary resume from the job's own address: two kept parts are fetched again instead of one. Five older assertions that counted one proof were updated to two (three in the engine tests, one each in the progress and engine browser tests); between those updates two browser rounds each had that one expected failure.
  - Still a limit: two videos identical in both the earliest and the latest saved part, and different in between or afterwards, would not be told apart. Comparing every saved part would cost a second download.
- Next ready: 5.2 failure classes and wording, quota and a full disk.

### 5.2 Failure classes and wording; quota and a full disk — 2026-12-29

- Requirements / tests: LEASE-03, DEST-02, SAVE-01; E14, E17.
- Paths: `extension/src/core/outcome.mjs` (one catalogue: for every way of stopping, the sentence, its note, the one button and what it does, and whether trying again or starting over is offered), `view/downloads.mjs` and `app-main.mjs` (both now follow the catalogue), `strings.mjs`, `engine.mjs` (room check before the first part; "out of room while converting" named), `engine-host.mjs`, `destinations.mjs`; tests `test/core/outcome.test.mjs`, `test/app/outcome-words.test.mjs`, `test/app/engine.test.mjs`, `test/app/destinations.test.mjs`, `test/e2e/design.e2e.mjs`, `test/e2e/space.e2e.mjs`; gallery state `queue-stopped` with four screenshots.
- RED: catalogue 4 against a stub; words 3 of 4 (19 sentences missing, five no longer shown by anything; the fourth test checks the catalogue alone and passed); the row test in the browser (the page threw on a sentence that no longer exists, then compared rows); engine 3 (compared values; one test's own fault setup was wrong and was corrected); destinations 1. GREEN: `npm test` 380 pass, none skipped; `npm run check:ext` PASS (88 files); `python3 scripts/check_repository.py` PASS; `npm run test:e2e` 68 pass twice in a row (Chromium 161, macOS arm64).
- What is delivered:
  - 48 outcomes, each with words in both languages; a test fails when an outcome has no sentence and when a sentence about stopping is shown by nothing. Before this, a refused address, parts cleared by the browser, an internal fault and several server answers showed only "Failed", and a source whose content had changed said the link had expired.
  - Trying again is offered only where it can help, starting over only where the saved parts cannot be continued, neither where the result would be the same (protected, refused address, a format that cannot be converted). The button of a waiting row does what its words say; "Choose the folder" now opens settings instead of trying again.
  - A reason that is not in the tables never becomes part of a key; text from outside is shown as text (checked with markup in the browser).
  - A file whose size the server states is compared with the room the browser reports before the first part is asked for, counting what is already saved; unknown size, unknown room or a failing estimate do not hold a download back.
- Measured in Chromium:
  - The real extension with its storage estimate lowered through the debugging protocol: a 419 kB file is not started (under 4 kB asked of the server), the row says why, and after the limit is lifted "Try again" downloads it byte for byte.
  - Chromium does not enforce a quota on an extension holding `unlimitedStorage` (a 1 MB write past a 300 kB limit succeeded), so a refused write was measured on a copy without that permission: a 324-part stream stops part of the way with "no room left for the next part", the row counts the parts on disk, and after the limit is lifted it completes fetching only the missing parts and two as proof; 649 s, decodes cleanly.
  - A full disk for real: an 8 MB disk image mounted as the Downloads folder with about 150 kB free. The save is refused, the job waits with `quota/disk`, no receipt, nothing under the file's name; after room is made "Try again" saves the same parts without one request to the server; every frame present, decodes cleanly. macOS only (needs `hdiutil`); skipped elsewhere, so not covered on Linux CI.
  - These last two passed at their first run: they measure behaviour built in 3.2 and 3.5.
- Found on the way: one browser round failed in the folder-writing test with an empty `Stopped.mp4` left behind. Right after a write is abandoned Chromium can refuse to remove the file, and that refusal was swallowed. Removal is now tried up to five times with pauses. If it is still refused, an empty file stays under the name; a later attempt for the same job replaces it.
- Limits: the room check uses the browser's estimate for the extension's storage, not the disk of the Downloads folder, and does not apply to streams (their size is not stated). The full-disk case was measured for Downloads only; a chosen folder on a full disk is covered by the unit test with a fake and needs the real picker (owner's list). 429 with Retry-After and the finite retry policy are from 3.2; only the sentence for a server that keeps refusing is new. During this task two test runs stalled at browser start or page load (30 s and 180 s timeouts) and passed when run again; nothing in the product was involved as far as could be seen.
- Next ready: 5.3 resuming after the browser restarts or the page is closed.

### 5.3 Resuming after the browser restarts or the downloads page is closed — 2026-12-29

- Requirements / tests: QUEUE-01/02, RESUME-01; E10 (close the page, stop the worker, restart the browser). Pause and cancel of one job among others were delivered in 3.3.
- Paths: `extension/src/app/keep-going.mjs` (new), `core/job.mjs` (`needsEngine`), `sw.js`, `panel-main.mjs`, `view/panel.mjs`, `strings.mjs`, `app.css`, `stage-store.mjs`, `engine.mjs`; tests `test/app/keep-going.test.mjs`, `test/e2e/keep-going.e2e.mjs`, `test/app/stage-store.test.mjs`, `test/app/engine.test.mjs`; gallery state `panel/stalled` with four screenshots.
- RED: keep-going 4 of 4 against a stub, and 1 more for a job whose destination this version does not have; in the browser 2 of 4 before the wiring (no page came up after the restart; the panel said nothing); staging store 1; engine 1. GREEN: `npm test` 386 pass, none skipped; `npm run check:ext` PASS (89 files); `python3 scripts/check_repository.py` PASS; `npm run test:e2e` 72 pass twice in a row (Chromium 161, macOS arm64).
- What is delivered:
  - Downloads run in the downloads page. When the browser starts, or the extension is updated, and a download is queued or was cut off in the middle, the worker opens that page behind whatever is in front, once. Paused, waiting, failed and finished jobs open nothing, and neither does a record this version cannot read or finish.
  - When the page is closed with work unfinished, the panel says how many downloads are standing still and why, with one button that brings the page back without taking the user away from where they are. The notice goes when the page is back or the work is done.
- Measured in Chromium, the real downloads page saving through Chrome:
  - The browser is closed 40 parts into a 324-part stream and started again on the same profile. Nobody opens anything: the page comes up, not in front, exactly one of it; the download completes with at most 20 parts asked for twice; 649 s, decodes cleanly. A second download the user had paused is still paused.
  - A browser started with only finished and paused jobs opens no page (4 s watched).
  - The downloads page is closed mid-way: nothing is fetched meanwhile; the panel shows the notice; its button brings the page back and the download completes and decodes cleanly. With the page open and working the panel shows no notice.
  - The service worker is stopped mid-way: parts keep arriving, the job is the same run (epoch 1), and a video added from the panel afterwards is taken up; both complete. This passed at its first run — it measures what 3.3 and 4.3 built. So did "nothing unfinished opens no page", which was true before the change as well.
- Found on the way:
  - Started the way the tests start it (an unpacked extension named on the command line), Chromium announces the extension as installed and does not announce the browser as started. Both events call the same function; the test therefore exercised the installed event. The started event in an ordinary Chrome is on the owner's list — **待站長確認**.
  - One browser round ended a download as "internal fault" with the browser's own words about its storage quota. The refusal had come from a write other than a part's bytes (opening the part, the index of saved parts, or a note) and was not recognised. All of the staging store's writes now name it, and the engine treats the browser's refusal by its name when it arrives unnamed: the job waits for room with its parts kept. Reproduced in unit tests first; the browser test then passed four times alone and in both full rounds.
  - The staging gate's restart test left a `downloads` job cut off in the profile; with this task the product page came up for it and its engine took the record up. That fixture now uses a destination the product does not have, and closes its browser when it fails (three stuck runs had piled up behind one failure).
- Limits: the restart is the browser closing in order; a killed browser or a power cut was not tried here (what survives on disk without a clean close was measured in G-stage for a closed page only). Chrome's own session restore, the started event, and a restart by a person are on the owner's list. The page is not opened again while the browser keeps running after the user closes it — the panel's notice is the way back, and it is seen only when the panel is opened; the toolbar badge does not show it. There is no offscreen document in this design (decision D2 of the extension design: the engine lives in the downloads page), so E10's "lose offscreen context" is the closed-page case.
- Next ready: 5.4 message validation and the security boundary (E19).

### 5.4 Message validation and the security boundary — 2026-12-29

- Requirements / tests: SEC-01; E19 (forged messages, a navigated frame, arbitrary addresses, a redirect to an unapproved target, a hostile playlist and title).
- Paths: `extension/sw.js`, `src/content/page.js`, `src/app/own-requests.mjs` (new), `engine-host.mjs`, `core/scheduler.mjs`, `core/outcome.mjs`, `strings.mjs`, `manifest.json`, `scripts/lib/package-check.mjs`, `extension/store/permissions.md`, `docs/decisions/0005-redirects-as-answers.md`; tests `test/e2e/boundary.e2e.mjs` (new, 7), `test/app/own-requests.test.mjs` (new), `test/core/scheduler.test.mjs`, `test/core/outcome.test.mjs`, `test/app/engine.test.mjs`, `test/scripts/package-check.test.mjs`; `test/helpers/mock-site.mjs` (a fault can name a Location).
- RED: in the browser, the script this extension runs inside a page read the stored downloads ("read 1 job records"); with both new protections taken out again, the same script wrote a job record into the store and opened the downloads page. Unit: classification 1, words 1, engine 1, rule 2, permission list 1. GREEN: `npm test` 391 pass, none skipped; `npm run check:ext` PASS (90 files); `python3 scripts/check_repository.py` PASS; `npm run test:e2e` 79 pass twice in a row (Chromium 161, macOS arm64; 304 s and 179 s — the machine was busy in the first).
- The threat taken: a web page is untrusted, and so is the script the extension runs inside it — a page that takes over its renderer can say whatever that script could. The tests speak from that script's own world, found through the debugging protocol. This stands in for a compromised renderer; no exploit was used.
- What changed:
  - Stored data (downloads, where they came from, addresses with their tokens, settings) is closed to scripts inside pages (`storage.local.setAccessLevel`). It was open by Chrome's default, to read and to write. Measured: refused to read, write and remove; and still refused after a browser restart with a copy of the extension whose worker no longer makes the call — the setting lives in the profile, so a page restored with the browser is not ahead of the worker.
  - The on-video button's language now comes from the worker, which answers with one of two language codes and nothing else. Measured through the accessibility tree: 下載 with Chinese chosen, Download with English.
  - Opening the downloads page is heard only from the extension's own pages.
- Measured and found already in place (these passed at first run):
  - From the script's world: asking the engine for a download, and resume / cancel / remove / restart on a real job — no answer, the job untouched, nothing of the forged download fetched. The channel the extension uses to fetch through a page cannot be opened from the page's side. A malformed video id opens nothing.
  - From the page itself: no messaging API; none of six extension files loads; the downloads page cannot be framed. The manifest has no web-accessible resources, no external connections, no cookies permission.
  - Parts named `file:`, `chrome-extension:`, `data:`, `blob:` and `ftp:` — the playlist is refused when read (`unsupported/scheme`), no part asked for, nothing saved.
  - A title made of `../`, backslashes, markup, a right-to-left override, a NUL and a reserved name: one file, directly in the folder, `.mp4`, none of those characters; shown as text in the row.
  - Earlier tasks cover the rest of E19 and are not repeated here: the session only on the page's own origin, private addresses, no fetch without having seen the address (3.2, `test/core/request-policy.test.mjs`); a frame that navigated is no longer used (3.3); destination kinds and paths (3.5).
- Found on the way — a redirect cut a whole host off (ADR 0005):
  - After a download whose third part redirected, the next download from the same host stayed in "resolving" with nothing sent, for as long as watched (70 s). Narrowed down with probes: in an extension's page or worker, Chromium does not give the connection back for a request refused for redirecting; after six no request reaches that host. A web page in the same browser is not affected; the extension's `webRequest` listeners are not involved; aborting, collecting garbage and closing the page do not help.
  - Now one session rule removes `Location` from answers to the extension's own requests, so a redirect arrives as a 3xx status. Measured: eight in a row from a page and from the worker, each answered 302, the host still answers, the address named never asked; a page's own request is still redirected by the browser as before. The download stops once with "the server sends a part of it to another address…", the redirecting part asked for once instead of six times, trying again not offered.
  - A test on a copy without the permission asserts the stall (6 refused, then no answer), so a change in Chromium is noticed.
  - This adds the permission `declarativeNetRequestWithHostAccess` (no install warning), changed in the four places together. **待站長確認** with the store review in 6.2: the store text said requests are never changed; it now says a page's requests are never changed.
- Also found: the 5.2 test that read "N of 324 parts" took the number from the row's whole text, where it ran into the "MP4" before it; it passed for the wrong reason and failed when N had two digits. It now reads the item itself, waiting for what is on disk to be read (measured 4–110 ms after the job stops; for that moment the row can say 0). The 5.2 statement that the row counts the parts on disk holds with the corrected test. One browser start timed out at 180 s once during this task and did not recur.
- Limits: Chromium for Testing 161 only — the connection behaviour and the storage setting were not measured in Google Chrome. The rule does not act on sites the user has not enabled; the engine does not fetch there, but reading a playlist a page loaded from such an address can still meet the stall. Redirects are refused, not followed after checking — a site that serves its parts through redirects cannot be downloaded yet (follow-up noted in ADR 0005). Requests made through the page relay are the page's and are refused as before. A script inside an allowed page can still report a video count for its own tab (the badge number, capped) and ask the panel to refresh. A well-formed forged job record was not tried: with the store closed there is no way to write one.
- Next ready: 6.1 the 2 GB gate (G-big, E18) through the product's assembler and destinations.

### 6.1 Large files and memory — 2026-12-29

- Requirements / tests: QUEUE-02, SAVE-01; E18; gate G-big (record in capability-evidence).
- Paths: `test/gates/g-big/run.mjs` (new), `package.json` (`gate:big`), `AGENTS.md` (command list), `docs/implementation/capability-evidence.md`, `docs/roadmap.md`, `README.md`. No product code changed.
- This is a measured gate, not new behaviour: no failing test came first. What counts as passing was written into the script before the first run (see the gate record). The script was first run on a 10-minute stream: every per-file check passed and it exited 1, as it must when nothing is over 2 GB.
- Command and result: `npm run gate:big -- --hours 1,2,4 --decode --directory-code` — PASS (exit 0). Repeated as `--hours 1,2,4` without the decode — PASS. Chromium 161.0.8219.4, macOS arm64; the extension unpacked, with a manifest copy that already holds access to the local fixture server and `downloads`.
- Measured through the product's own engine, staging, converter and Downloads backend:
  - 4 h: 2,400 parts, 3,072,175,680 B fetched in 17 s, converted in 34 s, saved in 9 s. The file Chrome saved: 2,986,547,718 B (the receipt says the same), index at the head, 14,400.512 s, 432,000 video frames = source, audio present, full decode 0 errors.
  - 1 h and 2 h: the same checks pass (746,703,972 B and 1,493,318,548 B).
  - Peak resident size of the largest renderer, two runs: 399 / 639 MB at 1 h, 402 / 657 MB at 2 h, 661 / 677 MB at 4 h. Two runs of one length differ by as much as 1 h and 4 h do, so 2.2 GB more input did not show up as memory. The figures are not a ceiling.
- The chosen-folder writer was given 2,684,354,560 B and a directory in the browser's private file system: same size written, 64 sampled windows equal, renderer peak 148 MB. That shows the writer does not hold the file in memory; it is **not** a save into a chosen folder.
- Gate status: G-big **pass for Downloads**; **needs-user-interaction** for a chosen folder (the picker, the permission and a real disk: owner's list, with G-dir — 待站長確認).
- Limits: one machine, Chromium for Testing only; a local server; one muxed H.264/AAC stream (separate tracks at this size were measured with the gate's own page in G-mux, not through the product); no upper size was looked for; several large jobs at once were not measured; the saved file's hash differs between two runs of the same length while its size does not, which was not looked into.
- Next ready: 6.2 privacy policy, permission rationale and the store policy review.

## Reference experiments

Commands are listed in AGENTS.md. The history of the reference suite follows.

Research baseline: 7/7 prototype tests and documentation checks passed in the
2026-11 review. On 2026-12-25 the prototype gained two fixes found in
[case 002](../case-studies/002-token-path-hls.md): resume after a signature
directory change with a content probe, and streamed merging of many parts.
RED: 3 new tests failed (new folder created, missing rejection, `Too many open
files`); GREEN: 10/10 pass on macOS, Node 22, FFmpeg present. The merge test skips
without FFmpeg, so CI may not execute it. Requirements VID-06, INFO-01/02, QUEUE-03,
RESUME-02 and ASM-01 with tests E20–E24 were added as **proposed**; none is
implemented. The same day added
`experiments/page-probe` (RED: 8 then 2 assertion failures; GREEN: 10/10) and a
manual [site survey](../testing/site-survey.md) of eight public pages; then
`experiments/media-fetch` for direct files, fMP4/separate-audio HLS and a DASH
subset (RED: 16 failures; GREEN: 16/16) with [online samples](../testing/online-samples.md);
total reference suite 36/36. A security review of that commit led to four more
tests (RED: expansion crash, two missing rejections, FFmpeg following a script):
segment and manifest size caps, a 100,000-segment expansion limit and forced input
formats for FFmpeg; suite 40/40. On 2026-12-26 byte-range addressing was added
(RED: 8 failures; GREEN after one further layout found by a generated fixture):
HLS EXT-X-BYTERANGE with merged contiguous ranges, and single-file DASH
representations fetched whole; suite 48/48. These do not establish installed-extension functionality.

## Goal invocation

```text
/goal 依照 AGENTS.md 與 docs/implementation/status.md，完成
docs/plans/2026-12-26-extension-design.md §7 的全部任務：先做 G-mux 的 Chromium 量測，
再依相依順序從 0.1 做到 6.3。每個任務符合 §9.1 的完成定義，在進度表記錄證據，
各自一個本機提交。完成條件是 §9.4 的發佈關卡 R1–R10 全部滿足：npm test、
check:ext、test:e2e 全綠；§9.2 相容性矩陣與 §9.3 中斷矩陣每一列都有通過的測試，
或有量測過的失敗加上已實作的備案；六個能力關卡都有量測紀錄；2 GB 以上的 TS
在瀏覽器內轉成 MP4、實際存到磁碟並通過解碼檢查；至少 8 個公開示範頁的實測紀錄；
各介面各狀態的截圖；可重現的 zip；站長手動清單已列出並標為待確認。
遇到 §9.5 的情況就停下回報。不 push、不 merge、不上架、不建立 release；
不做 DRM 解密或平台專屬的破解；沒有實測的項目不得標為通過。
```

The owner starts this; it is not active until invoked. Add push permission to the text
explicitly if wanted.
