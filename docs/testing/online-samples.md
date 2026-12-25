# Reference downloader runs against public samples

Status: manual runs on 2026-12-25 and 2026-12-26, **prototype-tested** evidence for
`experiments/media-fetch`. Not a CI dependency and not extension coverage. Sources
are public test streams and openly licensed demo films; outputs were deleted after
checking and nothing downloaded is in the repository.

Environment: macOS, Node 22, FFmpeg present, plain HTTP client without cookies.
"Sample" means only the first segments of each track were fetched on purpose.
Each output was probed for tracks/duration and decoded from start to end.

| Source type | Scope | Result |
|---|---|---|
| Direct MP4 on a tutorial site | Whole file, 788,493 bytes | Saved byte count equals Content-Length; H.264 320×176 25 fps + AAC, 10.0 s; decodes cleanly |
| HLS, muxed MPEG-TS, 5 variants (test CDN) | Sample: 6 segments at 480p | 60.0 s MP4, H.264 848×480 + AAC; decodes cleanly |
| HLS, muxed MPEG-TS (second test stream) | Sample: 3 segments | 30.0 s MP4, 640×360; decodes cleanly |
| HLS, muxed MPEG-TS from a streaming-server demo | Sample: 5 segments | 20.1 s MP4, 784×350 24 fps. The muxer reported 681 timestamp warnings and a full decode printed duplicate-timestamp messages for the audio stream; the TS itself decoded without messages. Playback was not reviewed |
| HLS, fMP4 with separate audio rendition (same server) | Sample: 5 segments per track | Video and audio tracks fetched and muxed: 20.0 s, H.264 + AAC, no warnings; decodes cleanly |
| HLS, fMP4 vendor example with byte ranges and separate audio | 2026-12-25: refused as `byterange`. 2026-12-26: 5 merged range requests per track, which covered the whole 600 s test clip | 70.2 MB MP4, H.264 768×432 30 fps + AC-3; one muxer warning; decodes cleanly |
| DASH, one self-contained file per representation (player demo asset) | Whole files: 7.5 MB video, 1.0 MB audio | Saved byte counts equal Content-Length; 60.0 s MP4, H.264 600×480 25 fps + AAC; decodes cleanly |
| DASH, number template, separate tracks (open film) | Sample: 8 segments per track at ≤480p | 32.1 s MP4, H.264 768×432 30 fps + AAC; decodes cleanly |
| DASH, second vendor sample | Sample: 8 segments per track | 16.0 s MP4, 768×432; one muxer warning; decodes cleanly |
| DASH with content protection (player demo asset) | — | Refused: `protected`; nothing fetched beyond the manifest |
| DASH live simulator | — | Refused: `live` |
| Two other public sample URLs | — | HTTP 403 from the host; no conclusion |

## Reading these results

- Direct files, fMP4 HLS with separate audio, and template DASH work end to end in
  the reference code on at least one public source each.
- No whole long video was downloaded in this run; samples do not prove resume,
  memory or size behavior at scale. Those are covered only by synthetic tests.
- Byte-range layouts were a gap on the first day and work on the second for the two
  samples tried. Merging ranges makes `--max-segments` count requests, not playlist
  segments, so that sample was in fact the whole clip.
- Frame rate came from the manifest in three cases and only from the decoded
  output in the others, matching the site-survey finding that it is often undeclared.
- The duplicate-timestamp case supports ASM-01: corrections need a summary and a
  tested threshold instead of raw muxer output.
- None of this exercised a browser, page session, cookies or the installed extension.
