// Downloads run in the downloads page. When that page is not there — the browser was restarted, or the tab
// was closed — work that could go on must not sit unnoticed (task 5.3; QUEUE-01/02, E10).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { needsEngine } from '../../extension/src/core/job.mjs';
import { continueOnStartup, stalledWork } from '../../extension/src/app/keep-going.mjs';

const job = (id, state) => ({ id, state, phase: 'downloading', epoch: 1, order: 1, key: id, title: id, destination: { backend: 'downloads' } });
function fakeChrome({ jobs = [], tabs = [], other = {} } = {}) {
  const created = [];
  const self = {
    created,
    runtime: { id: 'ext', getURL: (file) => `chrome-extension://ext/${file}` },
    storage: { local: { get: async () => ({ ...Object.fromEntries(jobs.map((item) => [`job:${item.id}`, item])), ...other }) } },
    tabs: { query: async () => tabs, create: async (options) => { created.push(options); return { id: 77 }; }, update: async () => { throw new Error('not expected'); } },
    windows: { update: async () => { throw new Error('not expected'); } },
  };
  return self;
}

test('work that goes on by itself once an engine is there: queued and anything cut off mid-way; not what waits for the user', () => {
  assert.deepEqual(['queued', 'resolving', 'downloading', 'assembling', 'exporting', 'paused', 'waiting', 'failed', 'completed', 'canceled'].filter((state) => needsEngine({ state })),
    ['queued', 'resolving', 'downloading', 'assembling', 'exporting']);
  assert.equal(needsEngine(null), false);
});

test('the browser starts with unfinished downloads: the downloads page is opened in the background, once', async () => {
  const chrome = fakeChrome({ jobs: [job('a', 'completed'), job('b', 'downloading'), job('c', 'queued')] });
  assert.deepEqual(await continueOnStartup(chrome), { opened: true, waiting: 2 });
  assert.deepEqual(chrome.created, [{ url: 'chrome-extension://ext/app.html', active: false }]);
  // The browser restored the tab itself: nothing more is opened, and it is not brought to the front.
  const restored = fakeChrome({ jobs: [job('b', 'downloading')], tabs: [{ id: 5, url: 'chrome-extension://ext/app.html#history', windowId: 1 }] });
  assert.deepEqual(await continueOnStartup(restored), { opened: false, waiting: 1 });
  assert.deepEqual(restored.created, []);
});

test('nothing unfinished, only work that waits for the user, or records that cannot be read: no page is opened', async () => {
  for (const jobs of [[], [job('a', 'completed'), job('b', 'paused'), job('c', 'waiting'), job('d', 'failed'), job('e', 'canceled')]]) {
    const chrome = fakeChrome({ jobs });
    assert.deepEqual(await continueOnStartup(chrome), { opened: false, waiting: 0 });
    assert.deepEqual(chrome.created, []);
  }
  const odd = fakeChrome({ other: { 'job:x': { state: 'downloading' }, 'job:y': 'downloading', 'job:z': null, prefs: { state: 'queued' } } });
  assert.deepEqual(await continueOnStartup(odd), { opened: false, waiting: 0 }, 'a record this version cannot work with starts nothing');
  // A destination this version does not have: its page could not finish the job, so it is not opened for it.
  const foreign = fakeChrome({ jobs: [{ ...job('f', 'downloading'), destination: { backend: 'somewhere-else' } }, { ...job('g', 'queued'), destination: { backend: 'test' } }] });
  assert.deepEqual([await continueOnStartup(foreign), foreign.created, await stalledWork(foreign)], [{ opened: false, waiting: 0 }, [], { waiting: 0, pageOpen: false }]);
  const broken = fakeChrome();
  broken.storage.local.get = async () => { throw new Error('storage'); };
  assert.deepEqual(await continueOnStartup(broken), { opened: false, waiting: 0 });
});

test('for the panel: how many downloads would go on if the downloads page were open, and whether it is', async () => {
  const closed = fakeChrome({ jobs: [job('a', 'downloading'), job('b', 'queued'), job('c', 'paused')] });
  assert.deepEqual(await stalledWork(closed), { waiting: 2, pageOpen: false });
  const open = fakeChrome({ jobs: [job('a', 'downloading')], tabs: [{ id: 5, url: 'chrome-extension://ext/app.html', windowId: 1 }, { id: 6, url: 'https://site.example/' }] });
  assert.deepEqual(await stalledWork(open), { waiting: 1, pageOpen: true });
  const none = fakeChrome({ jobs: [job('c', 'paused')], tabs: [{ id: 6, url: 'https://site.example/app.html' }, { id: 7 }] });
  assert.deepEqual(await stalledWork(none), { waiting: 0, pageOpen: false });
});
