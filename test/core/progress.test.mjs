import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanEstimate, createMeter, describeProgress } from '../../extension/src/core/progress.mjs';

test('speed is what arrived over the last few seconds, and is not stated before there is enough to go on', () => {
  const meter = createMeter({ spanMs: 5000 });
  assert.deepEqual(meter.read(0), { bytesPerSecond: null, unitsPerSecond: null });
  meter.add(0, 0, 0);
  meter.add(400, 400000, 1);
  assert.deepEqual(meter.read(400), { bytesPerSecond: null, unitsPerSecond: null }, 'less than a second of evidence');
  meter.add(2000, 2000000, 4);
  assert.deepEqual(meter.read(2000), { bytesPerSecond: 1000000, unitsPerSecond: 2 });
  meter.add(9000, 2600000, 6);
  // Only what lies inside the window counts: from the sample at 4000 ms on, had there been one; here from 2000.
  assert.deepEqual(meter.read(9000), { bytesPerSecond: Math.round(600000 / 7), unitsPerSecond: 2 / 7 });
  // Nothing for longer than the window: the speed is not a memory of better times.
  assert.deepEqual(meter.read(20000), { bytesPerSecond: 0, unitsPerSecond: 0 });
});

test('a count that goes backwards (a part thrown away, a fresh start) does not become a negative speed', () => {
  const meter = createMeter({ spanMs: 5000 });
  meter.add(0, 5000000, 10);
  meter.add(2000, 7000000, 12);
  meter.add(3000, 1000000, 2);
  assert.deepEqual(meter.read(3000), { bytesPerSecond: null, unitsPerSecond: null }, 'starts measuring again');
  meter.add(5000, 3000000, 4);
  assert.deepEqual(meter.read(5000), { bytesPerSecond: 1000000, unitsPerSecond: 1 });
});

test('what the row shows: parts and bytes only with known totals, time left from bytes when the size is known and from parts when it is not', () => {
  const report = { parts: [0, 1, 2, 5], units: { done: 4, total: 10 }, bytes: 4000000, total: 10000000, kept: 2 };
  assert.deepEqual(describeProgress(report, { bytesPerSecond: 2000000, unitsPerSecond: 1 }),
    { units: { total: 10, done: [0, 1, 2, 5] }, bytes: { done: 4000000, total: 10000000 }, rate: 2000000, etaSeconds: 3, kept: 2, convert: null });
  assert.deepEqual(describeProgress({ ...report, total: null }, { bytesPerSecond: 2000000, unitsPerSecond: 0.5 }).etaSeconds, 12, 'six parts left at half a part a second');
  assert.equal(describeProgress({ ...report, total: null }, { bytesPerSecond: 2000000, unitsPerSecond: null }).etaSeconds, null);
  assert.equal(describeProgress(report, { bytesPerSecond: 0, unitsPerSecond: 0 }).etaSeconds, null, 'stalled: no promise');
  assert.equal(describeProgress(report, { bytesPerSecond: 0, unitsPerSecond: 0 }).rate, 0);
  assert.equal(describeProgress(report, { bytesPerSecond: null, unitsPerSecond: null }).rate, null);
  // A single file has no parts to count.
  assert.deepEqual(describeProgress({ parts: [], units: { done: 0, total: 1 }, bytes: 300, total: 1000, kept: 0 }, { bytesPerSecond: 100, unitsPerSecond: 0 }),
    { units: null, bytes: { done: 300, total: 1000 }, rate: 100, etaSeconds: 7, kept: 0, convert: null });
  // More bytes than the stated size (a size that was only an estimate) is shown without a total rather than above 100 %.
  assert.deepEqual(describeProgress({ ...report, bytes: 12000000 }, { bytesPerSecond: null, unitsPerSecond: null }).bytes, { done: 12000000, total: null });
  assert.equal(describeProgress({ ...report, convert: 0.4 }, null).convert, 0.4);
  assert.equal(describeProgress(null, null), null);
});

test('a size estimate travels with a download only as plain positive numbers, low not above high', () => {
  assert.deepEqual(cleanEstimate({ bytes: 1500, low: 1200, high: 1900, from: 'sampled', extra: '<b>' }), { bytes: 1500, low: 1200, high: 1900 });
  assert.deepEqual(cleanEstimate({ bytes: 1500, low: null, high: null }), { bytes: 1500, low: 1500, high: 1500 }, 'an exact size is a range of one');
  assert.deepEqual(cleanEstimate({ bytes: 1500.7, low: 1200.2, high: 1900.9 }), { bytes: 1501, low: 1200, high: 1901 });
  for (const bad of [null, undefined, 'big', {}, { bytes: -1 }, { bytes: Infinity }, { bytes: '1500' }, { bytes: 1500, low: 2000, high: 1000 }, { bytes: 0 }, { bytes: 2 ** 60 }]) assert.equal(cleanEstimate(bad), null, JSON.stringify(bad));
});
