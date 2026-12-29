// Running out of room, measured in Chromium (task 5.2; E17 and the quota half of the task).
//  1. The real extension: a file known to be larger than the room the browser reports is not started.
//  2. The browser refuses a write in the middle of a download. Chromium does not enforce a quota on an
//     extension that holds `unlimitedStorage` (measured: with the permission a write past the limit
//     succeeds), so this one case runs on a copy without that permission. The code under test is the same.
//  3. The disk the file is saved to is full: a small disk image, mounted for the test (macOS only).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decodeErrors, hasFfmpeg, mediaFixtures, probe } from '../helpers/media-fixtures.mjs';
import { startSite } from '../helpers/mock-site.mjs';
import { BENCH, MOCK_HOSTS, eventually, launchExtension, patched } from './helpers/extension.mjs';

const skip = hasFfmpeg() ? false : 'needs ffmpeg and ffprobe';
const canMount = process.platform === 'darwin' && spawnSync('hdiutil', ['help'], { stdio: 'ignore' }).status === 0;

async function world({ without = [], saveTo = null } = {}) {
  const fx = mediaFixtures();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'gdl-space-'));
  const saved = saveTo ?? path.join(work, 'Downloads');
  fs.mkdirSync(saved, { recursive: true });
  const site = await startSite();
  site.page('watch', '<h1>Watch</h1>');
  const copy = patched({ hosts: MOCK_HOSTS, add: ['downloads'], without });
  const ext = await launchExtension({ profile: path.join(work, 'profile'), dir: copy, saveTo: saved });
  const app = await ext.open('app.html');
  await app.getByRole('button', { name: 'English' }).click();
  const bench = await ext.open(BENCH);
  await app.bringToFront();
  const cdp = await ext.context.newCDPSession(app);
  const origin = `chrome-extension://${new URL(app.url()).host}`;
  const job = async (id) => (await app.evaluate(async (key) => (await chrome.storage.local.get(key))[key], `job:${id}`)) ?? null;
  return { fx, work, saved, site, ext, app, job,
    mount: (name, dir, options) => site.mount(name, path.join(fx.root, dir), options),
    /** bytes: the most the browser lets the extension store; null lifts the limit again. */
    quota: (bytes) => cdp.send('Storage.overrideQuotaForOrigin', bytes === null ? { origin } : { origin, quotaSize: bytes }),
    usage: () => app.evaluate(async () => (await navigator.storage.estimate()).usage),
    async add(title, url, kind) {
      const answer = await bench.evaluate((request) => chrome.runtime.sendMessage({ type: 'job-enqueue', request }),
        { title, pageUrl: site.url('/p/watch'), videoKey: title, destination: { backend: 'downloads', folder: '' }, details: { container: { value: 'mp4', from: 'manifest' } },
          candidate: { url, kind, evidence: 'observed', frameUrl: site.url('/p/watch') } });
      assert.equal(answer?.ok, true, JSON.stringify(answer));
      return answer.job.id;
    },
    stopped: (id, ms = 60000) => eventually(() => job(id), (found) => ['waiting', 'failed', 'completed'].includes(found?.state), ms),
    row: (id) => app.locator(`.job[data-id="${id}"]`),
    async close() { await ext.close(); await site.close(); fs.rmSync(copy, { recursive: true, force: true }); fs.rmSync(work, { recursive: true, force: true }); } };
}

test('a file larger than the room the browser reports is not started; with room it downloads whole', async () => {
  const w = await world();
  try {
    const file = w.mount('file', 'file');
    const size = fs.statSync(path.join(w.fx.root, 'file/clip.mp4')).size;
    await w.quota((await w.usage()) + Math.round(size / 3));
    const id = await w.add('Clip', file.url('clip.mp4'), 'file');
    const held = await w.stopped(id);
    assert.deepEqual([held.state, held.reason, held.detail], ['waiting', 'quota', 'space']);
    const asked = w.site.requestsFor(/clip\.mp4$/).filter((entry) => entry.status === 200 || entry.status === 206);
    assert.ok(asked.reduce((sum, entry) => sum + entry.bytes, 0) < 4096, `the file itself was not fetched: ${asked.map((entry) => `${entry.range}:${entry.bytes}`)}`);
    assert.match(await w.row(id).textContent(), /larger than the free space the browser has for it/);
    assert.deepEqual(fs.readdirSync(w.saved), []);
    await w.quota(null);
    await w.row(id).locator('button[data-action="resolve-wait"]').click();
    const done = await eventually(() => w.job(id), (found) => found?.state === 'completed' || found?.state === 'failed', 60000);
    assert.deepEqual([done.state, done.reason], ['completed', null]);
    assert.equal(Buffer.compare(fs.readFileSync(path.join(w.saved, done.receipt.name)), fs.readFileSync(path.join(w.fx.root, 'file/clip.mp4'))), 0, 'byte for byte');
    assert.deepEqual(w.ext.problems, []);
  } finally { await w.close(); }
});

