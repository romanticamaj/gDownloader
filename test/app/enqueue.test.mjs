import { test } from 'node:test';
import assert from 'node:assert/strict';
import { downloadRequest, sendToEngine } from '../../extension/src/app/enqueue.mjs';

const video = { key: 'frame0/video1', frameUrl: 'https://site.example/embed', documentId: 'DOC1', state: 'ready', options: [] };
const option = { url: 'https://cdn.example/v/master.m3u8', kind: 'hls', evidence: 'observed', witness: 'browser' };
const described = { variant: '720', variants: [{ id: '720', height: 720 }, { id: '360', height: 360 }], details: { height: { value: 720, from: 'manifest' } } };

test('a download request carries the video, the source and quality chosen, the tab that can vouch for it, and where to save', () => {
  const request = downloadRequest({ tab: { id: 7, url: 'https://site.example/watch?v=1' }, video, option, described, fileName: 'My talk.mp4', destination: { backend: 'downloads', folder: 'Videos' } });
  assert.deepEqual(request, { title: 'My talk.mp4', pageUrl: 'https://site.example/watch?v=1', videoKey: 'frame0/video1', destination: { backend: 'downloads', folder: 'Videos' },
    details: described.details,
    candidate: { url: option.url, kind: 'hls', frameUrl: 'https://site.example/embed', evidence: 'observed', witness: 'browser', variant: '720', maxHeight: 720, tabId: 7, documentId: 'DOC1' } });
  const file = downloadRequest({ tab: { id: 7, url: 'https://site.example/' }, video, option: { url: 'https://site.example/a.mp4', kind: 'file', evidence: 'declared' }, described: { variant: null, variants: [], details: {} }, fileName: 'a.mp4', destination: { backend: 'directory', ref: 'dir-1' } });
  assert.deepEqual([file.candidate.variant, file.candidate.maxHeight, file.candidate.witness], [null, null, 'browser']);
  assert.equal(request.estimate, undefined, 'no size was estimated');
  const sized = downloadRequest({ tab: { id: 7, url: 'https://site.example/' }, video, option, described: { ...described, estimate: { bytes: 5000, low: 4000, high: 6000, from: 'sampled' } }, fileName: 'a.mp4', destination: { backend: 'downloads', folder: '' } });
  assert.deepEqual(sized.estimate, { bytes: 5000, low: 4000, high: 6000 }, 'the size the panel showed goes with the request');
});

function fakeChrome(answers) {
  const sent = [];
  return { sent, runtime: { sendMessage: async (message) => { sent.push(message.type); const next = answers[message.type]?.shift(); if (next instanceof Error) throw next; return next; } } };
}

test('the downloads page is opened in the background first, and the request is repeated until its engine answers', async () => {
  const chrome = fakeChrome({ 'open-app': [{ created: true }], 'job-enqueue': [undefined, new Error('Receiving end does not exist'), null, { ok: true, job: { id: 'j1' }, existing: false }] });
  const answer = await sendToEngine(chrome, { type: 'job-enqueue', request: {} }, { sleep: async () => {} });
  assert.deepEqual(answer, { ok: true, job: { id: 'j1' }, existing: false });
  assert.deepEqual(chrome.sent, ['open-app', 'job-enqueue', 'job-enqueue', 'job-enqueue', 'job-enqueue']);
});

test('an engine that refuses is believed at once, and one that never answers is reported, not waited for forever', async () => {
  const refused = fakeChrome({ 'open-app': [{}], 'job-enqueue': [{ ok: false, error: 'Invalid download request' }] });
  assert.deepEqual(await sendToEngine(refused, { type: 'job-enqueue', request: {} }, { sleep: async () => {} }), { ok: false, error: 'Invalid download request' });
  assert.equal(refused.sent.length, 2);
  const silent = fakeChrome({ 'open-app': [{}], 'job-enqueue': [] });
  assert.deepEqual(await sendToEngine(silent, { type: 'job-enqueue', request: {} }, { tries: 5, sleep: async () => {} }), { ok: false, error: 'no-engine' });
  assert.equal(silent.sent.length, 6);
});
