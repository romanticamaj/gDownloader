// The downloads page as the list of everything (task 4.1, E22, QUEUE-03): queued, running,
// waiting, failed and finished downloads; the same list after the browser restarts; the
// order of the queue; removing history without touching files; a file moved afterwards.
// Everything goes through the real page and its engine; files are read back from disk.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hasFfmpeg, mediaFixtures } from '../helpers/media-fixtures.mjs';
import { startSite } from '../helpers/mock-site.mjs';
import { BENCH, MOCK_HOSTS, eventually, launchExtension, patched } from './helpers/extension.mjs';

const skip = hasFfmpeg() ? false : 'needs ffmpeg and ffprobe';
const tree = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).filter((name) => fs.statSync(path.join(dir, name)).isFile()).sort();

async function world() {
  const fx = mediaFixtures();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'gdl-list-'));
  const saved = path.join(work, 'Downloads');
  fs.mkdirSync(saved);
  const site = await startSite();
  site.page('watch', '<h1>Watch</h1>');
  const copy = patched({ hosts: MOCK_HOSTS, add: ['downloads'] });
  const self = { fx, saved, site, ext: null, app: null, bench: null,
    mount: (name, dir, options) => site.mount(name, path.join(fx.root, dir), options),
    async launch() {
      self.ext = await launchExtension({ profile: path.join(work, 'profile'), dir: copy, saveTo: saved });
      self.app = await self.ext.open('app.html');
      await self.app.getByRole('button', { name: 'English' }).click();
      self.bench = await self.ext.open(BENCH);
      await self.app.bringToFront();
    },
    // As the panel does: a message from another page of the extension to the engine on the downloads page.
    async add(title, url, kind = 'hls') {
      const answer = await self.bench.evaluate((request) => chrome.runtime.sendMessage({ type: 'job-enqueue', request }),
        { title, pageUrl: site.url('/p/watch'), videoKey: title, destination: { backend: 'downloads', folder: '' }, details: { container: { value: 'mp4', from: 'manifest' } },
          candidate: { url, kind, evidence: 'observed', frameUrl: site.url('/p/watch') } });
      assert.equal(answer?.ok, true, JSON.stringify(answer));
      return answer.job.id;
    },
    rows: (page = self.app) => page.locator('.job').evaluateAll((nodes) => nodes.map((node) => ({ id: node.dataset.id, state: node.dataset.state, file: node.dataset.file ?? null, title: node.querySelector('.job-title').textContent }))),
    row: (id) => self.app.locator(`.job[data-id="${id}"]`),
    async show(route) { await self.app.goto(self.ext.url(`app.html#${route}`)); await self.app.locator('#app[data-ready="true"]').waitFor(); },
    stored: () => self.app.evaluate(async () => Object.entries(await chrome.storage.local.get(null)).filter(([key]) => key.startsWith('job:')).map(([, job]) => job).sort((a, b) => a.order - b.order)),
    async close() { await self.ext?.close(); await site.close(); fs.rmSync(copy, { recursive: true, force: true }); fs.rmSync(work, { recursive: true, force: true }); } };
  await self.launch();
  return self;
}
const stateOf = (jobs, id) => { const job = jobs.find((item) => item.id === id); return job ? [job.state, job.reason, job.detail] : null; };
const RUNNING = ['queued', 'resolving', 'downloading', 'assembling', 'exporting'];

