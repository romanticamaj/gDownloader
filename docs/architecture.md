# Architecture

Status: as built in version 0.1.0 (2026-12-29, unreleased). The first two sections
describe the code as it is. The sections after them are the original proposal of
November 2026; they still state the rules the code follows, but name some parts by
their proposed names (an offscreen document, a side panel, a `media` package) that
were built differently. Where they disagree with the two sections below, the two
sections below are right. Decisions: [ADR 0001–0006](decisions).

The [video experience spec](specs/video-download-experience.md) owns the
requirements; the [release checklist](testing/release-checklist.md) owns what was
verified. The plan that was followed is the
[extension design](plans/2026-12-26-extension-design.md).

## Dependency direction

```mermaid
flowchart TD
    PAGES[panel.html, app.html, sw.js] --> APP[src/app: browser-facing modules]
    CONTENT[src/content: scripts placed in web pages] -. messages .-> PAGES
    APP --> CORE[src/core: pure rules]
    APP --> VENDOR[vendor/mediabunny: container conversion]
```

`extension/` is loaded as it is: native ES modules, no bundler, no build step
([ADR 0003](decisions/0003-zero-bundler-extension.md)).

- `src/core` holds the rules: recognising and parsing playlists, download plans,
  request policy, job states, scheduling, naming, identity, outcomes. It uses no
  Chrome, DOM, network or Node API; the package check refuses such a reference.
  Parsing returns a plan; it never makes a request.
- `src/app` executes: every module takes `chrome`, `fetch` and storage objects as
  arguments, so the same code runs under fakes in unit tests and in the browser.
- `src/content` is four plain scripts placed in pages the user has allowed: finding
  video elements, drawing the on-video button, reporting to the extension, and
  fetching a part on the extension's behalf where only the page is let in.
- `vendor/` holds third-party files with their licence and a recorded hash.

## Runtime ownership

| Context | Owns | Does not own |
|---|---|---|
| Service worker (`sw.js`) | Remembering which playlists a tab loaded, placing page scripts on allowed sites, the badge, opening the downloads page, starting it again after a browser start when work is unfinished | Any download. It may be stopped at any time and nothing is lost |
| Toolbar panel (`panel.html`) | Listing the videos of the current tab with their facts and size; handing a chosen video to the engine | Transfer lifetime. Closing it changes nothing |
| Downloads page (`app.html`) | The engine: queue, requests, staging in the browser's private file system, conversion in a worker, the final save and its receipt; settings and the checks page | Privileges in web pages |
| Worker inside the downloads page | Converting staged parts to one MP4 or M4A | Requests, storage layout |
| Page scripts | Reporting video elements; a narrowly scoped fetch for one named download | A general proxy; reading the extension's storage |

One downloads page at a time holds the engine, by a lock; a second tab shows the
list without running anything. If no downloads page is open, nothing downloads, the
panel says so, and its button brings the page back. Job records and staged parts
survive closing the page and restarting the browser. There is no offscreen document.

Two destinations exist and are never substituted for each other
([ADR 0002](decisions/0002-destination-backends.md)): Chrome's Downloads, and a
folder chosen with the system picker. A job completes only with the destination's
own receipt. Requests follow one written policy (`src/core/request-policy.mjs`):
the session goes only to the page's own origin, redirects are taken one checked step
at a time ([ADR 0005](decisions/0005-redirects-as-answers.md),
[0006](decisions/0006-checked-redirects.md)), and addresses learned from the public
web are pinned to public addresses.

# Original proposal (November 2026)

## Primary contracts to implement

- `DownloadJob`: stable identity, selected resource/track, capability set and state.
- `TransferPlan`: ordered resources, init requirements, expected duration and assembly strategy.
- `Transport`: fetch in a declared permission/session context; bounded reads and cancellation.
- `JobRepository`: durable metadata, checkpoints and export references.
- `SegmentStore`: commit/read/verify/delete app-owned fragment data.
- `Exporter`: stage a final file, create a lease, initiate save, observe completion.
- `VideoRegistry` / `SourceResolver`: associate document/element epochs with
  candidate sources, representation identity and title evidence.
- `SourceLease` / `RefreshProvider`: optional known expiry, declared access context
  and supported refresh flow; never a generic signature generator.
- `DestinationManager`: permission-checked target references, name reservations
  and backend-specific export receipts.

These are conceptual interfaces; don't publish a plugin ABI before the first
working adapters stabilize. Remote configuration cannot contain executable code.

## Capture and identification

