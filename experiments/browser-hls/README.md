# Browser HLS reference experiment

This is the preserved research prototype, not the future extension architecture.
It handles completed, clear MPEG-TS HLS VOD and rejects more complex tags/layouts.
It does not support arbitrary Blob URLs, DASH, DRM, fMP4 or separate tracks.

## Files

- `downloader.js`: browser console UI and download core, also exported for Node tests.
- `downloader.test.cjs`: nine regression cases using a local HTTP server and real disk adapter.
- `merge_parts.test.cjs`: merges 300 generated parts under a 256 open-file limit; skipped without FFmpeg.
- `merge_parts.py`: ordered continuous-TS remux helper that streams parts to FFmpeg one at a time; requires Python 3, FFmpeg and FFprobe.

Run from repository root with Node.js 22 or newer:

```sh
node --test experiments/*/*.test.cjs
```

For an authorized compatible source in a standalone browser page, paste
`downloader.js` into that page's Console and use its start button. The directory
picker needs a supported top-level secure context and actual user interaction.
The historical automation environment intercepted that picker; its successful
full run instead used OPFS plus smaller file exports. Do not confuse those routes.

For completed prototype parts and `progress.json` in a local directory:

```sh
python3 experiments/browser-hls/merge_parts.py "/path/to/hls-output"
```

The generated `MERGE.txt` is advisory; use the repository command above. Do not
replace the continuous TS path with concat demuxer without checking timestamps.

Resume identity is the explicit video identity plus the playlist layout below the
playlist's own directory, so a signature directory anywhere above the segments can
change. When the source URL changed, one fresh segment is compared with committed
bytes before anything is reused; different content is rejected and nothing is
modified. Checkpoint folders created before 2026-12-25 used another fingerprint and
are not picked up. Rooted or cross-origin segment URIs still fall back to their last
two path components, so a token there prevents resume.

Original experiment limitations remain visible: detection uses known playlist
names, the UI is temporary, and completed-file checks use size rather than a
cryptographic content hash. The Console UI requires an explicit `data-video-id`
and scopes it to the player origin; pages without this identity are unsupported.
It never infers a resumable media identity from a generic pathname such as `/player`.
Do not promote this script wholesale into production.
