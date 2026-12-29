import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAnnouncer } from '../../extension/src/core/announce.mjs';

const job = (id, state, extra = {}) => ({ id, title: `Video ${id}`, state, reason: null, detail: null, ...extra });

test('what was already there when the page opened is not announced; a change someone would want to hear is', () => {
  const next = createAnnouncer();
  assert.deepEqual(next([job('a', 'downloading'), job('b', 'paused'), job('c', 'completed')]), [], 'the first look says nothing');
  assert.deepEqual(next([job('a', 'downloading'), job('b', 'paused'), job('c', 'completed')]), [], 'nothing changed');
  assert.deepEqual(next([job('a', 'paused'), job('b', 'paused'), job('c', 'completed')]).map((item) => [item.id, item.state]), [['a', 'paused']]);
  assert.deepEqual(next([job('a', 'queued'), job('b', 'paused'), job('c', 'completed')]), [], 'back in line: said when it runs');
  assert.deepEqual(next([job('a', 'resolving'), job('b', 'paused'), job('c', 'completed')]), [], 'steps on the way are not read out one by one');
  assert.deepEqual(next([job('a', 'downloading'), job('b', 'paused'), job('c', 'completed')]).map((item) => [item.id, item.state]), [['a', 'downloading']], 'running again after a stop');
  assert.deepEqual(next([job('a', 'assembling'), job('b', 'paused'), job('c', 'completed')]), []);
  assert.deepEqual(next([job('a', 'exporting'), job('b', 'paused'), job('c', 'completed')]), []);
  assert.deepEqual(next([job('a', 'completed'), job('b', 'waiting', { reason: 'source' }), job('c', 'completed')]).map((item) => [item.id, item.state, item.reason]), [['a', 'completed', null], ['b', 'waiting', 'source']]);
});

test('a new download is announced once, as added or as what it already is; a reason that changes is said again; a removed entry is not', () => {
  const next = createAnnouncer();
  next([]);
  assert.deepEqual(next([job('a', 'queued')]).map((item) => [item.id, item.state]), [['a', 'queued']], 'added');
  assert.deepEqual(next([job('a', 'downloading')]), [], 'a first start right after being added is not said twice');
  assert.deepEqual(next([job('a', 'waiting', { reason: 'source' })]).map((item) => item.reason), ['source']);
  assert.deepEqual(next([job('a', 'waiting', { reason: 'quota', detail: 'disk' })]).map((item) => [item.reason, item.detail]), [['quota', 'disk']]);
  assert.deepEqual(next([job('a', 'failed', { reason: 'assembly', detail: 'unsupported-codec' })]).map((item) => item.state), ['failed']);
  assert.deepEqual(next([]), [], 'removed from the list');
  assert.deepEqual(next([job('a', 'canceled')]).map((item) => item.state), ['canceled'], 'an id seen anew is new');
});
