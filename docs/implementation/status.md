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
| 2.3 page list, badge, on-video button | pending | 2.2, 1.4 | None |
| 2.4 per-site permission flow | pending | 2.1 | None |
| 3.1 stage store and job store | pending | 0.3, 1.3 | None |
| 3.2 transport | pending | 3.1 | None |
| 3.3 multi-job engine | pending | 3.2 | None |
| 3.4 assembly and container conversion | pending | G-mux, 3.1 | None |
| 3.5 destinations and receipts | pending | 3.4 | None |
| 4.1 downloads page tables | pending | 3.3, 1.4 | None |
| 4.2 progress, details, controls | pending | 4.1 | None |
| 4.3 locales, themes, accessibility | pending | 4.2, 2.3 | None |
| 4.4 Doctor | pending | 3.5 | None |
| 5.1 source expiry and guided refresh | pending | 3.3, 2.2 | None |
| 5.2 failure classes, quota | pending | 3.3 | None |
| 5.3 resume after tab close and restart | pending | 3.3 | None |
| 5.4 message validation and boundaries | pending | 2.3, 3.3 | None |
| 6.1 large-file and memory measurement | pending | 3.5 | None |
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
