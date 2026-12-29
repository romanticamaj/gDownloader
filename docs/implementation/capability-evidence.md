# Browser capability gates

Updated: 2026-12-29. Gate definitions are in the
[extension design §5](../plans/2026-12-26-extension-design.md). Documentation research
is not installed-browser evidence; only the records below are.

| Gate | Question | State |
|---|---|---|
| **G-detect** | Does the content script plus network observation tie the right manifest to the right video? (was G01) | **pass, with a chooser where the page gives no way to tell** (below) |
| **G-transport** | Do extension-page and page-context requests work on sites that need a session or an origin check? (was G02) | **pass** (below) |
| **G-stage** | OPFS staging, checkpoints and reconciliation after the downloads page closes (was G03) | **pass** (below) |
| **G-mux** | In-browser container conversion at 2 GB+ without re-encoding | **pass** (below) |
| G-transcode | Re-encoding with the browser's own encoders | unrun; not required for release |
| **G-dir** | Native directory picker from an extension page, retained access, recovery (was G05) | **needs-user-interaction**: measured up to the browser's permission question; the save into a real folder is on the owner's manual list (below) |
| **G-big** | Both destinations actually save 2 GB+ (was G04/G06) | **pass for Chrome's Downloads, through the product's own code** (below); **needs-user-interaction** for a chosen folder: only the writer was measured at size, into a stand-in (see G-dir) |

Allowed results: unrun, pass, fail, or needs-user-interaction. A failed gate needs a
decision record and a tested alternative, or an explicitly incomplete capability.
No inferred success and no silently skipped gate.

## G-detect — pass with a chooser fallback, 2026-12-29

**Command:** `npm run test:e2e` (`test/e2e/detect.e2e.mjs`, `test/e2e/observe.e2e.mjs`).
**Browser/OS:** Chromium 161.0.8219.4 from Playwright 1.66.1, new headless mode, macOS
(Darwin 24.6.0, arm64). **Context:** the unpacked extension with host access to the
mock site's two origins preset in a copy of the manifest (Chrome's permission prompt
cannot be pressed by automation). **Site:** local, synthetic.

| Situation | Result |
|---|---|
| Video at load, inserted later, declared by `<source>`, in an open shadow root, in a closed shadow root, in a cross-origin frame, hidden, never played | found, each bound to frame, document and load |
| Page plants its own sensor object | ignored: the sensor runs in the extension's isolated world |
| Player fed from script (Blob URL), playlist named `.txt` served as `text/plain` | matched by content; variant playlists not offered separately |
| Responses that only look like playlists (`.m3u8` holding HTML, JSON, plain text) | not offered |
| Blob `src` beside a declared `<source>` playlist | the declared playlist, other playlists kept as alternatives |
| Two page-fed players and two playlists in one document | **ambiguous: the user chooses** (nothing in the page ties one to the other) |
| A file playing while the page loaded a playlist (pre-roll) | **ambiguous**, programme listed first |
| Playlist arrives after the first look | picked up on the next look |
| Same element starts another video | earlier candidate stale; the previous playlist is not carried over; the new one is matched when it arrives |
| Encrypted, live, DRM-protected, multi-period | listed as unsupported with the reason, each in its own frame |
| Service worker stopped, then a new playlist response | the response woke the worker and was recorded (kept in session storage) |
| Cost of finding out | no segment requested; a 330 KB file was read with one `Range: bytes=0-65535` request |

Residual limits, recorded not solved: a page that swaps the whole element within about
ten seconds of the previous playlist request can have that playlist offered until the
new one arrives (the job is still checked for staleness when it is queued); matching
relies on Chrome's document ids (Chrome 106+); requests made by a worker or a frame the
extension may not read are not seen. On a watched site the sensor is present from page
load, so it knows when an element that was already loading something (a preview clip,
a declared source) is handed to a script player; a playlist fetched before that
hand-over is then counted as the earlier load's and the video is listed as waiting for
playback rather than matched on a guess.

