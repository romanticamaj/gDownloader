import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkPartial, describeProbe, fileUnits, validatorOf } from '../../extension/src/core/transfer.mjs';

test('a file is cut into byte ranges that cover it exactly once', () => {
  assert.deepEqual(fileUnits(10, 4), [{ offset: 0, length: 4 }, { offset: 4, length: 4 }, { offset: 8, length: 2 }]);
  assert.deepEqual(fileUnits(8, 4), [{ offset: 0, length: 4 }, { offset: 4, length: 4 }]);
  assert.deepEqual(fileUnits(1, 4), [{ offset: 0, length: 1 }]);
  const big = fileUnits(3 * 2 ** 30);
  assert.equal(big.length, 384, '8 MiB ranges by default');
  assert.equal(big.reduce((sum, unit) => sum + unit.length, 0), 3 * 2 ** 30);
  for (const total of [0, -1, 1.5, NaN, '10', 2 ** 60]) assert.throws(() => fileUnits(total), /size/);
  assert.ok(fileUnits(2 ** 44).length <= 100000, 'a huge file gets larger ranges, not more than the unit limit');
});

test('only a strong validator can prove a file is still the same', () => {
  assert.equal(validatorOf({ etag: '"abc"', lastModified: 'Tue, 01 Dec 2026 00:00:00 GMT' }), '"abc"');
  assert.equal(validatorOf({ etag: 'W/"abc"', lastModified: 'Tue, 01 Dec 2026 00:00:00 GMT' }), 'Tue, 01 Dec 2026 00:00:00 GMT');
  assert.equal(validatorOf({ etag: 'W/"abc"' }), null);
  assert.equal(validatorOf({}), null);
  assert.equal(validatorOf({ etag: 'x'.repeat(2000) }), null, 'an absurd header is not kept');
});

test('the first request says how large a file is and whether it can be fetched in ranges', () => {
  assert.deepEqual(describeProbe({ status: 206, contentRange: 'bytes 0-0/5000', etag: '"v1"', contentType: 'video/mp4' }), { total: 5000, ranged: true, validator: '"v1"', type: 'video/mp4' });
  assert.deepEqual(describeProbe({ status: 200, contentLength: '5000', contentType: 'video/mp4' }), { total: 5000, ranged: false, validator: null, type: 'video/mp4' });
  assert.deepEqual(describeProbe({ status: 200 }), { total: null, ranged: false, validator: null, type: null });
  assert.deepEqual(describeProbe({ status: 206, contentRange: 'bytes 0-0/*' }), { total: null, ranged: false, validator: null, type: null }, 'ranges without a total cannot be planned');
  assert.equal(describeProbe({ status: 206, contentRange: 'bytes 5-5/5000' }).ranged, false, 'an answer for another range is not trusted');
  assert.equal(describeProbe({ status: 206, contentRange: 'bytes 0-0/0' }).ranged, false);
});

test('a partial answer is accepted only when it is exactly the range that was asked for', () => {
  const unit = { offset: 100, length: 50 };
  assert.equal(checkPartial({ status: 206, contentRange: 'bytes 100-149/5000' }, unit, { total: 5000 }), null);
  assert.equal(checkPartial({ status: 206, contentRange: 'bytes 100-149/5000' }, unit), null, 'no total known yet');
  assert.equal(checkPartial({ status: 200 }, unit), 'range-ignored', 'the whole file is never stored as one part');
  assert.equal(checkPartial({ status: 416, contentRange: 'bytes */120' }, unit), 'range-unsatisfiable');
  assert.equal(checkPartial({ status: 206, contentRange: 'bytes 0-49/5000' }, unit), 'range-mismatch');
  assert.equal(checkPartial({ status: 206, contentRange: 'bytes 100-120/5000' }, unit), 'range-mismatch');
  assert.equal(checkPartial({ status: 206 }, unit), 'range-mismatch');
  assert.equal(checkPartial({ status: 206, contentRange: 'bytes 100-149/6000' }, unit, { total: 5000 }), 'changed', 'the file has another size now');
  assert.equal(checkPartial({ status: 206, contentRange: 'bytes 100-149/*' }, unit, { total: 5000 }), null, 'a server may leave the total out');
});

test('when the browser hides the range header from the page, an exact length is the proof that is left', () => {
  const unit = { offset: 100, length: 50 };
  const hidden = { hidden: true };
  assert.equal(checkPartial({ status: 206, contentRange: null, contentLength: '50' }, unit, hidden), null);
  assert.equal(checkPartial({ status: 206, contentRange: null, contentLength: '49' }, unit, hidden), 'range-mismatch');
  assert.equal(checkPartial({ status: 206, contentRange: null }, unit, hidden), 'range-mismatch', 'no length either: nothing to go on');
  assert.equal(checkPartial({ status: 200, contentLength: '50' }, unit, hidden), 'range-ignored');
  assert.equal(checkPartial({ status: 206, contentRange: 'bytes 0-49/5000', contentLength: '50' }, unit, hidden), 'range-mismatch', 'a header that can be read is still believed over the length');
  assert.equal(checkPartial({ status: 206, contentRange: null, contentLength: '50' }, unit), 'range-mismatch', 'only where the caller knows headers are hidden');
});
