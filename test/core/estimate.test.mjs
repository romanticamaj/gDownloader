import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeMedia, estimateSize, remainingSeconds, sampleIndexes, spaceCheck } from '../../extension/src/core/estimate.mjs';

test('size comes from the best available evidence and says which', () => {
  assert.deepEqual(estimateSize({ contentLength: 5000 }), { basis: 'content-length', bytes: 5000, low: 5000, high: 5000 });
  assert.deepEqual(estimateSize({ duration: 100, bandwidth: 800000 }), { basis: 'declared-bitrate', bytes: 10000000, low: 10000000, high: 10000000 });
  const sampled = estimateSize({ duration: 100, samples: [{ duration: 4, bytes: 400 }, { duration: 4, bytes: 800 }, { duration: 2, bytes: 300 }] });
  assert.deepEqual(sampled, { basis: 'samples', bytes: 15000, low: 10000, high: 20000 });
  assert.equal(estimateSize({ duration: 100 }), null);
  assert.equal(estimateSize({ bandwidth: 800000 }), null);
  assert.equal(estimateSize(), null);
});

test('samples are spread over the beginning, middle and end within the budget', () => {
  assert.deepEqual(sampleIndexes(7171, 3), [0, 3585, 7170]);
  assert.deepEqual(sampleIndexes(7171, 5), [0, 1793, 3585, 5378, 7170]);
  assert.deepEqual(sampleIndexes(2, 3), [0, 1]);
  assert.deepEqual(sampleIndexes(1, 3), [0]);
  assert.deepEqual(sampleIndexes(0, 3), []);
  assert.deepEqual(sampleIndexes(10, 1), [0]);
});

test('free space covers staging plus the output, and unknowns stay unknown', () => {
  const estimate = { basis: 'samples', bytes: 1000, low: 900, high: 1200 };
  assert.deepEqual(spaceCheck(estimate, 5000), { needed: 2400, available: 5000, enough: true });
  assert.deepEqual(spaceCheck(estimate, 2000), { needed: 2400, available: 2000, enough: false });
  assert.deepEqual(spaceCheck(estimate, null), { needed: 2400, available: null, enough: null });
  assert.deepEqual(spaceCheck(null, 2000), { needed: null, available: 2000, enough: null });
  assert.deepEqual(spaceCheck(estimate, 5000, { copies: 1 }), { needed: 1200, available: 5000, enough: true });
});

test('remaining time needs measured throughput', () => {
  assert.equal(remainingSeconds({ remainingBytes: 1000, samples: [] }), null);
  assert.equal(remainingSeconds({ remainingBytes: null, samples: [{ bytes: 10, seconds: 1 }] }), null);
  assert.equal(remainingSeconds({ remainingBytes: 1000, samples: [{ bytes: 100, seconds: 1 }, { bytes: 300, seconds: 1 }] }), 5);
  assert.equal(remainingSeconds({ remainingBytes: 1000, samples: [{ bytes: 0, seconds: 2 }] }), null);
});

test('every displayed field names its evidence; without evidence it is unknown', () => {
  const details = describeMedia({
    manifest: { width: 1280, height: 720, frameRate: 29.97, codecs: 'avc1.64001f,mp4a.40.2', bandwidth: 2500000, duration: 600, container: 'ts' },
    element: { width: 1276, height: 718, duration: 599.9 }, header: { bytes: null },
  });
  assert.deepEqual(details.height, { value: 720, from: 'manifest' });
  assert.deepEqual(details.duration, { value: 600, from: 'manifest' });
  assert.deepEqual(details.container, { value: 'ts', from: 'manifest' });
  const bare = describeMedia({ manifest: { duration: 600, container: 'ts' }, element: { width: 1280, height: 720 } });
  assert.deepEqual(bare.height, { value: 720, from: 'element' });
  assert.deepEqual([bare.frameRate, bare.codecs, bare.bandwidth], [null, null, null]);
  assert.deepEqual(describeMedia({}).duration, null);
});
