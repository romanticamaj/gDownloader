// How long a source is good for (LEASE-01, LEASE-02; the pure rows of E13).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createLease, dispatchDecision, leaseState } from '../../extension/src/core/lease.mjs';

const MIN = 60000;
const T0 = 1_800_000_000_000;

test('an expiry is kept only when someone with standing stated it; nothing is read out of an address or a cache header', () => {
  assert.deepEqual(createLease({ observedAt: T0, epoch: 3, provider: 'page' }), { observedAt: T0, expiresAt: null, authority: null, epoch: 3, provider: 'page' }, 'not known is the ordinary case');
  assert.equal(createLease({ observedAt: T0, expiresAt: T0 + 10 * MIN, authority: 'adapter' }).expiresAt, T0 + 10 * MIN);
  assert.equal(createLease({ observedAt: T0, expiresAt: T0 + 10 * MIN, authority: 'manifest' }).authority, 'manifest');
  for (const authority of [null, undefined, 'url', 'cache-control', 'guess']) assert.equal(createLease({ observedAt: T0, expiresAt: T0 + 10 * MIN, authority }).expiresAt, null, `no standing: ${authority}`);
  for (const expiresAt of ['1700000000', NaN, Infinity, -5, 0]) assert.equal(createLease({ observedAt: T0, expiresAt, authority: 'adapter' }).expiresAt, null, `not a time: ${expiresAt}`);
  assert.equal(createLease({ observedAt: T0, provider: 'magic' }).provider, null, 'only a known way of getting a fresh source counts as one');
  // There is no way to hand this module an address: an "expires=" in a query cannot become a deadline.
  assert.deepEqual(Object.keys(createLease({ observedAt: T0, url: 'https://cdn.example/v.m3u8?expires=1700000000' })).sort(), ['authority', 'epoch', 'expiresAt', 'observedAt', 'provider']);
});

test('a known deadline: fresh, due within the margin, expired; an unknown one is never called expired', () => {
  const lease = createLease({ observedAt: T0, expiresAt: T0 + 10 * MIN, authority: 'adapter' });
  assert.equal(leaseState(lease, T0 + 1 * MIN), 'fresh');
  assert.equal(leaseState(lease, T0 + 9 * MIN - 1), 'fresh');
  assert.equal(leaseState(lease, T0 + 9 * MIN), 'due', 'inside the default margin of a minute');
  assert.equal(leaseState(lease, T0 + 10 * MIN), 'expired');
  assert.equal(leaseState(lease, T0 + 7 * MIN, { marginMs: 4 * MIN }), 'due', 'the margin is a setting');
  const unknown = createLease({ observedAt: T0 });
  for (const later of [0, MIN, 24 * 60 * MIN, 400 * 24 * 60 * MIN]) assert.equal(leaseState(unknown, T0 + later), 'unknown');
});

test('time spent in the queue or asleep counts: the deadline is checked against the clock at the moment of use', () => {
  const lease = createLease({ observedAt: T0, expiresAt: T0 + 30 * MIN, authority: 'adapter', provider: 'page' });
  assert.deepEqual(dispatchDecision(lease, T0 + 5 * MIN), { action: 'go', state: 'fresh' });
  assert.deepEqual(dispatchDecision(lease, T0 + 29.5 * MIN), { action: 'refresh-first', state: 'due' }, 'started late after a long queue');
  assert.deepEqual(dispatchDecision(lease, T0 + 8 * 60 * MIN), { action: 'refresh-first', state: 'expired' }, 'the machine slept across the deadline');
  const alone = createLease({ observedAt: T0, expiresAt: T0 + 30 * MIN, authority: 'adapter' });
  assert.deepEqual(dispatchDecision(alone, T0 + 29.5 * MIN), { action: 'go', state: 'due' }, 'nobody to ask for a fresh one: use it while it lasts');
  assert.deepEqual(dispatchDecision(alone, T0 + 31 * MIN), { action: 'wait-for-source', state: 'expired' }, 'no request is sent on a source known to be dead');
  assert.deepEqual(dispatchDecision(createLease({ observedAt: T0, provider: 'page' }), T0 + 9999 * MIN), { action: 'go', state: 'unknown' }, 'not known: tried, not refreshed on a guess');
  assert.deepEqual(dispatchDecision(null, T0), { action: 'go', state: 'unknown' }, 'a job from before leases existed');
});

test('a clock that disagrees: set back behind the sighting, the deadline cannot be judged and is treated as close', () => {
  const lease = createLease({ observedAt: T0, expiresAt: T0 + 30 * MIN, authority: 'adapter', provider: 'page' });
  assert.equal(leaseState(lease, T0 - 2 * 60 * MIN), 'due', 'the clock went back two hours');
  assert.equal(leaseState(lease, T0 - 1000), 'fresh', 'a second of jitter is not a changed clock');
  assert.deepEqual(dispatchDecision(lease, T0 - 2 * 60 * MIN), { action: 'refresh-first', state: 'due' });
  // A margin covers a clock that runs a little behind the server's.
  assert.equal(leaseState(lease, T0 + 27 * MIN, { marginMs: 5 * MIN }), 'due');
});
