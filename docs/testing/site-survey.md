# Manual site survey for page detection

Status: two recorded runs. The first (2026-12-25) used a page probe and is
**prototype-tested** evidence for VID-06, VID-03 and INFO-01/02. The second
(2026-12-29) loaded the extension itself in Playwright's Chromium, and is the record
release gate R7 asks for. Neither is a CI dependency or a support claim for any site:
a page that worked on the day may not work tomorrow.

## Rules

- Use public demo pages or openly licensed media. Do not sign in, bypass access
  control or download the media; the probe reads the DOM and small manifests only.
- Record hosts and paths without query strings. Commit no cookies, tokens or media.
- Record what was observed, including failures of the harness itself.

## Checklist per page

| Item | Question | Requirement |
|---|---|---|
| S1 | Is every visible `<video>` found, including shadow trees? | VID-06 |
| S2 | Is the source kind right: HTTP file, MediaSource, stream, protected, empty? | VID-03 |
| S3 | Is the real manifest or file linked to the element, and by which evidence? | VID-06, VID-04 |
| S4 | Is the manifest recognized by content, whatever its name or MIME label? | VID-06 |
| S5 | Which details are known (resolution, frame rate, codecs, duration) and from where? | INFO-01 |
| S6 | Is there a size estimate, and on what basis? | INFO-02 |
| S7 | Are layouts without an adapter named as unsupported? | VID-03 |
| S8 | Is anything listed before playback starts? | VID-06 |
| S9 | Do frames or page policy hide the video from a page script? | VID-01 |

## Procedure

1. Open the page in Chrome, start playback when the player needs it.
2. Evaluate `experiments/page-probe/probe.js` in the page and run
   `await window.__gdProbe.collect()`. Compare a hash of the injected text with the file.
3. Where page policy blocks evaluation, record that and fall back to a plain DOM query.
4. Fill in one row below. Unknown stays unknown.

## Run of 2026-12-25

Chrome on macOS, driven through a browser-automation extension from a normal
profile; probe injected as a page script, hash checked on the first page. Three
unresolved pages were retried once in a second local Chrome with a plain query.

| Page type | Result | Notes |
|---|---|---|
| hls.js demo, MediaSource + HLS master | Detected | Blob `src`; master found from an observed response (S3). Served as `audio/mpegurl`, recognized by content (S4). Five variants 184p–1080p with codecs, no FRAME-RATE declared (S5). 64 segments, 634.6 s, clear TS; estimate from declared bitrate (S6). |
| Tutorial page, plain MP4 with `<source>` children | Detected | Two elements, 320×176, 10 s. Size unknown: no timing size was exposed, so a HEAD/Range probe is needed (S6). Evidence was mislabelled `element-src`; fixed with a test. |
| Media wiki file page | Not resolved | Two `<video>` elements with no `src` and no `<source>` before interaction (S8). A scripted play attempt in a second run made the evaluation time out; no conclusion. |
| DASH reference player | Detected, unsupported | After pressing Load: Blob `src`, 3840×2160, 634.6 s, `.mpd` recognized by content. The probe first reported it as a candidate; it now reports `unsupported: dash` (S7), fixed with a test. |
| Archive item page, MP4 | Harness blocked | Content Security Policy refused string evaluation. A plain query found no `<video>` in the light DOM although an MP4 was loading. A second run with shadow traversal found it inside an open shadow tree among 19 shadow roots, with an HTTP MP4 source (S1). Details were not yet loaded. |
| Video platform embed page A | Not resolved | One `<video>` with empty source after a click, and again after a scripted play in a second run; playback did not start under automation and no media request appeared. No conclusion. |
| Video platform embed page B | Partly detected | Blob `src`, 1280×720, 596 s. Network showed HLS playlists with `.mp4`/`.m4s` segments, which suggests fMP4 with separate tracks: outside the first adapter. Checked by a plain query only, so manifests were not parsed. |
| Tutorial page with a third-party player iframe | Not visible | No `<video>` in the top document; a page script cannot enter the cross-origin frame (S9). |

