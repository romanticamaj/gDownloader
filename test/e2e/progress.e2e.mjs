// Progress, speed, time left and the controls of a running download (task 4.2; QUEUE-03 and the
// during-transfer half of INFO-02 / E21: time left only from measured speed, an estimate shown as one).
// The real downloads page drives its own engine against the local mock site; what the row
// says is compared with what the server was asked for and with the file that arrives.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decodeErrors, hasFfmpeg, mediaFixtures, probe } from '../helpers/media-fixtures.mjs';
import { startSite } from '../helpers/mock-site.mjs';
import { BENCH, MOCK_HOSTS, eventually, launchExtension, patched } from './helpers/extension.mjs';

const skip = hasFfmpeg() ? false : 'needs ffmpeg and ffprobe';

async function world() {
  const fx = mediaFixtures();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'gdl-progress-'));
  const saved = path.join(work, 'Downloads');
  fs.mkdirSync(saved);
  const site = await startSite();
  site.page('watch', '<h1>Watch</h1>');
  const copy = patched({ hosts: MOCK_HOSTS, add: ['downloads'] });
  const ext = await launchExtension({ profile: path.join(work, 'profile'), dir: copy, saveTo: saved });
  const app = await ext.open('app.html');
  await app.getByRole('button', { name: 'English' }).click();
  const bench = await ext.open(BENCH);
  await app.bringToFront();
  const self = { fx, saved, site, ext, app,
    mount: (name, dir, options) => site.mount(name, path.join(fx.root, dir), options),
    async add(title, url, kind = 'hls', extra = {}) {
      const answer = await bench.evaluate((request) => chrome.runtime.sendMessage({ type: 'job-enqueue', request }),
        { title, pageUrl: site.url('/p/watch'), videoKey: title, destination: { backend: 'downloads', folder: '' }, details: { container: { value: 'mp4', from: 'manifest' } },
          candidate: { url, kind, evidence: 'observed', frameUrl: site.url('/p/watch') }, ...extra });
      assert.equal(answer?.ok, true, JSON.stringify(answer));
      return answer.job.id;
    },
    // What one row says: its state, the text of its progress, and the rail as drawn.
    read: (id) => app.locator(`.job[data-id="${id}"]`).evaluate((row) => {
      const rail = row.querySelector('.rail');
      const cells = rail ? [...rail.querySelectorAll('i')].map((cell) => Number(cell.style.getPropertyValue('--v'))) : [];
      const text = [...row.querySelectorAll('[data-progress]')].map((node) => node.textContent);
      const number = (pattern) => { const found = text.join(' | ').match(pattern); return found ? found.slice(1).map(Number) : null; };
      return { state: row.dataset.state, text, cells, filled: cells.filter((value) => value === 1).length, label: rail?.getAttribute('aria-label') ?? null,
        parts: number(/(\d+) of (\d+) parts/), kept: number(/(\d+) parts kept from before/)?.[0] ?? null,
        rate: text.find((item) => /\/s/.test(item)) ?? null, left: text.find((item) => /left/.test(item)) ?? null };
    }).catch(() => null),
    async close() { await ext.close(); await site.close(); fs.rmSync(copy, { recursive: true, force: true }); fs.rmSync(work, { recursive: true, force: true }); } };
  return self;
}

