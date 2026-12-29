// A notice from the system when a download finishes or needs the user, for when the downloads page is not in front.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNotices } from '../../extension/src/app/notices.mjs';
import { explain, sentence } from '../../extension/src/core/outcome.mjs';
import { translator } from '../../extension/src/app/strings.mjs';

function setup({ enabled = true, looking = false, permitted = true } = {}) {
  const shown = [];
  const chrome = { runtime: { getURL: (file) => `chrome-extension://ext/${file}` },
    ...(permitted ? { notifications: { create: async (id, options) => { shown.push({ id, ...options }); } } } : {}) };
  const state = { enabled, looking };
  const notices = createNotices({ chrome, t: () => translator('en'), enabled: () => state.enabled, looking: () => state.looking });
  return { shown, state, notices };
}
const job = (state, extra = {}) => ({ id: 'j1', title: 'Talk <b>one</b>', state, phase: 'downloading', epoch: 1, reason: null, detail: null, ...extra });

test('finishing, waiting and failing are said once each; ordinary progress is not', async () => {
  const w = setup();
  await w.notices.see([job('downloading')]);
  await w.notices.see([job('assembling')]);
  await w.notices.see([job('exporting')]);
  assert.deepEqual(w.shown, [], 'nothing while it runs');
  await w.notices.see([job('completed', { receipt: { name: 'Talk one.mp4' } })]);
  await w.notices.see([job('completed', { receipt: { name: 'Talk one.mp4' } })]);
  assert.equal(w.shown.length, 1, 'said once');
  assert.deepEqual([w.shown[0].id, w.shown[0].type, w.shown[0].title, w.shown[0].message, w.shown[0].iconUrl], ['gdl:j1:completed:1', 'basic', 'Download finished', 'Talk one.mp4', 'chrome-extension://ext/icons/icon-128.png']);
  await w.notices.see([job('waiting', { id: 'j2', reason: 'quota', detail: null })]);
  await w.notices.see([job('failed', { id: 'j3', reason: 'not-allowed', detail: 'redirect' })]);
  assert.deepEqual(w.shown.slice(1).map((notice) => [notice.title, notice.message]), [
    ['Talk <b>one</b> is waiting', 'The browser has no room left for the next part. The parts already downloaded are kept.'],
    ['Talk <b>one</b> was not downloaded', sentence(explain({ state: 'failed', reason: 'not-allowed', detail: 'redirect' }), translator('en'))],
  ]);
  assert.match(w.shown[2].message, /another address/, 'the reason is in words, not a code');
  // Paused or cancelled by the user: they know.
  await w.notices.see([job('paused', { id: 'j4' }), job('canceled', { id: 'j5' })]);
  assert.equal(w.shown.length, 3);
});

test('what was already so when the page opened is not announced; the same job is announced again after it runs again', async () => {
  const w = setup();
  await w.notices.see([job('completed', { receipt: { name: 'Old.mp4' } }), job('waiting', { id: 'j2', reason: 'network' })]);
  assert.deepEqual(w.shown, [], 'history is not news');
  await w.notices.see([job('downloading', { id: 'j2', epoch: 1 })]);
  await w.notices.see([job('waiting', { id: 'j2', reason: 'network' })]);
  assert.equal(w.shown.length, 1, 'it stopped again after going on');
});

test('nothing is shown while the user is looking at the downloads page, when notices are off, or without the permission', async () => {
  for (const options of [{ looking: true }, { enabled: false }, { permitted: false }]) {
    const w = setup(options);
    await w.notices.see([job('downloading')]);
    await w.notices.see([job('completed', { receipt: { name: 'A.mp4' } })]);
    assert.deepEqual(w.shown, [], JSON.stringify(options));
  }
  // Turned on later: only what happens from then on.
  const w = setup({ enabled: false });
  await w.notices.see([job('downloading')]);
  await w.notices.see([job('completed', { receipt: { name: 'A.mp4' } })]);
  w.state.enabled = true;
  await w.notices.see([job('completed', { receipt: { name: 'A.mp4' } })]);
  assert.deepEqual(w.shown, []);
});

test('a notice that cannot be shown does not disturb anything', async () => {
  const w = setup();
  w.notices.see([job('downloading')]);
  const chrome = { runtime: { getURL: () => 'x' }, notifications: { create: async () => { throw new Error('no'); } } };
  const failing = createNotices({ chrome, t: () => translator('en'), enabled: () => true, looking: () => false });
  await failing.see([job('downloading')]);
  await failing.see([job('completed', { receipt: { name: 'A.mp4' } })]);
});