test('the browser refuses a write in the middle: the row says there is no room, the parts are kept, and with room it goes on without fetching them again', { skip }, async () => {
  const w = await world({ without: ['unlimitedStorage'] });
  try {
    const media = w.mount('long', 'hls-long');
    await w.quota((await w.usage()) + 6_000_000);
    const id = await w.add('Long lecture', media.url('index.m3u8'), 'hls');
    const held = await w.stopped(id, 90000);
    assert.deepEqual([held.state, held.reason, held.detail], ['waiting', 'quota', null]);
    assert.match(await w.row(id).textContent(), /no room left for the next part/);
    const got = new Set(w.site.requestsFor(/seg-\d+\.ts$/).filter((entry) => entry.status === 200).map((entry) => entry.path));
    assert.ok(got.size > 20 && got.size < 324, `stopped part of the way: ${got.size} of 324`);
    // The item by itself: in the row's whole text the number runs into whatever stands before it.
    // What is on disk is read once the run has let go; until then the row says what the run last said.
    const count = async () => Number((await w.row(id).locator('span', { hasText: /^\d+ of 324 parts$/ }).first().textContent()).match(/^(\d+) of/)[1]);
    const since = Date.now();
    const kept = await eventually(count, (n) => n > 20, 8000);
    if (process.env.GD_TIMING) console.log(`# the row showed the parts on disk ${Date.now() - since} ms after the job stopped`);
    assert.ok(kept > 20, `the row counts the parts on disk: ${kept}`);
    w.site.clearRequests();
    await w.quota(null);
    await w.row(id).locator('button[data-action="resolve-wait"]').click();
    const done = await eventually(() => w.job(id), (found) => found?.state === 'completed' || found?.state === 'failed', 120000);
    assert.deepEqual([done.state, done.reason, done.detail], ['completed', null, null]);
    const after = w.site.requestsFor(/seg-\d+\.ts$/).length;
    assert.ok(after <= 324 - kept + 2, `${after} parts fetched for ${324 - kept} missing (two more as proof)`);
    const made = path.join(w.saved, done.receipt.name);
    assert.deepEqual([Math.round(probe(made).seconds), decodeErrors(made)], [649, 0]);
    assert.deepEqual(w.ext.problems, []);
  } finally { await w.close(); }
});

test('the disk the file goes to is full: nothing is left under the file\'s name, the parts are kept, and after room is made the same parts are saved', { skip: skip || (canMount ? false : 'needs macOS hdiutil to mount a small disk') }, async () => {
  const hold = fs.mkdtempSync(path.join(os.tmpdir(), 'gdl-disk-'));
  const image = path.join(hold, 'small.dmg');
  const volume = path.join(hold, 'volume');
  fs.mkdirSync(volume);
  execFileSync('hdiutil', ['create', '-size', '8m', '-fs', 'HFS+', '-volname', 'gdlsmall', '-quiet', image]);
  execFileSync('hdiutil', ['attach', image, '-nobrowse', '-mountpoint', volume, '-quiet']);
  let w = null;
  try {
    const target = path.join(volume, 'Downloads');
    // All but about 150 kB of the disk is taken by something else.
    fs.mkdirSync(target);
    const free = fs.statfsSync(volume);
    const filler = path.join(volume, 'other-things.bin');
    fs.writeFileSync(filler, Buffer.alloc(Number(free.bavail) * Number(free.bsize) - 150_000));
    w = await world({ saveTo: target });
    const media = w.mount('stream', 'hls-ts');
    const id = await w.add('Lesson', media.url('index.m3u8'), 'hls');
    const held = await w.stopped(id);
    assert.deepEqual([held.state, held.reason, held.detail], ['waiting', 'quota', 'disk']);
    assert.equal(held.receipt ?? null, null, 'no receipt without a saved file');
    assert.deepEqual(fs.readdirSync(target).filter((name) => !name.startsWith('.')), [], 'nothing under the file\'s name, and no partial file');
    assert.match(await w.row(id).textContent(), /disk is full/);
    assert.equal(await w.row(id).locator('button[data-action="resolve-wait"]').textContent(), 'Try again');
    // Room is made; the same parts are saved without asking the server again.
    fs.rmSync(filler);
    w.site.clearRequests();
    await w.row(id).locator('button[data-action="resolve-wait"]').click();
    const done = await eventually(() => w.job(id), (found) => found?.state === 'completed' || found?.state === 'failed', 60000);
    assert.deepEqual([done.state, done.reason], ['completed', null]);
    assert.equal(w.site.requestsFor(/\.ts$/).length, 0, 'nothing was downloaded again');
    const made = path.join(target, done.receipt.name);
    assert.deepEqual([probe(made).video.packets, decodeErrors(made), fs.statSync(made).size], [w.fx.reference.video.packets, 0, done.receipt.bytes]);
    assert.deepEqual(w.ext.problems, []);
  } finally {
    if (w) await w.close();
    spawnSync('hdiutil', ['detach', volume, '-force', '-quiet']);
    fs.rmSync(hold, { recursive: true, force: true });
  }
});