test('a running download says how far it is, how fast, and about how long is left; pausing keeps the picture and resuming says what was kept', { skip }, async () => {
  const w = await world();
  try {
    const long = w.mount('long', 'hls-long', { delayMs: 90 });
    // The size the panel would have estimated beforehand, as a range around the true transfer.
    const dir = path.join(w.fx.root, 'hls-long');
    const transfer = fs.readdirSync(dir).filter((name) => name.endsWith('.ts')).reduce((sum, name) => sum + fs.statSync(path.join(dir, name)).size, 0);
    const id = await w.add('Long lecture', long.url('index.m3u8'), 'hls', { estimate: { bytes: transfer, low: Math.round(transfer * 0.9), high: Math.round(transfer * 1.1) } });
    const queuedOrLater = await eventually(() => w.read(id), (row) => row !== null, 5000);
    assert.ok(queuedOrLater, 'the row is listed');

    // Running: parts counted against the playlist's total, bytes so far, and after a moment a speed and a time left.
    const running = await eventually(() => w.read(id), (row) => row?.state === 'downloading' && row.parts?.[0] >= 30 && row.rate && row.left, 20000);
    assert.equal(running.state, 'downloading', JSON.stringify(running));
    assert.ok(running.parts, `the row counts parts: ${JSON.stringify(running)}`);
    assert.equal(running.parts[1], 324, 'the total is the playlist\'s');
    assert.ok(running.parts[0] >= 30 && running.parts[0] < 324, JSON.stringify(running.text));
    assert.match(running.text.join(' | '), /\d+(\.\d+)? (KB|MB) so far, about \d+(\.\d+)? MB to \d+(\.\d+)? MB in all/, 'a stream\'s size is not known: the estimate made beforehand is shown as a range, labelled as such');
    assert.match(running.rate, /^\d+(\.\d+)? (KB|MB)\/s, about \d+:\d\d left$/);
    assert.equal(running.cells.length, 48);
    assert.ok(running.filled >= 3 && running.filled < 48, `the rail follows the parts: ${running.filled}`);
    assert.match(running.label, /^Parts on disk: \d+%$/);

    // The row is updated in place: a control under the pointer is the same element a second later, with new numbers beside it.
    await w.app.locator(`.job[data-id="${id}"] button[data-action="pause"]`).evaluate((button) => { button.dataset.same = 'yes'; button.focus(); });
    const later = await eventually(() => w.read(id), (row) => row?.parts?.[0] > running.parts[0] + 5, 10000);
    assert.ok(later.parts[0] > running.parts[0] + 5, 'the numbers moved');
    assert.deepEqual(await w.app.evaluate(() => [document.activeElement?.dataset.action, document.activeElement?.dataset.same]), ['pause', 'yes'], 'focus stayed where it was');

    // Pause: requests stop; the row keeps showing what is on disk.
    await w.app.locator(`.job[data-id="${id}"] button[data-action="pause"]`).click();
    const stopping = await eventually(() => w.read(id), (row) => row?.state === 'paused' && row.parts, 10000);
    assert.equal(stopping.rate, null, 'no speed is shown from the moment it is paused');
    // Parts that were being written when it was paused may still land; then the row says what is on disk.
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const paused = await w.read(id);
    assert.equal(paused.state, 'paused', JSON.stringify(paused));
    assert.ok(paused.parts[0] >= later.parts[0] && paused.parts[0] < 324, JSON.stringify(paused.text));
    assert.equal(paused.rate, null, 'no speed is shown for a download that is not running');
    assert.ok(paused.filled >= later.filled - 1, 'the rail did not empty');
    await new Promise((resolve) => setTimeout(resolve, 600));
    const asked = w.site.requestsFor(/\/long\/seg-/).length;
    await new Promise((resolve) => setTimeout(resolve, 1200));
    assert.equal(w.site.requestsFor(/\/long\/seg-/).length, asked, 'nothing more is asked for while paused');

    // The page is loaded again: the paused row is drawn from what is on disk.
    await w.app.reload();
    await w.app.locator('#app[data-ready="true"]').waitFor();
    const reloaded = await eventually(() => w.read(id), (row) => row?.state === 'paused' && row.parts, 10000);
    assert.deepEqual(reloaded.parts, paused.parts, JSON.stringify(reloaded));
    assert.ok(reloaded.filled >= paused.filled - 1);

    // Resume: only what is missing is fetched, and the row says how much was kept.
    w.site.clearRequests();
    await w.app.locator(`.job[data-id="${id}"] button[data-action="resume"]`).click();
    const resumed = await eventually(() => w.read(id), (row) => row?.state === 'downloading' && row.kept !== null, 15000);
    assert.equal(resumed.kept, paused.parts[0], JSON.stringify(resumed));
    assert.ok(resumed.parts[0] >= paused.parts[0]);

    const stored = () => w.app.evaluate(async (jobId) => (await chrome.storage.local.get(`job:${jobId}`))[`job:${jobId}`], id);
    const done = await eventually(stored, (job) => job?.state === 'completed', 90000);
    assert.equal(done.state, 'completed', JSON.stringify([done.state, done.reason, done.detail]));
    const fetched = w.site.requestsFor(/\/long\/seg-\d+\.ts/).length;
    // Two kept parts are fetched once more, the latest and the earliest, to prove the source is still the same video.
    assert.ok(fetched <= 324 - paused.parts[0] + 2, `after resuming, ${fetched} parts were fetched for ${324 - paused.parts[0]} missing`);
    const file = path.join(w.saved, done.receipt.name);
    assert.equal(fs.statSync(file).size, done.receipt.bytes);
    const made = probe(file);
    const listed = fs.readFileSync(path.join(w.fx.root, 'hls-long', 'index.m3u8'), 'utf8').match(/#EXTINF:[\d.]+/g).reduce((sum, line) => sum + Number(line.slice(8)), 0);
    assert.ok(Math.abs(made.seconds - listed) < 0.5, `the whole length is there: ${made.seconds} of ${listed}`);
    assert.ok(made.video && made.audio, 'with picture and sound');
    assert.equal(decodeErrors(file), 0, 'the saved file decodes from start to end without an error');
    assert.deepEqual(w.ext.problems, []);
  } finally {
    await w.close();
  }
});

test('a single file shows bytes against its size; cancelling a running download removes the row and its parts', { skip }, async () => {
  const w = await world();
  try {
    // A file served slowly in ranges: its size is known from the server.
    const file = w.mount('file', 'file', { delayMs: 400 });
    const id = await w.add('One file', file.url('clip.mp4'), 'file');
    const seen = [];
    const done = await eventually(async () => { const row = await w.read(id); if (row) seen.push(row); return w.app.evaluate(async (jobId) => (await chrome.storage.local.get(`job:${jobId}`))[`job:${jobId}`], id); },
      (job) => job?.state === 'completed', 60000);
    assert.equal(done.state, 'completed', JSON.stringify([done.state, done.reason, done.detail]));
    const sized = seen.filter((row) => row.state === 'downloading' && row.text.some((text) => / of \d+(\.\d+)? (KB|MB)$/.test(text)));
    assert.ok(sized.length > 0, `bytes were shown against the file's size: ${JSON.stringify(seen.map((row) => row.text))}`);
    assert.ok(seen.every((row) => !row.text.some((text) => /parts/.test(text)) || row.parts[1] > 1), 'a single file is not called "1 part"');

    // A long stream, cancelled part-way: the row goes to history as cancelled and nothing stays staged.
    const long = w.mount('long', 'hls-long', { delayMs: 60 });
    const second = await w.add('Cancelled', long.url('index.m3u8'));
    await eventually(() => w.read(second), (row) => row?.parts?.[0] >= 10, 20000);
    await w.app.locator(`.job[data-id="${second}"] button[data-action="cancel"]`).click();
    const gone = await eventually(() => w.app.locator(`.job[data-id="${second}"]`).count(), (count) => count === 0, 10000);
    assert.equal(gone, 0, 'a cancelled download leaves the queue');
    const staged = await eventually(() => w.app.evaluate(async (jobId) => {
      const root = await navigator.storage.getDirectory();
      try { const stage = await root.getDirectoryHandle('stage'); await stage.getDirectoryHandle(jobId); return 'there'; } catch { return 'gone'; }
    }, second), (value) => value === 'gone', 10000);
    assert.equal(staged, 'gone', 'its parts were removed');
    assert.deepEqual(w.ext.problems, []);
  } finally {
    await w.close();
  }
});