## What this run changes

- Observed-response evidence is necessary: only one of eight pages declared its
  source in a way the element alone revealed.
- A page-level list needs a "needs playback" state; two pages exposed nothing first.
- Open shadow trees must be traversed; one mainstream player page keeps its
  `<video>` there.
- Frame rate was unknown everywhere; INFO-01 must treat it as commonly unknown.
- Cross-origin frames, closed shadow trees and strict page policies cannot be
  judged with a page script. They need the installed extension (gates G01, E02, E20).
- Three probe defects were found; two are fixed with tests, the frame-list filter
  was corrected without a test because it is browser-only code.

Not tested: downloading from any of these pages, sign-in walls, advertisements,
live streams, DRM players, mobile layouts and any browser other than Chrome.

## Run of 2026-12-29, installed extension

`node test/survey/run.mjs --out <report.json>` — the unpacked extension in Playwright's
bundled Chromium (Chrome for Testing 161, headless, macOS arm64), one fresh profile
per page. The script opens the page, starts playback where the page needs it, reads
what the panel lists, and — only for media published for testing or under an open
licence, and only when the estimate is under 400 MB — presses Download at the lowest
quality offered, waits for the saved file, checks it with FFprobe and a full decode,
and deletes it. Nothing downloaded is kept. No sign-in, no cookies, no changes to how
the browser identifies itself; where a page did not play under automation, that is
the recorded result.

Access was granted to all sites and the Downloads permission was given by patching the
test copy of the manifest, because the browser's own permission prompts cannot be
answered by automation. The prompts themselves are on the owner's manual list.

| Page | Listed | Download | Saved file |
|---|---|---|---|
| hls.js demo (HLS master, TS) | 1 ready; 1920×1080, 10:34; five qualities; 131–650 MB from a probe | 184p, 64 parts, 2.5 s | 20,984,234 B = receipt; H.264 320×184, 19,039 frames; AAC; 634.6 s; decode 0 errors |
| Vendor HLS example page (master, fMP4 byte ranges, alternate audio, key-frame playlists) | 1 ready; 1920×1080, 30:00; five qualities; about 392 MB from the playlist | 234p, 8 parts, 2.9 s | 60,399,247 B = receipt; H.264 416×234, 53,946 frames; AAC; 1,800 s; decode 0 errors |
| DASH reference player (numbered template, separate audio) | 1 ready after Load; 3840×2160, 30 fps, 10:34; eight qualities; 348 MB–1 GB | 180p, 320 parts, 2.8 s | 38,023,404 B = receipt; H.264 320×180, 19,037 frames; AAC; 634.6 s; decode 0 errors |
| Standards-body demo page, MP4 on another origin | 1 ready; 854×480, 0:52; about 4.2 MB from the header | whole file, 0.3 s | 4,372,373 B = the size the server states; decode 0 errors |
| Documentation page with players in cross-origin frames | 3 ready (two MP4 files on an archive, one WebM); sizes from headers | 426×240 MP4, six ranges, 130 s | 47,065,346 B = the size the server states; 653.8 s; decode 0 errors |
| Tutorial page, MP4 with `<source>` children | 3 listed: 2 ready (320×176, 0:10, about 770 KB), 1 unsupported ("points outside the web": a `data:` source) | whole file, 0.3 s | 788,493 B = the size the server states; decode 0 errors |
| Media wiki file page (DASH, VP9 + Opus) | after pressing the player: 1 ready (1920×1080, 60 fps, three qualities), 2 idle elements "press play" | 240p, 320 parts, 9.4 s | 41,495,229 B = receipt; VP9 426×240, 38,074 frames; Opus; 634.6 s; decode 0 errors |
| Archive item page (MP4 in an open shadow tree, served through a redirect) | 1 ready; about 59 MB from the header | eight ranges, 169 s | 61,878,609 B = the size the server states; 596.5 s; decode 0 errors |
| MP4 opened directly in a tab | 1 ready | whole file, 0.3 s | 4,372,373 B; decode 0 errors |
| Player vendor's home page (HLS, master and qualities on different hosts) | 1 ready; 3840×2160, 0:35; six qualities; 143–167 MB | not attempted: not media published for testing | — |
| Second player demo page | 1 listed, "press play": nothing was loaded; the script did not pick a stream in the demo's catalogue | — | — |
| Video platform embed A | 1 unsupported: "protected by DRM". The element reported no media keys and never played in this browser, so the reason comes from a manifest that declares protection. Not checked by other means | not attempted | — |
| Video platform embed B | 1 listed, "press play": the play control was not found by the script and nothing loaded. No conclusion about the page; this platform's protected addressing is outside the project in any case | not attempted | — |