Measured for per-site access (2026-12-29, Chromium 161, access to `http://127.0.0.1/*`
only, playlist served from `http://localhost`): the browser reported the same-origin
playlist to the extension and nothing for the other origin; the page's own resource
timing list, read by the sensor, named both with their start times. The sensor therefore
reports script-fetched addresses and playlist-named ones (bounded to 64 per frame), and
they are merged with what the browser observed. Only entries the page could read and
that were answered 200 or 206 are reported (an entry also exists for a failed or opaque
load), and an address on the local network that only the page vouches for is not read
unless the page is on the local network itself. That mark (`witness: 'page'`) stays on
the option through the describe step. Since task 3.2 such an address is read through the
page's own context (G-transport below), where the browser's cross-origin and
local-network checks apply to the read as they do to the page, so a content network that
answers the site alone is readable too (`test/e2e/site-access.e2e.mjs`); the refusal by
written host remains as a second check. The extension's own request context is used only
for addresses the browser itself reported or the page's markup named. Frames a page writes
itself (`srcdoc`, `about:blank`, `blob:`) get the page script only with
`matchOriginAsFallback`; without it the badge stayed empty in the same test.

Looking before the user asks is deliberately narrow (`extension/src/core/request-policy.mjs`):
the user's session is sent only to the origin of the frame that holds the video; an
address on another origin is read only if the browser was seen loading that exact
address, and then without the session; no such read follows a redirect. Consequences,
accepted: a file or playlist on another origin that the page only names is listed
without details until it plays; a playlist that needs the session on a third-party
origin, or that answers with a redirect, is listed as unreadable rather than described.

Changed on 2026-12-29 after the [site survey](../testing/site-survey.md) of public pages,
each with a failing test first: the address a video element has itself loaded counts as
seen, on the page's word and without the session; when the panel describes a playlist
it could read, the qualities and the few parts that playlist names may be read on other
origins, without the session and never on the local network; a redirect is followed by
the extension one checked step at a time ([ADR 0006](../decisions/0006-checked-redirects.md)).
Matching changed in three ways: qualities are grouped with their master by address
without the query (servers sign them anew on each fetch); a playlist fetched during a
start the player abandoned is taken only when its length is the length the element now
has, within a second; and an element that has loaded nothing does not take a playlist
that a playing element of the same page was matched with. The first of these rests on
addresses and proves nothing about content: identity at reattach is still decided by
saved bytes.

## G-transport — pass, 2026-12-29

Measured by `test/e2e/transport.e2e.mjs` in Playwright's Chromium 161 on macOS arm64
against the mock site (site on `127.0.0.1`, content network on `localhost`). "Extension"
is a request from the downloads page; "page" is the same request relayed through the
source page (`src/content/relay.js`, `src/app/page-fetch.mjs`).

| Server behaviour | Extension context | Page context |
|---|---|---|
| Same site, needs the session cookie (`SameSite=Lax`) | let in; cookie sent, no referrer | let in; cookie and referrer sent |
| Other origin, checks the referrer | **403**: the extension's request has no referrer | let in |
| Other origin, answers the site's origin only | **403** with access to that host (no `Origin` is sent); unreadable without it (`Origin: chrome-extension://…`, refused by CORS) | let in |
| Other origin, open | let in | let in |
| No access to the site at all | open resources only; the session cookie does not travel (401) | not available |

Further measurements:

- **Ladder.** A referrer-checked file on a server exposing no headers was fetched as
  7 ranges into the stage store: the extension asked once, got 403, and every later
  request went through the page. The staged bytes equal the served file (SHA-256). Ten
  requests in all, no preflight.
