import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { tsStreams } from '../../extension/src/core/ts-probe.mjs';
import { hasFfmpeg, mediaFixtures } from '../helpers/media-fixtures.mjs';

// One 188-byte transport packet carrying the start of a table.
function packet(pid, table, { adaptation = 0 } = {}) {
  const bytes = new Uint8Array(188).fill(0xff);
  bytes[0] = 0x47;
  bytes[1] = 0x40 | (pid >> 8); // a table starts in this packet
  bytes[2] = pid & 0xff;
  bytes[3] = (adaptation ? 0x30 : 0x10);
  let at = 4;
  if (adaptation) { bytes[at] = adaptation; bytes.fill(0, at + 1, at + 1 + adaptation); at += 1 + adaptation; }
  bytes[at] = 0; // the table follows at once
  bytes.set(table, at + 1);
  return bytes;
}
const section = (id, body) => { const length = body.length + 4; return Uint8Array.from([id, 0xb0 | (length >> 8), length & 0xff, ...body, 0, 0, 0, 0]); };
const patTable = (pmtPid) => section(0, [0, 1, 0xc1, 0, 0, 0, 1, 0xe0 | (pmtPid >> 8), pmtPid & 0xff]);
const pmtTable = (streams, { programInfo = [] } = {}) => section(2, [0, 1, 0xc1, 0, 0, 0xe1, 0, 0xf0 | (programInfo.length >> 8), programInfo.length & 0xff, ...programInfo,
  ...streams.flatMap(([type, pid, info = []]) => [type, 0xe0 | (pid >> 8), pid & 0xff, 0xf0 | (info.length >> 8), info.length & 0xff, ...info])]);
const pat = (pmtPid) => packet(0, patTable(pmtPid));
let pmtPid = 0x100;
const pmt = (streams, options) => packet(pmtPid, pmtTable(streams, options));
const filler = () => { const bytes = new Uint8Array(188).fill(0xff); bytes[0] = 0x47; bytes[1] = 0x1f; bytes[2] = 0xff; bytes[3] = 0x10; return bytes; };
const stream = (...packets) => Uint8Array.from(packets.flatMap((item) => [...item]));

test('a transport stream says which kinds of stream it carries, whether or not they can be read here', () => {
  assert.deepEqual(tsStreams(stream(pat(0x100), filler(), pmt([[0x1b, 0x101], [0x0f, 0x102]]))), { video: [0x1b], audio: [0x0f] });
  pmtPid = 0x1000;
  assert.deepEqual(tsStreams(stream(filler(), pat(0x1000), pmt([[0x02, 0x101], [0x03, 0x102]]))).video, [0x02], 'MPEG-2 picture');
  pmtPid = 0x100;
  assert.deepEqual(tsStreams(stream(pat(0x100), pmt([[0x0f, 0x102]]))), { video: [], audio: [0x0f] }, 'sound only');
  assert.deepEqual(tsStreams(stream(pat(0x100), pmt([[0x24, 0x101, [5, 4, 72, 69, 86, 67]], [0x81, 0x102]], { programInfo: [5, 2, 1, 2] }))), { video: [0x24], audio: [0x81] }, 'descriptors are stepped over');
  assert.deepEqual(tsStreams(stream(packet(0, patTable(0x100), { adaptation: 7 }), packet(0x100, pmtTable([[0x1b, 0x101]]), { adaptation: 3 }))), { video: [0x1b], audio: [] }, 'tables behind an adaptation field');
});

test('what is not a transport stream, or shows no program table in the bytes given, gives no answer rather than a guess', () => {
  assert.equal(tsStreams(new Uint8Array(0)), null);
  assert.equal(tsStreams(Uint8Array.from({ length: 4000 }, (_, i) => i & 255)), null);
  assert.equal(tsStreams(stream(filler(), filler(), filler())), null, 'no table yet');
  assert.equal(tsStreams(stream(pat(0x100), filler())), null, 'the program table has not come');
  const cut = stream(pat(0x100), pmt([[0x1b, 0x101]])).subarray(0, 188 + 20);
  assert.equal(tsStreams(cut), null, 'a table cut off is not read');
  // A length field that points past the packet is not followed.
  const lying = pmtTable([[0x1b, 0x101]]); lying[2] = 0xff;
  assert.equal(tsStreams(stream(pat(0x100), packet(0x100, lying))), null);
});

test('real transport streams made by FFmpeg are read the same way', { skip: hasFfmpeg() ? false : 'needs ffmpeg' }, () => {
  const fx = mediaFixtures();
  const head = (dir, pattern) => new Uint8Array(fs.readFileSync(path.join(fx.root, dir, fs.readdirSync(path.join(fx.root, dir)).filter((name) => pattern.test(name)).sort()[0])).subarray(0, 200000));
  assert.deepEqual(tsStreams(head('hls-ts', /^seg-\d+\.ts$/)), { video: [0x1b], audio: [0x0f] });
  assert.deepEqual(tsStreams(head('other', /\.ts$/)).video, [0x02]);
});