test('E22: every kind of entry is listed with its typed state, and the list is the same after the browser restarts', { skip }, async () => {
  const w = await world();
  try {
    const file = w.mount('file', 'file');
    const refused = w.mount('refused', 'hls-ts');
    for (let n = 0; n < 40; n += 1) refused.fail(/seg-/, { status: 403 });
    const broken = w.mount('broken', 'other');
    const slow = ['a', 'b', 'c', 'd'].map((name) => w.mount(`slow-${name}`, 'hls-ts', { delayMs: 700 }));

    const done = await w.add('Finished clip', file.url('clip.mp4'), 'file');
    const stuck = await w.add('Refused by the server', refused.url('index.m3u8'));
    const bad = await w.add('Old format', broken.url('old.m3u8'));
    assert.deepEqual(await eventually(async () => [stateOf(await w.stored(), done), stateOf(await w.stored(), stuck), stateOf(await w.stored(), bad)], (states) => states.every((state) => state && !RUNNING.includes(state[0])), 30000),
      [['completed', null, null], ['waiting', 'source', 'access-denied'], ['failed', 'assembly', 'unsupported-codec']]);
    const [runA, runB, waitC, toPause] = [await w.add('Long one', slow[0].url('index.m3u8')), await w.add('Long two', slow[1].url('index.m3u8')), await w.add('Third in line', slow[2].url('index.m3u8')), await w.add('Set aside', slow[3].url('index.m3u8'))];
    await w.show('queue');
    await w.row(toPause).locator('button[data-action="pause"]').click();
    const expectQueue = async () => (await w.rows()).map((row) => [row.title, row.state]);
    assert.deepEqual(await eventually(expectQueue, (rows) => rows.find((row) => row[0] === 'Set aside')?.[1] === 'paused' && rows.filter((row) => row[1] === 'downloading').length === 2),
      [['Refused by the server', 'waiting'], ['Old format', 'failed'], ['Long one', 'downloading'], ['Long two', 'downloading'], ['Third in line', 'queued'], ['Set aside', 'paused']]);
    // Each entry says where it came from and where it is going; the page it came from can be opened again.
    assert.equal(await w.row(runA).locator('button[data-action="open-page"]').textContent(), new URL(w.site.url('/')).host);
    assert.match(await w.row(runA).locator('.job-dest').textContent(), /Downloads/);
    assert.match(await w.row(stuck).locator('.job-note').textContent(), /expired or was refused/);
    assert.match(await w.row(bad).locator('.job-note').textContent(), /could not be converted/);
    await w.show('history');
    assert.deepEqual((await w.rows()).map((row) => [row.title, row.state]), [['Finished clip', 'completed']]);

    const before = await w.stored();
    await w.ext.close();
    await w.launch();
    await w.show('queue');
    const after = await w.stored();
    assert.deepEqual(after.map((job) => [job.id, job.title, job.fileName]), before.map((job) => [job.id, job.title, job.fileName]), 'the same entries, in the same order, under the same names');
    for (const id of [done, stuck, bad, toPause]) assert.deepEqual(stateOf(after, id), stateOf(before, id), `unchanged: ${before.find((job) => job.id === id).title}`);
    for (const id of [runA, runB, waitC]) assert.ok(RUNNING.includes(stateOf(after, id)[0]), `still on its way: ${stateOf(after, id)}`);
    assert.deepEqual((await w.rows()).map((row) => row.title), ['Refused by the server', 'Old format', 'Long one', 'Long two', 'Third in line', 'Set aside']);
    assert.match(await w.row(stuck).locator('.job-note').textContent(), /expired or was refused/, 'the reason is still told');
    // Let the slow ones through: what was interrupted by the restart finishes with the parts it had.
    for (const mount of slow) mount.set({ delayMs: 0 });
    await w.row(toPause).locator('button[data-action="resume"]').click();
    const final = await eventually(() => w.stored(), (jobs) => [runA, runB, waitC, toPause].every((id) => stateOf(jobs, id)[0] === 'completed'), 60000);
    assert.deepEqual([runA, runB, waitC, toPause].map((id) => stateOf(final, id)[0]), ['completed', 'completed', 'completed', 'completed']);
    assert.equal(tree(w.saved).length, 5);
    assert.deepEqual(w.ext.problems, []);
  } finally { await w.close(); }
});

