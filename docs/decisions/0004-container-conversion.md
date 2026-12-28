# ADR 0004: Container conversion in a worker with mediabunny

Status: accepted, 2026-12-29, on the [G-mux measurement](../implementation/capability-evidence.md).

## Context

Most HLS is MPEG-TS, DASH and newer HLS deliver video and audio separately, and the
owner's priorities require that a finished download is a file any player opens
(MP4 with its index at the head) without the user converting anything. Until now
the experiments used a local FFmpeg, which an extension does not have.

## Decision

Convert containers without re-encoding, inside a dedicated worker of the downloads
page, using [mediabunny](../../extension/vendor/mediabunny/VENDOR.md) 1.66.8 (MPL-2.0),
vendored unmodified with its hash recorded and checked by the package check.

- Input is read from OPFS parts through synchronous access handles with read-ahead;
  output is written to an OPFS file, then exported by the destination backend.
- Default layout: MP4 with the index reserved at the head. Fragmented MP4 is the
  fallback when a reservation cannot be estimated.
- One input uses the library's conversion; separate tracks are copied packet by
  packet into one output. Audio-only output is M4A.
- Re-encoding is out of scope here and has its own gate (G-transcode).

## Alternatives

| Option | Why not |
|---|---|
| FFmpeg compiled to WebAssembly | Tens of megabytes to ship, a 32-bit memory ceiling that needs special file mounting for multi-gigabyte inputs, and LGPL/GPL obligations that depend on the exact build. Not measured, because the first candidate passed with margin. |
| A TS-to-fragmented-MP4 transmuxer only | Covers TS but not separate-track merging or a flat MP4 with a head index. Not measured. |
| Save `.ts` and separate files | Leaves conversion to the user; rejected by the owner's priorities. |
| A native helper application | Second install and a different trust model; kept only as a last resort. |

Only mediabunny was measured. The others were set aside on their documented
properties; if mediabunny stops being viable they are the candidates to measure.

## Consequences

- MPL-2.0 is file-level copyleft: the vendored file stays unmodified, or changes to
  it are published under MPL-2.0. The rest of the repository remains MIT.
- The extension gains about 0.77 MB. No code is fetched at runtime.
- Conversion needs free space for the staged parts plus the output at the same time.
- Encrypted, live and discontinuous sources are still refused before download.

## Amendment, 2026-12-29 (task 3.4)

- All conversion uses one packet-copy loop of our own (`extension/src/app/remux.mjs`)
  instead of the library's conversion call for single inputs. Measured in Node on a
  40-minute input the two take the same time, and our loop can count the packets it
  leaves out, which ASM-01 requires.
- A packet that would run the timeline backwards is left out and counted; nothing is
  shifted, so picture and sound cannot drift apart.
- When the room reserved for the index proves too small, the output is written again
  as fragmented MP4 rather than failing.
- A single fragmented-MP4 track whose rewrapping fails is delivered as its parts in
  order, and the report says so. A transport stream is never delivered unconverted:
  it fails with the reason.
- A plain file is not converted at all: its ranges are handed over in order.
