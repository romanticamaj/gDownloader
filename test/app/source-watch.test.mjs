// Looking, while a download waits for its source, at whether its page is open and shows the video again (RESUME-02).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createSourceWatch } from '../../extension/src/app/source-watch.mjs';

const PAGE = 'https://site.example/watch?v=7';
const waiting = (id, extra = {}) => ({ id, state: 'waiting', reason: 'source', detail: 'access-denied', phase: 'downloading', pageUrl: PAGE, videoKey: '0:OLD:v1:1',
  candidate: { url: `https://cdn.example/old/${id}.m3u8`, kind: 'hls', tabId: 3, documentId: 'OLD' }, ...extra });
const shows = (url, doc = 'NEW') => ({ ok: true, videos: [{ key: `0:${doc}:v1:2`, frameUrl: PAGE, documentId: doc, state: 'ready', options: [{ url, kind: 'hls', evidence: 'observed', witness: 'browser' }] }] });

function setup({ jobs, tabs, pages }) {
  const looked = [];
  const offered = [];
  const watch = createSourceWatch({
    listJobs: () => jobs,
    tabs: { query: async () => tabs },
    resolve: async (tabId) => { looked.push(tabId); const page = pages[tabId]; if (page instanceof Error) throw page; return page ?? { ok: false, videos: [] }; },
    offer: async (id, offers) => { offered.push([id, offers.map((offer) => [offer.url, offer.tabId, offer.documentId])]); },
  });
  return { watch, looked, offered };
}

test('nothing waits for a source: no tab is listed or looked at', async () => {
  let asked = 0;
  const watch = createSourceWatch({ listJobs: () => [{ id: 'a', state: 'downloading' }, { id: 'b', state: 'waiting', reason: 'network' }], tabs: { query: async () => { asked += 1; return []; } }, resolve: async () => { throw new Error('not expected'); }, offer: async () => {} });
  await watch.tick();
  assert.equal(asked, 0);
});

test('the page is open in a tab and shows a new source: it is offered once, with the tab and document it was seen in', async () => {
  const s = setup({ jobs: [waiting('j1')], tabs: [{ id: 5, url: 'https://site.example/other', status: 'complete' }, { id: 9, url: `${PAGE}#t=12`, status: 'complete' }], pages: { 9: shows('https://cdn.example/new/j1.m3u8') } });
  await s.watch.tick();
  assert.deepEqual(s.looked, [9], 'only the tab showing the job\'s page is looked at');
  assert.deepEqual(s.offered, [['j1', [['https://cdn.example/new/j1.m3u8', 9, 'NEW']]]]);
  await s.watch.tick();
  await s.watch.tick();
  assert.equal(s.offered.length, 1, 'the same address is not offered to the same job again');
});

test('a page still loading is left alone; a page that shows only the old address, or cannot be read, yields no offer', async () => {
  const jobs = [waiting('j1')];
  const tabs = [{ id: 9, url: PAGE, status: 'loading' }];
  const pages = { 9: shows('https://cdn.example/old/j1.m3u8') };
  const s = setup({ jobs, tabs, pages });
  await s.watch.tick();
  assert.deepEqual(s.looked, []);
  tabs[0].status = 'complete';
  await s.watch.tick();
  assert.deepEqual([s.looked, s.offered], [[9], []]);
  pages[9] = new Error('no access');
  await s.watch.tick();
  assert.equal(s.offered.length, 0);
  pages[9] = shows('https://cdn.example/newer/j1.m3u8');
  await s.watch.tick();
  assert.deepEqual(s.offered, [['j1', [['https://cdn.example/newer/j1.m3u8', 9, 'NEW']]]], 'once the page plays again, what it shows is offered');
});

test('an address that was refused as another video is not offered again, but one the page shows later is; starting over forgets what was tried', async () => {
  const jobs = [waiting('j1', { detail: 'not-same-video' })];
  const pages = { 9: shows('https://cdn.example/a.m3u8') };
  const s = setup({ jobs, tabs: [{ id: 9, url: PAGE, status: 'complete' }], pages });
  await s.watch.tick();
  await s.watch.tick();
  assert.equal(s.offered.length, 1);
  pages[9] = shows('https://cdn.example/b.m3u8');
  await s.watch.tick();
  assert.deepEqual(s.offered.map(([, offers]) => offers[0][0]), ['https://cdn.example/a.m3u8', 'https://cdn.example/b.m3u8']);
  jobs[0] = waiting('j1', { phase: 'resolving' });
  await s.watch.tick();
  assert.equal(s.offered.length, 3, 'after starting over, the page\'s video may be taken from the beginning');
});

test('two downloads from one page: the page is read once and both are offered what it shows; more than four candidates are offered four at a time', async () => {
  const video = (n) => ({ key: `0:NEW:v${n}:1`, frameUrl: PAGE, documentId: 'NEW', state: 'ready', options: [{ url: `https://cdn.example/new/${n}.m3u8`, kind: 'hls', evidence: 'observed' }] });
  const s = setup({ jobs: [waiting('j1'), waiting('j2', { videoKey: '0:OLD:v2:1' })], tabs: [{ id: 9, url: PAGE, status: 'complete' }], pages: { 9: { ok: true, videos: [1, 2, 3, 4, 5, 6].map(video) } } });
  await s.watch.tick();
  assert.deepEqual(s.looked, [9]);
  const urls = (id) => s.offered.filter(([job]) => job === id).map(([, offers]) => offers.map((offer) => offer[0].match(/(\d)\.m3u8/)[1]).join(''));
  assert.deepEqual([urls('j1'), urls('j2')], [['1234'], ['1234']]);
  await s.watch.tick();
  assert.deepEqual([urls('j1'), urls('j2')], [['1234', '56'], ['1234', '56']], 'the rest follow on the next look');
  await s.watch.tick();
  assert.equal(s.offered.length, 4);
});

test('asked for one job directly, it answers with what the open page shows now, or nothing', async () => {
  const s = setup({ jobs: [], tabs: [{ id: 9, url: PAGE, status: 'complete' }], pages: { 9: shows('https://cdn.example/new/j1.m3u8') } });
  assert.deepEqual((await s.watch.find(waiting('j1'))).map((offer) => offer.url), ['https://cdn.example/new/j1.m3u8']);
  assert.deepEqual(await s.watch.find(waiting('j1', { pageUrl: 'https://site.example/closed' })), []);
  assert.deepEqual(await s.watch.find(waiting('j1', { pageUrl: 'chrome://settings' })), []);
});
