# Roadmap

Status as of 2026-12-29: the extension exists at version 0.1.0, unreleased. A checked
box below means **extension-tested**: an automated test loaded the unpacked extension
in Playwright's Chromium and passed. It does not mean release-verified; what only a
person can check is listed, unconfirmed, in the
[release checklist](testing/release-checklist.md). Versions are goals, not published
releases or promised dates.

Tasks and their evidence are in the [status ledger](implementation/status.md); the
plan they follow is the [extension design](plans/2026-12-26-extension-design.md).
The November [implementation plan](superpowers/plans/2026-11-17-extension-implementation.md)
is superseded.

## Foundation — current

- [x] Establish local repository and community documentation.
- [x] Preserve a sanitized reference experiment and its regression tests.
- [x] Record research, architecture alternatives, UI direction and known failure lessons.
- [x] Publish the foundation as `romanticamaj/gDownloader` under MIT.
- [x] Set the repository owner and enable GitHub private vulnerability reporting.
- [x] Share one agent harness through AGENTS.md and CLAUDE.md.
- [x] Configure reference-test and documentation CI.
- [x] Finalize the product implementation decisions through the capability spike (ADR 0003–0006).
- [ ] Publish a dedicated private conduct contact before scaling community support.

## Capability spike — first implementation

- [x] Validate installed-extension video/frame/shadow discovery and source association. (G-detect)
- [ ] Prove bounded creator-context Blob byte transport or document its supported subset.
  Not built: a Blob address is used to classify a video, never fetched as a file.
- [ ] Validate chosen-directory selection in an extension page, handle recovery and export receipts.
  Automation reaches a remembered handle and the waiting state; the system picker needs a person. (G-dir)
- [x] Test source leases, refresh-provider identity and stale-response fencing with a controlled clock/server.
- [x] Decide the workspace: native ES modules without a bundler (ADR 0003); the lockfile pins Playwright only.
- [x] Validate the MV3 service worker, worker messaging and durable job records. The engine runs in the
  downloads page, not an offscreen document.
- [x] Validate OPFS segment and seekable output storage. (G-stage, Chromium 161 only)
- [x] Save a generated greater-than-2-GB output through Chrome downloads; verify actual saved bytes. (G-big, Chromium 161)
- [ ] Verify the same large-file and permission/failure gates for the chosen-directory backend.
- [x] Retry final export without segment redownload.
- [ ] Measure the object URL lease lifetime on its own.
- [x] Measure memory as input length grows. (G-mux, G-big: 1, 2 and 4 hours)
- [x] The browser-only path passed its gates for Downloads; no fallback decision was needed.

## v0.1 — a useful Chrome extension

- [x] Per-video upper-right action with frame/SPA lifecycle and accessible fallback.
- [x] Video-specific title suggestions, editable safe names and collision reservations.
- [x] Persistent multi-job queue with global/per-job resource budgets and fairness.
- [x] Automatic page-level list of detected videos with capability states.
- [x] Media details and labelled size/space estimates before enqueueing.
- [x] Toolbar panel and downloads page: discovered resources, queue and history.
- [x] Guided source reacquisition for waiting jobs.
- [x] Ordinary HTTP(S) files saved through Chrome's Downloads.
- [ ] The same into a chosen folder: the code runs against a stand-in; a real folder is unconfirmed.
- [x] Clear, completed, muxed MPEG-TS HLS VOD adapter.
- [x] Nonstandard playlist-name detection with bounded user-authorized probing.
- [x] Limited concurrency, finite retries, cancellation and checkpoint recovery.
- [x] Fresh source attachment with validated identity, or an honest unrecoverable state.
- [x] Known-expiry checks and refresh where a provider exists; retained work otherwise.
- [ ] Explicit Downloads/chosen-folder modes with permission and disconnected-target recovery.
  Downloads and the waiting state are tested; a renamed or unplugged folder is unconfirmed.
- [x] Quota, storage cleanup and final-save errors with actionable UI.
- [x] English/Traditional Chinese strings, keyboard flows and accessible contrast.
- [x] Synthetic E2E fixtures.
- [ ] A short reproducible demo.

Release gate: a new user can install an unpacked build, download a supported
fixture and find a verified file without opening DevTools. Closing the panel and
restarting the MV3 coordinator must not lose committed work. Browser restart and
expired-source cases must have explicit tested outcomes.
Use the [experience spec](specs/video-download-experience.md) and
[acceptance matrix](testing/video-download-acceptance.md) for detailed release gates.
Real Blob/File download support must pass its creator-context gate before being
advertised; MediaSource-backed HLS is not proof of generic Blob transfer.

## v0.2 — broaden media support

In this order, chosen on 2026-12-25 to widen the set of ordinary sites that work.
Items 1–4 are in the extension and **extension-tested** against synthetic fixtures;
their reference code remains in `experiments/media-fetch`
(see [online samples](testing/online-samples.md)).

1. [x] Direct HTTP(S) files with validated Range resume, as the most common case.
2. [x] HLS fMP4 with an initialization section and a separate audio rendition.
3. [x] A documented DASH subset: static, single period, SegmentTemplate by number or timeline.
4. [x] HLS and DASH byte-range addressing: EXT-X-BYTERANGE, and single-file DASH
   representations (SegmentBase or a byte-range SegmentList) fetched as whole files.
5. [ ] Live capture as a separate capability: record a live HLS/DASH window while it
   plays, and tab/stream recording through browser capture APIs with explicit user
   consent. This is recording, not retrieval of an original file, and is labelled so.
6. [ ] DASH SegmentList with separate media files, multiple periods and index (sidx)
   parsing for partial retrieval.
7. [ ] Optional subtitles; queue controls beyond the first verified subset.

Not planned: DRM decryption, and site-specific extraction for platforms whose
stream addresses come from private, protected APIs.

Each entry needs fixtures, assembly semantics and failure coverage before it is
advertised. These entries are candidates, not all prerequisites of one release.

## Later — driven by demonstrated needs

Evaluate live capture, Firefox/Edge portability, native FFmpeg companion, CLI,
additional file/source adapters and declarative site recipes independently.
There is no desktop/native/plugin runtime commitment yet.

## Continuous quality and contribution

- Core/parser tests: deterministic inputs and state transitions.
- Integration tests: real disk transactions plus HTTP 403/429/5xx, retry-after,
  truncated/stalled bodies, cancellation and recovery.
- Extension E2E: Playwright bundled Chromium persistent profiles; validate real
  saved files, not just a success toast. Native chooser behavior is a separate test.
- UI: empty, loading, permission, error and finished states; keyboard and narrow layouts.
- Large-file regression: generated media, quota behavior, memory and final export.
- CI: lint/typecheck/test/build once those commands exist. Pin action revisions;
  use minimal workflow permissions. No fake badges or percentage targets.
- The CI workflow runs the unit and package checks on Linux/macOS with Node.js 22/24,
  the browser tests on Linux, and the documentation check, on pushes to `main` and on
  pull requests. It has not yet run on GitHub with the extension in it; local runs are
  the evidence so far. Large-file gates and the site survey are run by hand.
- Release: reviewed permission diff, reproducible ZIP, changelog, third-party notices,
  install/recovery docs and a compatibility matrix supported by tests.

## What earns adoption

Make the first success easy to reproduce, report limitations honestly, preserve
work during failures, answer issues with evidence, and keep starter contributions
small. Track download/export success and recovery regressions with local fixtures;
GitHub stars remain a community outcome, not an engineering acceptance test.
