import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LIMITS, admit, allot, classifyFailure, nextAssembly, retryDelay } from '../../extension/src/core/scheduler.mjs';

const job = (id, state, order, extra = {}) => ({ id, state, order, ...extra });

test('two jobs run at a time, oldest first; paused, waiting and finished jobs do not take a slot', () => {
  const jobs = [job('c', 'queued', 3), job('a', 'queued', 1), job('p', 'paused', 0), job('w', 'waiting', 0), job('b', 'queued', 2), job('d', 'completed', 0)];
  assert.deepEqual(admit(jobs), ['a', 'b']);
  assert.deepEqual(admit([...jobs, job('x', 'downloading', 9)]), ['a']);
  assert.deepEqual(admit([...jobs, job('x', 'downloading', 9), job('y', 'exporting', 9)]), []);
  assert.deepEqual(admit(jobs, { maxActiveJobs: 3 }), ['a', 'b', 'c']);
  assert.deepEqual([LIMITS.maxActiveJobs, LIMITS.maxRequests, LIMITS.maxRequestsPerJob, LIMITS.maxAssemblies], [2, 6, 3, 1]);
});

test('requests are shared fairly within the per-job and global limits', () => {
  assert.deepEqual(allot([{ id: 'a', inFlight: 0, pending: 100 }, { id: 'b', inFlight: 0, pending: 100 }]), { a: 3, b: 3 });
  assert.deepEqual(allot([{ id: 'a', inFlight: 3, pending: 100 }, { id: 'b', inFlight: 1, pending: 1 }]), { a: 0, b: 1 });
  assert.deepEqual(allot([{ id: 'a', inFlight: 0, pending: 9 }, { id: 'b', inFlight: 0, pending: 9 }, { id: 'c', inFlight: 0, pending: 9 }]), { a: 2, b: 2, c: 2 });
  assert.deepEqual(allot([{ id: 'a', inFlight: 3, pending: 9 }, { id: 'b', inFlight: 3, pending: 9 }, { id: 'c', inFlight: 0, pending: 9 }]), { a: 0, b: 0, c: 0 });
  assert.deepEqual(allot([{ id: 'a', inFlight: 0, pending: 1 }, { id: 'b', inFlight: 0, pending: 9 }], { maxRequests: 4, maxRequestsPerJob: 3 }), { a: 1, b: 3 });
});

test('a job with too many buffered bytes gets no new requests until its writer catches up', () => {
  const slots = allot([{ id: 'a', inFlight: 0, pending: 9, bufferedBytes: LIMITS.maxBufferedBytesPerJob }, { id: 'b', inFlight: 0, pending: 9, bufferedBytes: 0 }]);
  assert.deepEqual(slots, { a: 0, b: 3 });
});

test('one assembly at a time, oldest first', () => {
  assert.equal(nextAssembly([job('a', 'downloading', 1), job('b', 'assembling', 2, { assembling: false }), job('c', 'assembling', 1, { assembling: false })]), 'c');
  assert.equal(nextAssembly([job('b', 'assembling', 2, { assembling: true }), job('c', 'assembling', 1, { assembling: false })]), null);
  assert.equal(nextAssembly([]), null);
});

test('failures are typed: only transient ones retry, and 403 is not treated as proof of expiry', () => {
  assert.deepEqual(classifyFailure({ status: 503 }), { retry: true, reason: 'network' });
  assert.deepEqual(classifyFailure({ network: true }), { retry: true, reason: 'network' });
  assert.deepEqual(classifyFailure({ status: 429, retryAfter: 7 }), { retry: true, reason: 'rate-limit', retryAfter: 7 });
  assert.deepEqual(classifyFailure({ status: 403 }), { retry: false, wait: 'source', reason: 'access-denied' });
  assert.deepEqual(classifyFailure({ status: 401 }), { retry: false, wait: 'source', reason: 'access-denied' });
  assert.deepEqual(classifyFailure({ status: 404 }), { retry: false, wait: 'source', reason: 'not-found' });
  assert.deepEqual(classifyFailure({ status: 410 }), { retry: false, wait: 'source', reason: 'not-found' });
  assert.deepEqual(classifyFailure({ quota: true }), { retry: false, wait: 'quota', reason: 'quota' });
  assert.deepEqual(classifyFailure({ invalid: 'too-large' }), { retry: false, fail: 'invalid-response', reason: 'too-large' });
});

test('retries back off, honor Retry-After within a cap, and stop', () => {
  assert.deepEqual([0, 1, 2, 3].map((attempt) => retryDelay(attempt)), [500, 1000, 2000, 4000]);
  assert.equal(retryDelay(10), null);
  assert.equal(retryDelay(LIMITS.maxAttempts - 1) !== null, true);
  assert.equal(retryDelay(LIMITS.maxAttempts), null);
  assert.equal(retryDelay(1, { retryAfter: 7 }), 7000);
  assert.equal(retryDelay(1, { retryAfter: 100000 }), LIMITS.maxRetryDelayMs);
});

test('a server that answers "go elsewhere" is not asked again and not followed: the address it names was never checked', () => {
  for (const status of [301, 302, 303, 307, 308]) assert.deepEqual(classifyFailure({ status }), { retry: false, fail: 'not-allowed', reason: 'redirect' });
  assert.deepEqual(classifyFailure({ status: 304 }), { retry: false, fail: 'invalid-response', reason: 'status-304' }, 'not a redirect');
  assert.deepEqual(classifyFailure({ status: 300 }), { retry: false, fail: 'invalid-response', reason: 'status-300' });
});
