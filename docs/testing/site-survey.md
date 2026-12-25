# Manual site survey for page detection

Status: manual procedure, first run 2026-12-25. This is exploratory evidence for
VID-06, VID-03 and INFO-01/02 at the **prototype-tested** level. It is not a CI
dependency, not installed-extension coverage and not a support claim for any site.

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
