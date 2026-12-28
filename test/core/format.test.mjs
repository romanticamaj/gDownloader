import { test } from 'node:test';
import assert from 'node:assert/strict';
import { formatBytes, formatDuration, formatRate, formatResolution, railCells } from '../../extension/src/core/format.mjs';

test('sizes use binary units with at most one decimal, and unknown stays unknown', () => {
  assert.deepEqual([0, 512, 1024, 1536, 1048576, 325058560, 1591000384, 3004430136].map(formatBytes),
    ['0 B', '512 B', '1 KB', '1.5 KB', '1 MB', '310 MB', '1.5 GB', '2.8 GB']);
  assert.deepEqual([null, undefined, NaN, -1].map(formatBytes), [null, null, null, null]);
});

test('durations read like a player clock', () => {
  assert.deepEqual([0, 5.4, 65, 724, 3600, 14341.2].map(formatDuration), ['0:00', '0:05', '1:05', '12:04', '1:00:00', '3:59:01']);
  assert.deepEqual([null, Infinity, -3].map(formatDuration), [null, null, null]);
});

test('rates and resolutions are short and exact', () => {
  assert.equal(formatRate(2621440), '2.5 MB/s');
  assert.equal(formatRate(0), null);
  assert.equal(formatResolution({ width: 1280, height: 720 }), '1280×720');
  assert.equal(formatResolution({ height: 720 }), '720p');
  assert.equal(formatResolution({}), null);
});

test('the segment rail shows what is on disk, bucketed to a fixed number of cells', () => {
  assert.deepEqual(railCells({ total: 4, done: [0, 1, 3] }, 4), [1, 1, 0, 1]);
  assert.deepEqual(railCells({ total: 8, done: [0, 1, 2, 3, 7] }, 4), [1, 1, 0, 0.5]);
  assert.deepEqual(railCells({ total: 2, done: [1] }, 4), [0, 1]);
  assert.deepEqual(railCells({ total: 0, done: [] }, 4), []);
  assert.deepEqual(railCells({ total: 100000, done: [] }, 48).length, 48);
  assert.deepEqual(railCells({ fraction: 0.5 }, 4), [1, 1, 0, 0]);
  assert.deepEqual(railCells({ fraction: 0.375 }, 4), [1, 0.5, 0, 0]);
  assert.deepEqual(railCells({ fraction: null }, 4), [0, 0, 0, 0]);
});
