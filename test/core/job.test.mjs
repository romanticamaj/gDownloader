import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACTIVE_STATES, acceptsWrite, createJob, findDuplicate, jobKey, transition } from '../../extension/src/core/job.mjs';

const seed = { id: 'j1', title: 'Talk', pageUrl: 'https://a.example/watch', key: 'k1', destination: { backend: 'downloads' }, createdAt: 1000 };
const run = (job, ...events) => events.reduce((state, event) => transition(state, typeof event === 'string' ? { type: event } : event, 2000), job);

test('a job walks queued → resolving → downloading → assembling → exporting → completed', () => {
  let job = createJob(seed);
  assert.deepEqual([job.state, job.epoch, job.title, job.order], ['queued', 0, 'Talk', 1000]);
  job = run(job, 'start');
  assert.deepEqual([job.state, job.epoch], ['resolving', 1]);
  job = run(job, { type: 'resolved', planKey: 'p', totals: { units: 10, bytes: null } }, 'downloaded', 'assembled');
  assert.equal(job.state, 'exporting');
  job = run(job, { type: 'exported', receipt: { backend: 'downloads', bytes: 5, id: 7 } });
  assert.deepEqual([job.state, job.receipt.bytes, job.finishedAt], ['completed', 5, 2000]);
});

test('completed needs a receipt, and invalid moves are refused without changing the job', () => {
  const exporting = run(createJob(seed), 'start', { type: 'resolved', planKey: 'p' }, 'downloaded', 'assembled');
  assert.throws(() => transition(exporting, { type: 'exported' }, 1), /receipt/);
  const queued = createJob(seed);
  assert.throws(() => transition(queued, { type: 'downloaded' }, 1), /queued/);
  assert.throws(() => transition(queued, { type: 'nonsense' }, 1), /Unknown/);
  assert.equal(queued.state, 'queued');
});

test('pause, typed waiting and failure keep the phase so work can continue from it', () => {
  const downloading = run(createJob(seed), 'start', { type: 'resolved', planKey: 'p' });
  const paused = run(downloading, 'pause');
  assert.deepEqual([paused.state, paused.resumeTo], ['paused', 'downloading']);
  const resumed = run(paused, 'resume');
  assert.deepEqual([resumed.state, resumed.epoch], ['queued', 1]);
  assert.equal(run(resumed, 'start').epoch, 2);
  const waiting = run(downloading, { type: 'wait', reason: 'source' });
  assert.deepEqual([waiting.state, waiting.reason], ['waiting', 'source']);
  assert.throws(() => transition(downloading, { type: 'wait', reason: 'tired' }, 1), /reason/);
  const failed = run(downloading, { type: 'fail', reason: 'unsupported', detail: 'encrypted' });
  assert.deepEqual([failed.state, failed.reason, failed.detail], ['failed', 'unsupported', 'encrypted']);
  assert.equal(run(failed, 'retry').state, 'queued');
  assert.equal(run(waiting, 'resume').state, 'queued');
});

test('an export failure returns to exporting on retry, not to downloading', () => {
  const exporting = run(createJob(seed), 'start', { type: 'resolved', planKey: 'p' }, 'downloaded', 'assembled');
  const waiting = run(exporting, { type: 'wait', reason: 'target' });
  const again = run(waiting, 'resume', 'start');
  assert.deepEqual([again.state, again.phase], ['exporting', 'exporting']);
});

test('cancel is final; a finished job cannot be restarted', () => {
  const canceled = run(createJob(seed), 'start', 'cancel');
  assert.equal(canceled.state, 'canceled');
  assert.throws(() => transition(canceled, { type: 'start' }, 1));
  const done = run(createJob(seed), 'start', { type: 'resolved', planKey: 'p' }, 'downloaded', 'assembled', { type: 'exported', receipt: { bytes: 1 } });
  assert.throws(() => transition(done, { type: 'cancel' }, 1));
});

test('writes from an older start of the same job are fenced', () => {
  const first = run(createJob(seed), 'start');
  const second = run(first, 'pause', 'resume', 'start');
  assert.equal(acceptsWrite(first, 1), true);
  assert.equal(acceptsWrite(second, 1), false);
  assert.equal(acceptsWrite(second, 2), true);
  assert.equal(acceptsWrite(run(second, 'pause'), 2), false);
});

test('one click makes one job: the same video, rendition and destination reveal the existing one', () => {
  const key = (extra = {}) => jobKey({ pageUrl: 'https://a.example/watch?v=1#t=3', videoKey: 'frame0/video2', planKey: 'p', destination: { backend: 'downloads', folder: '' }, ...extra });
  assert.equal(key(), key());
  assert.notEqual(key({ planKey: 'q' }), key());
  assert.notEqual(key({ destination: { backend: 'directory', folder: 'x' } }), key());
  assert.notEqual(key({ videoKey: 'frame0/video3' }), key());
  const jobs = [{ ...createJob({ ...seed, key: key() }), state: 'canceled' }, createJob({ ...seed, id: 'j2', key: key() })];
  assert.equal(findDuplicate(jobs, key()).id, 'j2');
  assert.equal(findDuplicate(jobs, key({ planKey: 'q' })), null);
  assert.deepEqual(ACTIVE_STATES, ['resolving', 'downloading', 'assembling', 'exporting']);
});

test('an interrupted job returns to the queue at the phase it had reached; only active jobs can be interrupted', () => {
  const running = run(createJob(seed), 'start', { type: 'resolved', planKey: 'p' });
  const back = transition(running, { type: 'interrupted' }, 3000);
  assert.deepEqual([back.state, back.phase, back.epoch, back.updatedAt], ['queued', 'downloading', 1, 3000]);
  assert.equal(acceptsWrite(back, 1), false, 'a writer of the interrupted run may not commit');
  assert.equal(run(back, 'start').epoch, 2);
  for (const idle of [createJob(seed), run(createJob(seed), 'pause'), run(createJob(seed), 'cancel')]) assert.throws(() => transition(idle, { type: 'interrupted' }, 3000), /Cannot interrupted/);
});

test('the same video saved to two different chosen folders is two downloads', () => {
  const base = { pageUrl: 'https://a.example/watch', videoKey: 'v1', planKey: '' };
  assert.notEqual(jobKey({ ...base, destination: { backend: 'directory', ref: 'dir-1' } }), jobKey({ ...base, destination: { backend: 'directory', ref: 'dir-2' } }));
  assert.equal(jobKey({ ...base, destination: { backend: 'directory', ref: 'dir-1' } }), jobKey({ ...base, destination: { backend: 'directory', ref: 'dir-1' } }));
});
