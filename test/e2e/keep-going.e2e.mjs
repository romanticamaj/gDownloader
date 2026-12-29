// Downloads go on after the browser is restarted, are not lost sight of when the downloads page is
// closed, and do not depend on the service worker staying alive (task 5.3; QUEUE-01/02, E10).
// The real downloads page runs its own engine against the local mock site and saves through Chrome.
// A restart here is the browser process ending and starting again on the same profile, done by the test;
// a restart by a person, with Chrome's own session restore, is on the owner's list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decodeErrors, hasFfmpeg, mediaFixtures, probe } from '../helpers/media-fixtures.mjs';
import { startSite } from '../helpers/mock-site.mjs';
import { BENCH, MOCK_HOSTS, eventually, launchExtension, patched } from './helpers/extension.mjs';

const skip = hasFfmpeg() ? false : 'needs ffmpeg and ffprobe';
const PLAYER = `<script>window.play = async (url) => { document.querySelector('video').src = URL.createObjectURL(new MediaSource()); await (await fetch(url)).text(); };</script><video muted></video>`;

async function world() {
  const fx = mediaFixtures();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'gdl-going-'));
  const saved = path.join(work, 'Downloads');
  const profile = path.join(work, 'profile');
  fs.mkdirSync(saved);
  const site = await startSite();
  site.page('watch', PLAYER, { title: 'Watch' });
  const copy = patched({ hosts: MOCK_HOSTS, add: ['downloads'] });
  const launch = () => launchExtension({ profile, dir: copy, saveTo: saved });
  let ext = await launch();
  { const first = await ext.open('app.html'); await first.getByRole('button', { name: 'English' }).click(); await first.close(); }
  const appPages = () => ext.context.pages().filter((page) => page.url().startsWith(ext.url('app.html')));
  const self = { fx, saved, site, appPages, get ext() { return ext; },
    mount: (name, dir, options) => site.mount(name, path.join(fx.root, dir), options),
    /** Any extension page can read the stored jobs. */
    jobs: (page) => page.evaluate(async () => Object.entries(await chrome.storage.local.get(null)).filter(([key]) => key.startsWith('job:')).map(([, job]) => job)),
    async add(bench, title, url) {
      const answer = await bench.evaluate((request) => chrome.runtime.sendMessage({ type: 'job-enqueue', request }),
        { title, pageUrl: site.url('/p/watch'), videoKey: title, destination: { backend: 'downloads', folder: '' }, details: { container: { value: 'mp4', from: 'manifest' } },
          candidate: { url, kind: 'hls', evidence: 'observed', frameUrl: site.url('/p/watch') } });
      assert.equal(answer?.ok, true, JSON.stringify(answer));
      return answer.job.id;
    },
    parts: () => site.requestsFor(/\/long\/seg-\d+\.ts$/).filter((entry) => entry.status === 200),
    async relaunch() { await ext.close(); ext = await launch(); },
    async close() { await ext.close(); await site.close(); fs.rmSync(copy, { recursive: true, force: true }); fs.rmSync(work, { recursive: true, force: true }); } };
  return self;
}

test('the browser is closed in the middle of a download and started again: the download goes on without anyone opening the downloads page', { skip }, async () => {
  const w = await world();
  try {
    const media = w.mount('long', 'hls-long', { delayMs: 60 });
    const app = await w.ext.open('app.html');
    const bench = await w.ext.open(BENCH);
    const id = await w.add(bench, 'Long lecture', media.url('index.m3u8'));
    assert.ok(await eventually(() => w.parts().length, (count) => count >= 40, 30000) >= 40);
    // A second download that the user paused: a restart must leave it paused.
    const other = w.mount('other', 'hls-ts', { delayMs: 300 });
    const pausedId = await w.add(bench, 'Paused talk', other.url('index.m3u8'));
    await app.locator(`.job[data-id="${pausedId}"] button[data-action="pause"]`).click();
    await eventually(() => w.jobs(bench), (list) => list.find((job) => job.id === pausedId)?.state === 'paused', 10000);
    const before = new Set(w.parts().map((entry) => entry.path)).size;

    await w.relaunch();
    media.set({ delayMs: 0 });
    // Nobody opens anything. The page comes up by itself, behind whatever is in front.
    // Measured: started this way (an unpacked extension given on the command line), Chromium announces the extension as
    // installed, not the browser as started. The listener for a started browser is the same function; it is on the owner's list.
    assert.equal(await eventually(() => w.appPages().length, (count) => count === 1, 30000), 1, 'the downloads page was opened by the extension');
    const page = w.appPages()[0];
    assert.equal(await page.evaluate(async () => (await chrome.tabs.getCurrent()).active), false, 'not in front');
    const done = await eventually(async () => (await w.jobs(page)).find((job) => job.id === id), (job) => job?.state === 'completed' || job?.state === 'failed', 120000);
    assert.deepEqual([done.state, done.reason], ['completed', null]);
    assert.equal((await w.jobs(page)).find((job) => job.id === pausedId).state, 'paused', 'what the user paused stays paused');
    const total = w.parts().length;
    // Up to 15 finished parts since the last checkpoint, 3 in flight, and two fetched again as proof.
    assert.ok(total <= 324 + 20, `${total} part requests for 324 parts (${before} were done before the restart)`);
    assert.ok(before >= 40);
    const file = path.join(w.saved, done.receipt.name);
    assert.deepEqual([Math.round(probe(file).seconds), decodeErrors(file)], [649, 0]);
    assert.equal(w.appPages().length, 1, 'and only one');
    assert.deepEqual(w.ext.problems, []);
  } finally { await w.close(); }
});

