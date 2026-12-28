import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createPartsReader } from '../../extension/src/app/parts-reader.mjs';

// 320 parts of uneven size, like the segments of a long stream.
function parts(count = 320) {
  const list = Array.from({ length: count }, (_, i) => { const bytes = new Uint8Array(500 + ((i * 37) % 300)); for (let k = 0; k < bytes.length; k += 1) bytes[k] = (i * 13 + k * 7) & 255; return bytes; });
  const whole = new Uint8Array(list.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of list) { whole.set(part, at); at += part.length; }
  const state = { open: 0, most: 0, opened: 0, closed: 0 };
  const open = async (index) => {
    // Counted from the moment of asking: a part being opened already holds a file.
    state.opened += 1;
    state.open += 1; state.most = Math.max(state.most, state.open);
    await new Promise((resolve) => setTimeout(resolve, 1));
    return { read(target, { at: from }) { target.set(list[index].subarray(from, from + target.length)); return target.length; }, close() { state.open -= 1; state.closed += 1; } };
  };
  return { sizes: list.map((part) => part.length), whole, state, open };
}

test('many parts read as one file, with only a few open at any moment', async () => {
  const p = parts();
  const reader = createPartsReader({ sizes: p.sizes, open: p.open, maxOpen: 6 });
  assert.equal(reader.size, p.whole.length);
  const spans = [[0, 10], [490, 1300], [p.whole.length - 5, p.whole.length], [100000, 104000], [0, 0], [799, 801]];
  for (let i = 0; i < 300; i += 1) { const start = (i * 7919) % (p.whole.length - 5000); spans.push([start, start + 1 + ((i * 131) % 4000)]); }
  for (const [start, end] of spans) assert.deepEqual(await reader.read(start, end), p.whole.subarray(start, end), `${start}-${end}`);
  // The whole thing front to back, as a converter reads it.
  for (let start = 0; start < p.whole.length; start += 65536) assert.deepEqual(await reader.read(start, Math.min(p.whole.length, start + 65536)), p.whole.subarray(start, start + 65536));
  assert.ok(p.state.most <= 6, `at most six open, saw ${p.state.most}`);
  await reader.close();
  assert.equal(p.state.open, 0, 'everything opened was closed');
});

test('two reads of the same part at the same moment open it once', async () => {
  const p = parts(8);
  const reader = createPartsReader({ sizes: p.sizes, open: p.open, maxOpen: 6 });
  const [a, b, c] = await Promise.all([reader.read(10, 20), reader.read(30, 40), reader.read(15, 35)]);
  assert.deepEqual([a, b, c], [p.whole.subarray(10, 20), p.whole.subarray(30, 40), p.whole.subarray(15, 35)]);
  assert.equal(p.state.opened, 1);
  await reader.close();
});

test('a read past the end, or backwards, is refused rather than padded', async () => {
  const p = parts(4);
  const reader = createPartsReader({ sizes: p.sizes, open: p.open });
  await assert.rejects(() => reader.read(0, p.whole.length + 1), /range/);
  await assert.rejects(() => reader.read(50, 40), /range/);
  await reader.close();
});