- **What a page may see of another origin.** Status and `Content-Length`, but not
  `Content-Range` or `ETag` unless the server exposes them. So for a range fetched this
  way the proof is "206 and exactly the asked length", which is weaker than a matching
  `Content-Range`; the file size takes a second request whose body is dropped. `Range`
  alone needs no preflight; `Range` with `If-Range` does, and the mock (like most
  servers) refuses it, so the relay sends no `If-Range` to another origin.
- **Speed**, 24 MiB from a local server into the stage: extension about 170–380 MiB/s,
  page about 140–200 MiB/s (bytes cross a message port as base64, at most four 256 KiB
  pieces ahead of the consumer). Loopback figures: they show the relay is not the
  bottleneck, nothing about real networks.
- **Source page gone.** Navigating the source tab mid-transfer ends the transfer as
  `source-gone` with part of the bytes received; the old document can no longer be asked,
  the new one can; a closed tab cannot.
- **Reach.** The page's own scripts see neither the relay nor a way to message it. The
  relay refuses anything but a GET of an http(s) address with at most a simple `Range`
  (unit-tested with the real script in `test/app/page-fetch.test.mjs`).

Fallback for what neither context is let in to: the transport reports it once as
blocked and does not retry.

Limits: a redirecting download address is refused in both contexts (no redirect is
followed; decided in the request policy). A session cookie for a *third* origin is never
sent. With no site access, the page context needs `activeTab` from a toolbar click, which
automation cannot perform: owner's manual list. A page whose Content-Security-Policy
restricts `connect-src` may stop the relay's request; not measured. The relay needs the
source page to stay open; reopening it is task 5.1.

### Addendum, 2026-12-29: requests are pinned to public addresses

Found by review of the download rule (3.3): whether an address is on the local network
was judged from the host name's literal form, and a name can resolve anywhere. Measured
in the same Chromium, from an extension page with host access, against the fixture
server on the loopback address (`--host-resolver-rules` maps `*.test` there):

| Request | Result | Reached the server |
|---|---|---|
| loopback address, no option | 200 | yes |
| loopback address, `targetAddressSpace: 'public'` | `TypeError: Failed to fetch` | no |
| a `*.test` name, no option | 200 | yes |
| a `*.test` name, `targetAddressSpace: 'public'` | `TypeError: Failed to fetch` | no |

`'local'` and `'private'` are refused for a loopback target as well; `'loopback'` and
`'unknown'` are let through. A `Request` built with an unknown value throws, which is how
support is detected (`extension/src/app/pin.mjs`); where it is absent a pinned request is
not made in the extension's context at all.

Rule now in force (request-policy rule 7): every request made on the word of a page or
playlist that is not itself literally local carries the pin. With the pin removed, the
engine test downloads from the loopback server under a public-looking name; with it, no
request arrives and the job waits. A site on a private network under an ordinary domain
name therefore downloads only through its own open page, where the browser applies that
page's limits. Not established: the first Chrome version with the option, and how the
failure can be told apart from an ordinary network failure (the user sees "network").

## G-stage — pass, 2026-12-29

Measured by `test/e2e/stage.e2e.mjs` in Playwright's Chromium 161 on macOS arm64, with
the unpacked extension and its real private file system and extension storage. The same
store passes `test/app/stage-store.test.mjs` against an in-memory file system; that
proves the logic only.

| Question | Result |
|---|---|
| Write speed, 1 MiB parts in 64 KiB chunks | 40 MiB in about 0.25–0.27 s (about 150 MiB/s) on this machine |
| What an open write looks like on disk | the asked-for name exists empty, with a `<name>.crswap` beside it; bytes reach the name only at close |
| After the page is closed mid-write | the swap file is gone; the empty name and a part written after the last checkpoint remain. Reconciling removed both |
| A part cut short or deleted behind the store's back | dropped from the count on reconcile (its size no longer matches the checkpoint) and fetched again on the next start |
| Kept parts | read back byte for byte (SHA-256 against the generating function) |
| A writer from an earlier start of the job | refused as `stale` |
| Browser closed and started again, same profile | same extension id; job record and checkpointed parts present; the job stored as running went back to the queue at the same phase |
| Quota override with `unlimitedStorage` (as shipped) | not applied: 12 MiB stored under a 6 MiB override. The extension is told about 45.7 GiB on this machine; `persisted()` is false |
| Running out of room, on a copy without `unlimitedStorage` | the write is refused; the store reports `quota`, leaves no file for that part, earlier parts stay readable, and writing continues once room returns |
| One engine at a time | a Web Lock held by one extension page cannot be taken by a second; closing the holder frees it |

