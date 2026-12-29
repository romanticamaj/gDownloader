// What an MPEG transport stream says it carries, read from its own tables (PAT, then PMT).
// Used to tell "this stream has a picture we cannot convert" from "this stream is sound
// only": the converter simply does not list a stream it cannot read. Pure, bounded, and it
// answers null rather than guess when the bytes are not a transport stream or the tables
// are not in the part it was given.

const PACKET = 188;
const MAX_PACKETS = 20000;
// Stream types that are a picture: MPEG-1/2, MPEG-4 Visual, H.264, HEVC, VVC, AVS, Dirac, VC-1.
const VIDEO = new Set([0x01, 0x02, 0x10, 0x1b, 0x24, 0x33, 0x42, 0xd1, 0xea]);
// Sound: MPEG-1/2 audio, AAC (ADTS, LATM), AC-3, E-AC-3, DTS families as broadcasters number them.
const AUDIO = new Set([0x03, 0x04, 0x0f, 0x11, 0x81, 0x82, 0x83, 0x84, 0x85, 0x86, 0x87]);

/** The table that starts in this packet, as a view of its bytes within the packet; null when none starts or it is cut off. */
function tableIn(bytes, at) {
  if ((bytes[at + 1] & 0x40) === 0) return null; // no table starts here
  const control = (bytes[at + 3] >> 4) & 3;
  if ((control & 1) === 0) return null; // no payload
  let start = at + 4;
  if (control & 2) start += 1 + bytes[start];
  if (start >= at + PACKET) return null;
  start += 1 + bytes[start]; // pointer field
  if (start + 3 > at + PACKET) return null;
  const length = ((bytes[start + 1] & 0x0f) << 8) | bytes[start + 2];
  const end = start + 3 + length;
  // A table that runs past its packet continues in later ones; program tables this long are not followed.
  if (length < 9 || end > at + PACKET) return null;
  return { id: bytes[start], body: start + 8, end: end - 4 };
}

/** bytes: the start of the stream. Returns { video: [stream types], audio: [stream types] } or null. */
export function tsStreams(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.length < PACKET) return null;
  // Find where packets start: three sync bytes in a row at one offset.
  let origin = -1;
  for (let offset = 0; offset < PACKET && offset + 2 * PACKET < bytes.length + PACKET; offset += 1) {
    if (bytes[offset] === 0x47 && (offset + PACKET >= bytes.length || bytes[offset + PACKET] === 0x47) && (offset + 2 * PACKET >= bytes.length || bytes[offset + 2 * PACKET] === 0x47)) { origin = offset; break; }
  }
  if (origin < 0) return null;
  let pmtPid = null;
  for (let at = origin, seen = 0; at + PACKET <= bytes.length && seen < MAX_PACKETS; at += PACKET, seen += 1) {
    if (bytes[at] !== 0x47) return null;
    const pid = ((bytes[at + 1] & 0x1f) << 8) | bytes[at + 2];
    if (pid !== 0 && pid !== pmtPid) continue;
    const table = tableIn(bytes, at);
    if (!table) continue;
    if (pid === 0 && table.id === 0) {
      // Program association: the first real program (number 0 is the network table).
      for (let entry = table.body; entry + 4 <= table.end; entry += 4) {
        const program = (bytes[entry] << 8) | bytes[entry + 1];
        if (program !== 0) { pmtPid = ((bytes[entry + 2] & 0x1f) << 8) | bytes[entry + 3]; break; }
      }
    } else if (pid === pmtPid && table.id === 2) {
      const infoLength = ((bytes[table.body + 2] & 0x0f) << 8) | bytes[table.body + 3];
      const found = { video: [], audio: [] };
      for (let entry = table.body + 4 + infoLength; entry + 5 <= table.end; ) {
        const type = bytes[entry];
        if (VIDEO.has(type)) found.video.push(type); else if (AUDIO.has(type)) found.audio.push(type);
        entry += 5 + (((bytes[entry + 3] & 0x0f) << 8) | bytes[entry + 4]);
      }
      return found;
    }
  }
  return null;
}