test('the queue can be reordered, and the order decides what starts next', { skip }, async () => {
  const w = await world();
  try {
    const slow = ['a', 'b', 'c', 'd', 'e'].map((name) => w.mount(`slow-${name}`, 'hls-ts', { delayMs: 700 }));
    const ids = [];
    for (const [index, title] of ['One', 'Two', 'Three', 'Four', 'Five'].entries()) ids.push(await w.add(title, slow[index].url('index.m3u8')));
    await w.show('queue');
    const queued = async () => (await w.rows()).filter((row) => row.state === 'queued').map((row) => row.title);
    assert.deepEqual(await eventually(queued, (titles) => titles.length === 3), ['Three', 'Four', 'Five']);
    assert.equal(await w.row(ids[2]).locator('button[data-action="move-up"]').isDisabled(), true, 'the first in line cannot go further up');
    assert.equal(await w.row(ids[4]).locator('button[data-action="move-down"]').isDisabled(), true);
    assert.equal(await w.row(ids[0]).locator('button[data-action="move-up"]').count(), 0, 'a running download is not in the line');
    await w.row(ids[4]).locator('button[data-action="move-up"]').click();
    assert.deepEqual(await eventually(queued, (titles) => titles[1] === 'Five'), ['Three', 'Five', 'Four']);
    await w.row(ids[4]).locator('button[data-action="move-up"]').click();
    assert.deepEqual(await eventually(queued, (titles) => titles[0] === 'Five'), ['Five', 'Three', 'Four']);
    // The order is kept by the page that runs downloads, not by this view: it is the same after a reload.
    await w.app.reload();
    await w.app.locator('#app[data-ready="true"]').waitFor();
    assert.deepEqual(await eventually(queued, (titles) => titles.length === 3), ['Five', 'Three', 'Four']);
    for (const mount of slow) mount.set({ delayMs: 0 });
    const final = await eventually(() => w.stored(), (jobs) => jobs.every((job) => job.state === 'completed'), 60000);
    assert.deepEqual(final.map((job) => job.state), Array(5).fill('completed'));
    const order = [...final].sort((a, b) => a.finishedAt - b.finishedAt).map((job) => job.title);
    assert.ok(order.indexOf('Five') < order.indexOf('Four'), `Five was moved ahead of Four: ${order}`);
  } finally { await w.close(); }
});

test('history: removing entries never touches the files, and a file moved afterwards is shown as moved, not as a failed download', { skip }, async () => {
  const w = await world();
  try {
    const file = w.mount('file', 'file');
    const stream = w.mount('stream', 'hls-ts');
    const first = await w.add('Keep me', file.url('clip.mp4'), 'file');
    const second = await w.add('Move me', stream.url('index.m3u8'));
    const third = await w.add('Another', stream.url('low.m3u8'));
    const jobs = await eventually(() => w.stored(), (list) => list.length === 3 && list.every((job) => job.state === 'completed'), 60000);
    assert.deepEqual(jobs.map((job) => job.state), ['completed', 'completed', 'completed']);
    const files = tree(w.saved);
    assert.equal(files.length, 3);
    await w.show('history');
    assert.deepEqual((await w.rows()).map((row) => [row.title, row.state, row.file]), [['Keep me', 'completed', 'present'], ['Move me', 'completed', 'present'], ['Another', 'completed', 'present']]);
    assert.equal(await w.row(second).locator('button[data-action="reveal"]').count(), 1);
    assert.match(await w.row(second).locator('.path').first().textContent(), /^Downloads\/Move me\.mp4$/);

    // The user tidies up outside the browser.
    fs.renameSync(path.join(w.saved, 'Move me.mp4'), path.join(w.saved, 'Renamed elsewhere.mp4'));
    await w.app.reload();
    await w.app.locator('#app[data-ready="true"]').waitFor();
    // Chrome looks for a saved file at most once in about ten seconds, so the list learns of it within a few of those.
    const moved = await eventually(() => w.rows(), (rows) => rows.find((row) => row.title === 'Move me')?.file === 'missing', 45000);
    assert.deepEqual(moved.map((row) => [row.title, row.state, row.file]), [['Keep me', 'completed', 'present'], ['Move me', 'completed', 'missing'], ['Another', 'completed', 'present']]);
    assert.match(await w.row(second).textContent(), /moved, renamed or deleted/);
    assert.equal(await w.row(second).locator('button[data-action="reveal"]').count(), 0, 'there is nothing to show');
    assert.equal((await w.stored()).find((job) => job.id === second).state, 'completed', 'the download itself is not turned into a failure');

    await w.row(first).locator('button[data-action="remove"]').click();
    assert.deepEqual(await eventually(async () => (await w.rows()).map((row) => row.title), (titles) => titles.length === 2), ['Move me', 'Another']);
    await w.app.locator('button[data-action="clear-history"]').click();
    assert.deepEqual(await eventually(() => w.rows(), (rows) => rows.length === 0), []);
    assert.deepEqual(await w.stored(), []);
    assert.deepEqual(tree(w.saved), ['Another.mp4', 'Keep me.mp4', 'Renamed elsewhere.mp4'], 'every file is still there');
    assert.equal(await w.app.locator('.empty h3').textContent(), 'No finished downloads yet');
    assert.deepEqual(w.ext.problems, []);
    void third;
  } finally { await w.close(); }
});
