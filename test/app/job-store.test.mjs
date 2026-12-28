import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openJobStore } from '../../extension/src/app/job-store.mjs';
import { createJob, transition } from '../../extension/src/core/job.mjs';
import { fakeStorageArea } from '../helpers/fake-opfs.mjs';

const job = (id, createdAt = 1000) => createJob({ id, title: `Video ${id}`, pageUrl: 'https://a.example/watch', key: `k-${id}`, destination: { backend: 'downloads' }, createdAt });
const step = (record, ...events) => events.reduce((state, event) => transition(state, typeof event === 'string' ? { type: event } : event, 2000), record);

test('jobs are kept one record each, listed in queue order, and survive reopening', async () => {
  const area = fakeStorageArea();
  const store = await openJobStore(area);
  await store.put(job('b', 2000));
  await store.put(job('a', 1000));
  await store.put(step(job('b', 2000), 'start'));
  assert.deepEqual(store.list().map((item) => [item.id, item.state]), [['a', 'queued'], ['b', 'resolving']]);
  assert.deepEqual([...area.data.keys()].sort(), ['job:a', 'job:b'], 'one key per job, so two jobs never overwrite each other');
  const again = await openJobStore(area);
  assert.deepEqual(again.list().map((item) => item.id), ['a', 'b']);
  assert.equal(again.get('b').epoch, 1);
  assert.equal(again.get('zz'), null);
  await again.remove('a');
  assert.deepEqual((await openJobStore(area)).list().map((item) => item.id), ['b']);
});

test('what the store hands out cannot be changed from outside', async () => {
  const store = await openJobStore(fakeStorageArea());
  await store.put(job('a'));
  store.get('a').title = 'changed';
  store.list()[0].state = 'completed';
  assert.deepEqual([store.get('a').title, store.get('a').state], ['Video a', 'queued']);
});

test('a job found mid-flight when the page opens was interrupted: it goes back to the queue at the same phase', async () => {
  const area = fakeStorageArea();
  const first = await openJobStore(area);
  await first.put(step(job('run'), 'start', { type: 'resolved', planKey: 'p' }));
  await first.put(step(job('exp', 1500), 'start', { type: 'resolved', planKey: 'p' }, 'downloaded', 'assembled'));
  await first.put(step(job('paused', 1600), 'pause'));
  await first.put(job('new', 1700));
  const again = await openJobStore(area);
  assert.deepEqual(await again.recover(5000), ['exp', 'run'].sort());
  assert.deepEqual(again.list().map((item) => [item.id, item.state, item.phase, item.epoch]),
    [['run', 'queued', 'downloading', 1], ['exp', 'queued', 'exporting', 1], ['paused', 'paused', 'resolving', 0], ['new', 'queued', 'resolving', 0]]);
  assert.equal(step(again.get('run'), 'start').epoch, 2, 'its next start is a new epoch, so the lost writer is fenced');
  assert.deepEqual(await again.recover(6000), [], 'nothing left to recover');
});

test('records that are not jobs are ignored and reported, not trusted', async () => {
  const area = fakeStorageArea();
  await area.set({ 'job:ok': job('ok'), 'job:wrong-id': job('other'), 'job:bad-state': { ...job('bad-state'), state: 'flying' }, 'job:junk': 'text', 'job:../x': job('../x'),
    'job:no-dest': { ...job('no-dest'), destination: null }, locale: 'en' });
  const store = await openJobStore(area);
  assert.deepEqual(store.list().map((item) => item.id), ['ok']);
  assert.deepEqual(store.rejected().sort(), ['job:../x', 'job:bad-state', 'job:junk', 'job:no-dest', 'job:wrong-id']);
  await assert.rejects(() => store.put({ ...job('x'), state: 'flying' }), /job/);
  await assert.rejects(() => store.put({ ...job('x'), id: 'a b' }), /job/);
});

test('subscribers hear about every change, including one made by another page', async () => {
  const area = fakeStorageArea();
  const store = await openJobStore(area);
  const heard = [];
  const stop = store.subscribe((jobs) => heard.push(jobs.map((item) => `${item.id}:${item.state}`)));
  await store.put(job('a'));
  const other = await openJobStore(area);
  await other.put(step(job('a'), 'pause'));
  await other.put(job('b', 3000));
  await other.remove('a');
  assert.deepEqual(heard, [['a:queued'], ['a:paused'], ['a:paused', 'b:queued'], ['b:queued']]);
  assert.equal(store.get('a'), null, 'this page sees the other page\'s removal');
  stop();
  await other.put(job('c', 4000));
  assert.equal(heard.length, 4);
});

test('a write that storage refuses is reported and leaves the list as it was', async () => {
  const area = fakeStorageArea();
  const store = await openJobStore(area);
  await store.put(job('a'));
  area.set = async () => { throw new Error('QUOTA_BYTES quota exceeded'); };
  await assert.rejects(() => store.put(step(job('a'), 'pause')), /quota/i);
  assert.equal(store.get('a').state, 'queued');
});
