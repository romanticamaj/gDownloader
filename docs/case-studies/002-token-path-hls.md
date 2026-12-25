# Case 002: a four-hour HLS download with the token in the path

This public case is sanitized. No source website, account, media title, signed URL,
media identifier or downloaded content is included. Date: 2026-12-24/25.

## Observations

- The `<video>` element's `src` was a MediaSource Blob URL, while a child `<source>`
  declared the real media playlist with an HLS MIME type.
- The playlist was a single media playlist named `index.m3u8` with no master, so it
  declared no resolution, frame rate, codecs or bitrate. The prototype's Console UI
  would not have found it: it looks for `playlist`/`master` names and a `data-video-id`.
- The signature was a path directory directly above the playlist and its segments.
- Unlike case 001, a plain HTTP client outside the browser could read the playlist
  and segments. No general conclusion about access control follows from either case.

## Route and evidence

The prototype core ran under Node with a disk adapter, not in a browser. A 60-segment
sample was stopped and resumed first; then the whole playlist was downloaded, merged
and decoded from start to end.

| Measure | Observed result |
|---|---|
| Segments | 7,171 / 7,171 at concurrency 3, about 15 minutes |
| Disk parts | 299 |
| Total TS bytes | 1,591,000,384 |
| Final MP4 bytes | 1,513,635,219 |
| Duration | 14,341.2 seconds, matching the playlist |
| Tracks | H.264 1280×720 and AAC |
| Full decode | No errors |
| Muxer timestamp warnings | 768 audio corrections of about one millisecond |
| Peak temporary disk | About 3.1 GB (parts plus output) |

Memory was not measured. Playback was not reviewed by a person.

## Defects found and fixed in the prototype

1. **Resume lost after a signature change.** The fingerprint kept the last two path
   components of each segment, which included the signature directory. A refreshed
   URL produced a new folder and a full re-download. The fingerprint now uses the
   path below the playlist's directory, and a changed source URL must pass a
   one-segment byte comparison against committed data before reuse.
2. **Merge exceeded the open-file limit.** FFmpeg's concat protocol opened all 299
   parts at once and failed under a 256-file limit. The helper now streams parts in
   order through a pipe. Re-merging the real parts under that limit gave the same
   byte count and duration as the first output.

## Not fixed, recorded as requirements

- Size estimated from the first two minutes was 1.2 GB; the transfer was 1.59 GB.
- A fixed window of three waits for its slowest segment. A sliding window may be
  faster; this was not measured.
- Raw muxer warnings are unreadable at this volume.

## Product requirements derived from this case

- VID-06: list page videos automatically, use `<source>` declarations, recognize
  manifests by content.
- INFO-01/02: media details with provenance; sampled, labelled size and space estimates.
- QUEUE-03: a downloads page with history.
- RESUME-02 and IDENTITY-01: guided reacquisition and signature-position-independent
  identity with a content proof.
- ASM-01: streamed assembly and summarized timestamp corrections.

See the [experience spec](../specs/video-download-experience.md) and tests E20–E24 in
the [acceptance matrix](../testing/video-download-acceptance.md).
