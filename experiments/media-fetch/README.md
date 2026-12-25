# Media fetch reference experiment

Node-only reference code for the next adapters on the [roadmap](../../docs/roadmap.md):
direct HTTP files, HLS with fMP4 segments and a separate audio rendition, and a DASH
subset. It is not the extension and uses Node file APIs, not browser storage.

- `plan.js`: pure parsers. `selectHls` picks a variant and its audio rendition,
  `hlsTrack` and `dashTracks` turn a manifest into ordered resource URLs, or fail
  with a named reason (`encrypted`, `protected`, `live`, `byterange`, `segment-base`,
  `discontinuity`, `multi-period`, `multiple-init`).
- `download.js`: `resolve` classifies a URL by the first bytes of its body;
  `downloadTrack` writes init + segments in order with a checkpoint and an identity
  probe on resume; `downloadFile` resumes one file only on a verified 206 for the
  stored validator; `mux` stream-copies tracks into MP4 with local FFmpeg.
- `cli.js`: `node experiments/media-fetch/cli.js <url> <dir> [--max-height N] [--max-segments N]`.

```sh
node --test experiments/*/*.test.cjs
```

Limits: segments are held in memory one window at a time; no byte-range layouts;
DASH supports one static period with SegmentTemplate only; one video and one audio
track, no subtitles; no request headers, cookies or session context; identity on
resume is segment names plus one compared resource. Use it only on media you are
allowed to download.