test('a browser started with nothing unfinished opens no page', async () => {
  const w = await world();
  try {
    const bench = await w.ext.open(BENCH);
    await bench.evaluate(() => chrome.storage.local.set({ 'job:old': { id: 'old', state: 'completed', phase: 'exporting', epoch: 1, order: 1, key: 'k', title: 'Old', destination: { backend: 'downloads' } },
      'job:held': { id: 'held', state: 'paused', phase: 'downloading', epoch: 1, order: 2, key: 'k2', title: 'Held', destination: { backend: 'downloads' } } }));
    await w.relaunch();
    await new Promise((resolve) => setTimeout(resolve, 4000));
    assert.equal(w.appPages().length, 0);
  } finally { await w.close(); }
});

test('the downloads page is closed in the middle: the panel says downloads are standing still and its button brings them back', { skip }, async () => {
  const w = await world();
  try {
    const media = w.mount('long', 'hls-long', { delayMs: 60 });
    const app = await w.ext.open('app.html');
    const bench = await w.ext.open(BENCH);
    const id = await w.add(bench, 'Long lecture', media.url('index.m3u8'));
    assert.ok(await eventually(() => w.parts().length, (count) => count >= 30, 30000) >= 30);
    const watch = await w.ext.context.newPage();
    await watch.goto(w.site.url('/p/watch'), { waitUntil: 'domcontentloaded' });
    const tabId = await w.ext.tabId(bench, watch);
    const openPanel = async () => { const panel = await w.ext.context.newPage(); await panel.goto(w.ext.url(`panel.html?tab=${tabId}`)); await panel.locator('#panel[data-settled="true"]').waitFor(); return panel; };
    // While the page is open and working, the panel has nothing to say about it.
    let panel = await openPanel();
    assert.equal(await panel.locator('[data-notice="stalled"]').count(), 0);
    await panel.close();

    await app.close();
    await new Promise((resolve) => setTimeout(resolve, 600));
    const whileClosed = w.parts().length;
    panel = await openPanel();
    const notice = panel.locator('[data-notice="stalled"]');
    assert.equal(await notice.count(), 1);
    assert.match(await notice.textContent(), /1 download is standing still because the downloads page is closed/);
    assert.equal(w.parts().length, whileClosed, 'nothing downloads meanwhile');
    media.set({ delayMs: 0 });
    await notice.getByRole('button', { name: 'Continue downloading' }).click();
    assert.equal(await eventually(() => w.appPages().length, (count) => count === 1, 15000), 1);
    assert.equal(await eventually(() => notice.count(), (count) => count === 0, 10000), 0, 'the notice goes once the page is back');
    const done = await eventually(async () => (await w.jobs(panel)).find((job) => job.id === id), (job) => job?.state === 'completed' || job?.state === 'failed', 120000);
    assert.deepEqual([done.state, done.reason], ['completed', null]);
    assert.equal(decodeErrors(path.join(w.saved, done.receipt.name)), 0);
    assert.deepEqual(w.ext.problems, []);
  } finally { await w.close(); }
});

test('the service worker is stopped in the middle: the download is not disturbed, and the panel can still hand over another', { skip }, async () => {
  const w = await world();
  try {
    const media = w.mount('long', 'hls-long', { delayMs: 25 });
    const second = w.mount('stream', 'hls-ts');
    const app = await w.ext.open('app.html');
    const bench = await w.ext.open(BENCH);
    const id = await w.add(bench, 'Long lecture', media.url('index.m3u8'));
    assert.ok(await eventually(() => w.parts().length, (count) => count >= 30, 30000) >= 30);
    const stopped = await w.ext.stopWorker(app);
    assert.equal(stopped.gone, true, 'the worker is gone');
    const at = w.parts().length;
    assert.ok(await eventually(() => w.parts().length, (count) => count >= at + 30, 30000) >= at + 30, 'parts keep arriving with no worker');
    assert.equal((await w.jobs(app)).find((job) => job.id === id).epoch, 1, 'the same run, not a new start');
    // A video on a page, added from the panel: the worker is woken by the panel's own message.
    const watch = await w.ext.context.newPage();
    await watch.goto(w.site.url('/p/watch'), { waitUntil: 'domcontentloaded' });
    await watch.evaluate((url) => window.play(url), second.url('index.m3u8'));
    const tabId = await w.ext.tabId(bench, watch);
    const panel = await w.ext.context.newPage();
    await panel.goto(w.ext.url(`panel.html?tab=${tabId}`));
    await panel.locator('#panel[data-settled="true"]').waitFor();
    await panel.locator('button[data-action="download"]').first().click();
    media.set({ delayMs: 0 });
    const all = await eventually(() => w.jobs(app), (list) => list.length === 2 && list.every((job) => ['completed', 'failed', 'waiting'].includes(job.state)), 120000);
    assert.deepEqual(all.map((job) => [job.state, job.reason]), [['completed', null], ['completed', null]]);
    assert.equal(w.appPages().length, 1);
    assert.deepEqual(w.ext.problems, []);
  } finally { await w.close(); }
});
