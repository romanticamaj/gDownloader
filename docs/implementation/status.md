# Implementation handoff and evidence ledger

Updated: 2026-12-25. Status: planning ready; product implementation not started.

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

Next ready work: the **G-mux measurement** (in-browser TS→MP4 at 2 GB+), then design
task **0.1**. No extension, `npm` scripts or product tests exist yet; do not claim them
until the task that creates them lands. The design owns task definitions; this file owns
current progress.

| Task | State | Dependency | Executed product evidence |
|---|---|---|---|
| T0 shell/toolchain/browser runner | pending | None | None |
| T1 contracts/server/capability gates | pending | T0 | None |
| T2 video capture/action/correlation | pending | T1 | None |
| T3 durable queue/scheduler | pending | T1 | None |
| T4 naming/storage/recovery | pending | T1 | None |
| T5 HTTP/native transfer | pending | T3, T4 | None |
| T5b creator Blob transport/capability result | pending | T1 Blob gate, T3, T4 | None |
| T6 TS HLS/assembly | pending | T1, T4, mux gate | None |
| T7 leases/refresh/identity | pending | T3, T6 | None |
| T8 destination/export | pending | T4, T5, T6, target gate | None |
| T9 composition/permissions/UI | pending | T2, T5b capability result, T7, T8 | None |
| T10 recovery/scale/evidence | pending | T9 | None |

T1 gates are individually tracked in [capability evidence](capability-evidence.md):
association, creator Blob transport, OPFS/lifecycle, both destinations, large mux.
Record measured failures/needs-user-interaction separately from unrun tests.
Real Blob success can remain unavailable while HTTP/HLS development proceeds;
T5b must still provide the tested unavailable/attempt result and report the gap.
Required chosen-folder/large-output failures prevent claiming the full first slice.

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

## Verification available before T0

```sh
node --test experiments/*/*.test.cjs
python3 scripts/check_repository.py
git diff --check
```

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

## Suggested next goal

```text
/goal 依照 ~/gDownloader/AGENTS.md 與 docs/implementation/status.md，從 T0 開始，
以 TDD 完成 docs/superpowers/plans/2026-11-17-extension-implementation.md 的
M0–M4 首條端到端流程。依賴就緒後以獨立 worktree 平行處理 capture、core、
platform/media；整合者管理共用介面與 lockfile。持續更新任務狀態與實測證據。
完成條件包含正確影片/名稱、兩任務並行、來源更新與安全續傳、兩種目錄保存、
實際輸出完整性及大檔測試。未通過的能力如實記錄並處理，不宣稱所有 blob
皆可下載。可以本機提交；不要自動 push、merge、發布商店或建立 release。
```

This is a future invocation template, not an active goal or current permission to
start product coding. Runtime goal creation/budget/status follow the tool contract.