Nine pages ended with a saved, decoded file; one more was listed as ready and left
alone; three ended as "press play" or unsupported, with the reason above. Extension
error log: empty on every page.

The table is the last full run of the day, made after every fix below was in.

### Faults this run found, each fixed with a test first

Found over several runs on the same day.

| Seen on | Fault | Fix |
|---|---|---|
| Vendor HLS example | The key-frame playlist was offered as a quality and an alternate audio rendition was chosen | Key-frame playlists are a master's children and are refused by name if opened; the default rendition is used (`test/core/hls.test.mjs`, `test/core/observed.test.mjs`) |
| Standards-body demo | "Could not be read from here": a file on another origin that the element itself was playing did not count as loaded | What an element has itself loaded counts as seen, on the page's word, without the session (`test/app/describe.test.mjs`, `test/app/observer.test.mjs`, `test/e2e/panel.e2e.mjs`) |
| Archive files (documentation page, archive item) | The files are served through a redirect, which the extension refused | Redirects are followed by the extension itself, one checked step at a time (ADR 0006; `test/core/request-policy.test.mjs`, `test/app/own-requests.test.mjs`, `test/e2e/boundary.e2e.mjs`) |
| DASH reference, media wiki | Downloads failed at once as "too large": the manifest is sent compressed and its announced length is the compressed one | A compressed answer is not measured against its announced length; the size limit still holds (`test/app/transport.test.mjs`) |
| Player vendor's home page | "Ambiguous", then "could not be read": the master signs its qualities' addresses anew on each fetch, on another host | Qualities are grouped with their master by address without the query; describing a playlist may read what it names on other origins without the session (`test/core/observed.test.mjs`, `test/core/request-policy.test.mjs`, `test/app/describe.test.mjs`) |
| Media wiki | The stream was listed under two idle elements and not under the one playing it: the player starts its element twice | A playlist fetched during an abandoned start is taken when its length is the length now playing; idle elements do not take what a playing one was matched with (`test/core/observed.test.mjs`, `test/e2e/observe.e2e.mjs`) |
| Any page, before a site is allowed | The browser logged a warning for a listener that could hear nothing | The listener is set once some site is allowed (`test/app/own-requests.test.mjs`; the browser suite's "no errors" checks) |

### Seen and not explained

- In one earlier full run the first page's download stayed in "assembling" for 1,031
  seconds, and the script's own calls into the page were slow at the time; every other
  run of the same page finished in 2–7 seconds. Not reproduced, cause unknown.
- In one earlier run the vendor HLS example was listed as a choice between two sources
  instead of one. It was not seen again after the fixes above, which touch the same
  grouping; that it was the same fault is a guess.
- The two archive downloads took 130–170 seconds for 45–60 MB. Whether that is the
  host or the extension was not measured: no comparison download was made.

Not covered by this run: sign-in walls, advertisements, live streams, pages on mobile
layouts, any browser other than Playwright's Chromium, Chrome's permission prompts,
the toolbar button, and saving to a chosen folder.