Use authorized network metadata, explicit URL entry and targeted inspection.
Standard extension request listeners do not supply arbitrary response bodies.
For a likely nonstandard playlist, fetch a bounded text prefix only when the user
has authorized the relevant hosts/context. Do not fetch every page request.

Remember tab/frame provenance and source epoch. A `.txt` response may be HLS;
`.png` may be media or a real image. Parse the bytes and reject unsupported layouts
instead of guessing from names or blindly stripping a prefix.

Host access must cover page/frame and requested media hosts where required.
Granting host access does not fix all 403 responses, browser partitioning or
expired signatures. Any page messaging path validates sender and allowed targets.
[Chrome webRequest reference](https://developer.chrome.com/docs/extensions/reference/api/webRequest)

Per-video overlays and the side panel consume the same registry. Frame-level
network evidence alone cannot safely associate several playlists with several
videos; ambiguous candidates require a chooser. Titles carry provenance and are
frozen when enqueued. Global automatic discovery needs explicit site access;
activeTab is a limited invocation mode. Keep Chrome runtime messaging as a small
JSON control plane; creator-context byte transport is an unresolved spike.

## Job states and honest progress

`queued → preparing → downloading → assembling → exporting → completed`

Additional states: `paused`, `waiting_for_source`, `interrupted`, `failed`, `cancelled`.
The domain implementation must define valid transitions and backend capabilities.

- A native single-file transfer uses Chrome's pause/resume support only when available.
- Segment download progress is committed segments or known bytes, with unknown totals explicit.
- 100% downloaded is not 100% saved. Assembly/export are visible phases.
- `completed` requires a validated artifact and a backend-specific export receipt:
  Chrome reporting completion, or a chosen-directory write closed and size-checked.
- Source expiry preserves work and moves to `waiting_for_source`; it is not silently retried forever.

## Bounded storage and recovery

Metadata goes into an IndexedDB repository; segment/output bytes use OPFS.
Keep only a bounded request window and bounded segment buffers in memory.
Proposed limits start at two active jobs, six managed requests globally, three
per job and one assembly. Native Chrome transfers have separate slot accounting.
These are unmeasured tuning policies, not universal browser connection limits.
Apply byte-budget backpressure during reads, writes and assembly.

Commit order: close/write-check the fragment or part, then advance the metadata
checkpoint. On restart, reconcile missing, orphaned and truncated files. Include
schema versions and migration/rejection behavior in durable records. Each job has
one writer/owner; epoch fencing prevents a previous source refresh writing late.

An updated signed source can attach to an existing job only after validating media
identity, rendition/track identity and segment layout. Do not globally strip URL
queries and assume the bytes are identical. Ambiguous matches create a separate
job or require an explicit supported recovery flow.

Known source deadlines are checked at dispatch and recovery as well as by
best-effort timers. Refresh providers are source-specific capabilities. Unknown
expiry and unavailable refresh are explicit states; a 403 alone proves neither
expiry nor the ability to renew. Managed HTTP resume verifies Range/If-Range
semantics and validators before appending bytes.

Quota exhaustion stops safely. Preserve incomplete work and offer explicit temp
cleanup; no claim of unlimited disk space. Proposed retention defaults must be
reviewed with actual quota behavior before release; no silent deletion policy is
implemented today.

## Assembly and export

For v0.1 continuous MPEG-TS, preserve the continuous transport stream and remux.
Do not reset timing at every grouped part using concat demuxer. fMP4/init segments,
separate tracks, discontinuities and encryption are different assembly plans and
are outside the first supported subset.

The proposed browser muxer mounts File-backed inputs and writes a seekable OPFS
output. It must pass a greater-than-2-GB test; final artifacts cannot require
reading the entire movie into an ArrayBuffer/Blob in RAM.

The offscreen document holds the final File-backed object URL lease. Its owner
revokes it only after confirmed completion, cancellation or a deliberate cleanup
transition, never after an arbitrary 60-second timer. Interrupted export can be
retried from the staged file without downloading every segment again.

Support explicit Chrome Downloads and chosen-directory modes, subject to the
capability gates. A top-level extension page owns user-gesture directory selection;
persisted handle access is rechecked. The Downloads filename option is relative
to Downloads, so managed HTTP streaming is required for arbitrary-folder jobs.
Unavailable selected targets pause saves without silent fallback. Stream final
bytes to a chosen handle, then close/verify; retain staging on failure.

## Verification

Use small generated H.264/AAC fixtures for ordinary CI, controlled request-failure
servers for recovery, and a separate large-media stress suite before releases.
Check segment coverage, output size, duration, tracks and selected decode regions.
Browser memory measurements must show no movie-size-proportional accumulation.
Keep media data and real-site credentials out of the repository.