Consequences for the design: a checkpoint is written every 16 parts and on demand, so
at most that many finished parts are fetched again after a crash. Work is counted only
when the file is closed and the checkpoint names it with the same size.

Limits, not measured or not covered: a part whose bytes change without its size
changing is not noticed by the store (no per-part hash is kept; a resumed job still
compares a freshly fetched part with the staged one before reusing work, see
`core/identity.mjs`). With `unlimitedStorage` the real limit is the disk, and a full
disk was not staged; the refusal path is proved only on the copy without that
permission. Under the override, `navigator.storage.estimate()` disagreed with what was
enforced in both configurations, so an estimate is advice and the write's own failure is
the truth. Memory while staging multi-gigabyte jobs belongs to G-big. Speed is one
machine's figure, not a promise.

## G-mux — pass, 2026-12-29

**Command:** `npm run gate:mux -- --hours 4 --decode` (`test/gates/g-mux/run.mjs`).
**Browser/OS:** Chromium 161.0.8219.4 from Playwright 1.66.1, new headless mode, macOS
(Darwin 24.6.0, arm64). **Context:** an unpacked MV3 extension page with `downloads`,
`unlimitedStorage` and host access to the local fixture server only.
**Library:** mediabunny 1.66.8, vendored unmodified ([ADR 0004](../decisions/0004-container-conversion.md)).

**Fixture (synthetic, generated by the script, not committed):** 14,400.5 s of H.264
1280×720 30 fps plus AAC; MPEG-TS 3,125,775,044 bytes; the same streams as separate
fragmented MP4 video (2,708,451,111 bytes) and audio (233,655,961 bytes).
Each is fetched in 8 MiB ranges into OPFS as parts (373, 323 and 28 parts).

**Procedure:** a dedicated worker reads the parts through synchronous access handles
(at most six open), converts without re-encoding, and writes the output to OPFS.
Saved cases are then handed to `chrome.downloads`, and the file Chrome wrote is
checked with ffprobe and fully decoded with FFmpeg.

| Case | Convert | Peak renderer RSS | Output | Saved file checks |
|---|---|---|---|---|
| TS → MP4, index reserved at the head | 25.7 s | 642 MB | 3,004,430,136 B | saved in 8.7 s; byte count equal; `moov` before `mdat`; 14,400.512 s; 432,000 video frames = source; audio present; full decode 0 errors |
| TS → MP4, index at the end | 28.5 s | 644 MB | 2,941,414,950 B | not saved (layout comparison only) |
| TS → fragmented MP4 | 28.1 s | 610 MB | 2,943,309,086 B | not saved (layout comparison only) |
| Separate video + audio → MP4 | 146.1 s | 744 MB | 2,986,453,382 B | saved in 9.6 s; same checks, all pass |
| TS → audio-only M4A | 10.1 s | 458 MB | 276,189,078 B | saved in 1.1 s; audio only; duration equal; full decode 0 errors |

**Memory scope and scaling:** peak resident size of the largest renderer process of
that profile, sampled every 500 ms with `ps`; it includes the page and its worker,
not the browser or GPU processes. The same run on a 10-minute fixture (0.13 GB) peaked
at 477–568 MB, so a 24× longer input added roughly 100–200 MB: the sample tables grow
with length, the media bytes do not accumulate. This is one machine and one run per
size, not a bound.

**Found on the way (kept as regression knowledge):**

- Without a read-ahead profile the MPEG-TS reader requests one 188-byte packet per
  read: about 6,000 reads and 1 MB per second. With `prefetchProfile: 'fileSystem'`
  the 3.1 GB input needs about 47,700 reads.
- Two overlapping reads of the same part must share one pending access handle; a
  second `createSyncAccessHandle` on an open file is refused.
- The reserved index space over-estimates: the saved MP4 carries about 63 MB of
  unused `free` space (2 % of the file). Accepted for now.

**Not established:** other machines or Chrome versions; codecs other than H.264 and AAC;
sources with timestamp regressions or discontinuities; the chosen-directory backend;
behavior near the storage quota (51.9 GB was reported available); the minimum Chrome
version. Earlier ad-hoc runs on the same day gave the same figures within 15 %.

### Addendum, 2026-12-29: the product path

The table above was measured with the gate's own page and worker. The extension's own
assembler (`extension/src/app/assemble.mjs`, its worker, `remux.mjs` and
`parts-reader.mjs`, task 3.4) differs in three ways: parts are the stream's own
segments of uneven size rather than 8 MiB blocks, packets are copied by a loop that
counts what the timeline rule leaves out, and the output is written beside the parts
and handed on as a Blob. It was measured in the same Chromium at small size only:
324 transport-stream parts (25.6 MB, 649 s) to MP4 with the saved file checked by
ffprobe and a full decode, plus the five stream shapes of the test fixtures
(`test/e2e/assemble.e2e.mjs`). 2 GB and above and peak memory in the product path were measured afterwards: see
[G-big](#g-big--pass-for-downloads-needs-user-interaction-for-a-chosen-folder-2026-12-29).

## G-big — pass for Downloads, needs-user-interaction for a chosen folder, 2026-12-29

**Command:** `npm run gate:big -- --hours 1,2,4 --decode --directory-code` (`test/gates/g-big/run.mjs`).
**Browser/OS:** Chromium 161.0.8219.4 from Playwright 1.66.1, new headless mode, macOS
(Darwin 24.6.0, arm64). **Context:** the extension itself, unpacked, with a manifest copy
that already holds access to the local fixture server and `downloads` (the browser's
permission prompts cannot be pressed by automation). Nothing of the gate's own runs in
the browser: the job is handed to the engine the way the panel does it, and the engine,
staging, the converter worker and the Downloads backend do the rest.

**Fixture (synthetic, generated by the script, not committed):** H.264 1280×720 30 fps
plus AAC as an HLS stream of 6-second MPEG-TS parts, at three lengths.

**What passes was written into the script before the first run:** every length completes
and the file Chrome saved has the receipt's byte count, its index at the head, the
source's duration within 0.5 s, every video frame, audio, and a full decode without
errors; the longest file is larger than 2^31 bytes; the largest renderer's peak resident
size stays under 1,536 MB and, from the shortest to the longest length, grows by less
than a quarter of the bytes the input grew by.

| Length | Input | Fetch | Convert | Save | Saved file | Peak renderer RSS (run 1 / run 2) |
|---|---|---|---|---|---|---|
| 1 h | 600 parts, 768,043,920 B | 4 s | 7 s | 2 s | 746,703,972 B; 3,600.128 s; 108,000 frames | 399 / 639 MB |
| 2 h | 1,200 parts, 1,536,087,840 B | 8 s | 17 s | 4 s | 1,493,318,548 B; 7,200.256 s; 216,000 frames | 402 / 657 MB |
| 4 h | 2,400 parts, 3,072,175,680 B | 17 s | 34 s | 9 s | 2,986,547,718 B; 14,400.512 s; 432,000 frames | 661 / 677 MB |

Times are from run 1, read from the job's state once a second. For every row: receipt bytes equal the bytes on disk; `ftyp`, `moov`, `free`, `mdat` in
that order; audio present; no timeline corrections; one request per part; no error on
any extension page. Run 1 decoded each saved file in full with FFmpeg: 0 errors at all
three lengths. Run 2 repeated the three lengths without the decode: the same byte
counts. The SHA-256 of each saved file is in the report; it differs between the two
runs of the same length while the byte count does not — not looked into (the converter
writes the time of making into the file).

**Memory:** peak resident size of the largest renderer of that profile (the downloads
page with its converter worker), sampled every 500 ms with `ps`. Across two runs the
peak lay between 399 and 677 MB, and the spread between two runs of the same length
(240 MB at 1 h) is as large as the difference between 1 h and 4 h in one run (262 MB in
run 1, 38 MB in run 2). So the input growing by 2,197 MB did not show up as memory;
what the figures do not show is a ceiling. Other processes of the profile peaked, in run 1, at
205 MB (browser), 100 MB (GPU), 42 MB (network) and 27 MB (storage).

**The chosen-folder writer at size (not a gate pass):** the same code that writes into
a folder the user chose was given a 2,684,354,560-byte file and a directory in the
browser's private file system. 15.8 s; the written file has the same size; 64 windows of
1 MiB spread over it are equal to the source; one entry in the directory; renderer peak
148 MB. This shows the writer does not hold the file in memory. It is not a save into a
chosen folder: the picker, the permission and a real disk are on the owner's list with
G-dir.

**Not established:** a chosen folder at any size; Google Chrome and other machines;
lengths above 4 h and the size at which it stops working (no upper limit was looked
for, so none is announced); a slow or failing network at this size (the fixture server
is local); separate video and audio tracks at this size through the product (measured
with the gate's own page in G-mux only); memory while several large jobs run at once.

## G-dir — needs-user-interaction, 2026-12-29

Question: can an extension page let the user choose a folder, keep access to it, save
a finished file there, and recover when access is gone? Measured in Playwright's
Chromium 161 on macOS arm64 by `test/e2e/destinations.e2e.mjs` and
`test/e2e/download.e2e.mjs`; the permission questions cannot be pressed by automation,
so the result is not a pass.

Measured:

- `showDirectoryPicker` and `showSaveFilePicker` exist on the extension's page. The
  picker window itself was not opened: nothing in automation can operate it.
- A real folder of the machine handed to the page by a drop (CDP
  `Input.dispatchDragEvent`) arrives as a `FileSystemDirectoryHandle` with read access
  `granted` and write access `prompt`.
- `requestPermission({ mode: 'readwrite' })` after a click shows a question that stays
  open; a write attempted meanwhile does not proceed. Playwright's `grantPermissions`,
  CDP `Browser.grantPermissions` and `Browser.setPermission` know no file-system write
  permission, and `navigator.permissions.query` rejects the name.
- The handle is stored in IndexedDB and is the same entry when read back. After a full
  browser restart it is still there by name, with read and write both `prompt`.
- Product behaviour at that boundary: a job bound for the folder waits with
  `permission: folder`, keeps its downloaded parts, writes nothing to the folder and
  saves nothing to Downloads instead; the same after the restart; with the folder
  forgotten it waits with `target: folder-forgotten`. No path is stored anywhere, only
  a reference and the folder's own name.
- The writing code itself (pieces of 4 MiB, size check after close, next free name,
  nothing left after a stop) was run in Chromium against the origin-private file
  system: 9 MiB written with the same SHA-256. This shows the calls behave as written;
  it is not a save into a chosen folder.

Not measured, on the owner's manual list (待站長確認): choosing a folder in the picker;
answering the write question and a file arriving in the folder; "Allow access" after a
restart; a folder renamed, removed or on an unplugged drive.

Decision: the default destination is Chrome's Downloads (measured end to end, files
read back from disk). The chosen folder is offered, and stays an explicitly unverified
capability until the manual list is run. It never falls back to Downloads on its own.
