// The settings that change how downloads behave, in Chromium with the real extension:
// the preferred quality, how many downloads run together, notices, and clearing leftover parts.
// Not covered here: the browser's own question when notices are first turned on (it cannot be answered
// by automation); the extension is loaded with `notifications` already granted where a notice is expected.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hasFfmpeg, mediaFixtures, probe } from '../helpers/media-fixtures.mjs';
import { startSite } from '../helpers/mock-site.mjs';
import { BENCH, MOCK_HOSTS, eventually, launchExtension, patched } from './helpers/extension.mjs';

const skip = hasFfmpeg() ? false : 'needs ffmpeg and ffprobe';
const PLAYER = `<script>
  window.attach = (video) => { video.src = URL.createObjectURL(new MediaSource()); };
  window.load = async (url) => {
    const text = await (await fetch(url)).text();
    const first = text.split('\\n').find((line) => line.trim() && !line.startsWith('#'));
    if (first && /\\.m3u8/.test(first)) await fetch(new URL(first, url));
  };
</script>`;

async function world({ add = ['downloads'] } = {}) {
  const fx = mediaFixtures();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'gdl-settings-'));
  const saved = path.join(work, 'Downloads');
  fs.mkdirSync(saved);
  const site = await startSite();
  site.page('watch', '<h1>Watch</h1>');
  const copy = patched({ hosts: MOCK_HOSTS, add });
  const ext = await launchExtension({ profile: path.join(work, 'profile'), dir: copy, saveTo: saved });
  const app = await ext.open('app.html#settings');
  await app.getByRole('button', { name: 'English' }).click();
  const bench = await ext.open(BENCH);
  await app.bringToFront();
  const stored = (key) => app.evaluate(async (name) => (await chrome.storage.local.get(name))[name] ?? null, key);
  return { fx, saved, site, ext, app, stored,
    mount: (name, dir, options) => site.mount(name, path.join(fx.root, dir), options),
    field: (label) => app.locator('label', { hasText: label }).locator('select, input'),
    jobs: () => app.evaluate(async () => Object.entries(await chrome.storage.local.get(null)).filter(([key]) => key.startsWith('job:')).map(([, job]) => job).sort((a, b) => a.order - b.order)),
    async add(title, url, kind = 'hls') {
      const answer = await bench.evaluate((request) => chrome.runtime.sendMessage({ type: 'job-enqueue', request }),
        { title, pageUrl: site.url('/p/watch'), videoKey: title, destination: { backend: 'downloads', folder: '' }, details: { container: { value: 'mp4', from: 'manifest' } },
          candidate: { url, kind, evidence: 'observed', frameUrl: site.url('/p/watch') } });
      assert.equal(answer?.ok, true, JSON.stringify(answer));
      return answer.job.id;
    },
    async pause(id) { assert.equal((await bench.evaluate((job) => chrome.runtime.sendMessage({ type: 'job-command', id: job, command: 'pause' }), id))?.ok, true); },
    async close() { await ext.close(); await site.close(); fs.rmSync(copy, { recursive: true, force: true }); fs.rmSync(work, { recursive: true, force: true }); } };
}
const RUNNING = ['resolving', 'downloading', 'assembling', 'exporting'];

test('preferred quality: the panel starts on the best choice under it, and that is what is downloaded', { skip }, async () => {
  const w = await world();
  try {
    // The fixture's two streams are 90 and 180 lines high. Its list is relabelled as 360 and 720, so that a ceiling
    // of 480 lies between them; the file that arrives is still 90 lines high, which shows which one was fetched.
    const media = w.mount('m', 'hls-ts', { rewrite: (file, bytes) => (file === 'master.m3u8' ? Buffer.from(String(bytes).replace('160x90', '640x360').replace('320x180', '1280x720')) : null) });
    w.site.page('lesson', `${PLAYER}<h1>Lesson</h1><video id="a" muted style="width:640px;height:360px"></video>`, { title: 'Lesson' });
    assert.deepEqual(await w.field('Preferred quality').locator('option').allTextContents(), ['Best available', 'Up to 2160p', 'Up to 1440p', 'Up to 1080p', 'Up to 720p', 'Up to 480p', 'Up to 360p']);
    assert.equal(await w.field('Preferred quality').isDisabled(), false);
    await w.field('Preferred quality').selectOption('480');
    assert.equal(await eventually(() => w.stored('quality.maxHeight'), (value) => value === 480), 480);

    const page = await w.ext.context.newPage();
    await page.goto(w.site.url('/p/lesson'), { waitUntil: 'domcontentloaded' });
    const tabId = await w.ext.tabId(w.app, page);
    await page.evaluate(async (url) => { window.attach(document.getElementById('a')); await window.load(url); }, media.url('master.m3u8'));
    const panel = await w.ext.context.newPage();
    await panel.goto(w.ext.url(`panel.html?tab=${tabId}`));
    await panel.locator('#panel[data-settled="true"]').waitFor();
    const card = panel.locator('.video');
    assert.equal(await eventually(() => card.locator('select').inputValue().catch(() => null), (value) => value === '360', 15000), '360', 'the lower stream is the one offered first');
    await card.locator('button[data-action="download"]').click();
    const done = await eventually(() => w.jobs(), (list) => list.length === 1 && ['completed', 'failed', 'waiting'].includes(list[0].state), 60000);
    assert.deepEqual([done[0]?.state, done[0]?.reason], ['completed', null]);
    assert.equal(probe(path.join(w.saved, done[0].receipt.name)).video.height, 90, 'the stream that was saved is the lower one');

    // Back to the best: a panel opened afterwards starts on the highest.
    await w.app.bringToFront();
    await w.field('Preferred quality').selectOption('');
    assert.equal(await eventually(() => w.stored('quality.maxHeight'), (value) => value === null), null);
    await panel.reload();
    await panel.locator('#panel[data-settled="true"]').waitFor();
    assert.equal(await eventually(() => panel.locator('.video select').inputValue().catch(() => null), (value) => value === '720', 15000), '720');
    assert.deepEqual(w.ext.problems, []);
  } finally { await w.close(); }
});

test('downloads at the same time: one means one; raising it starts the waiting ones without a reload, and the choice is kept', { skip }, async () => {
  const w = await world();
  try {
    const slow = ['a', 'b', 'c'].map((name) => w.mount(name, 'hls-ts', { delayMs: 400 }));
    assert.equal(await w.field('Downloads at the same time').inputValue(), '2');
    await w.field('Downloads at the same time').selectOption('1');
    assert.equal(await eventually(() => w.stored('engine.parallel'), (value) => value === 1), 1);
    for (const [i, media] of slow.entries()) await w.add(`Clip ${i + 1}`, media.url('index.m3u8'));
    const active = (list) => list.filter((job) => RUNNING.includes(job.state)).length;
    let most = 0;
    for (let i = 0; i < 12; i += 1) { most = Math.max(most, active(await w.jobs())); await new Promise((resolve) => setTimeout(resolve, 100)); }
    assert.equal(most, 1, 'never more than one at a time');
    assert.deepEqual((await w.jobs()).map((job) => job.state).slice(1), ['queued', 'queued']);
    await w.field('Downloads at the same time').selectOption('3');
    const together = await eventually(async () => active(await w.jobs()), (count) => count === 3, 5000);
    assert.equal(together, 3, 'the two that waited started when the number was raised');
    const done = await eventually(() => w.jobs(), (list) => list.every((job) => ['completed', 'failed', 'waiting'].includes(job.state)), 90000);
    assert.deepEqual(done.map((job) => job.state), ['completed', 'completed', 'completed']);
    await w.app.reload();
    assert.equal(await eventually(() => w.field('Downloads at the same time').inputValue(), (value) => value === '3'), '3');
    assert.deepEqual(w.ext.problems, []);
  } finally { await w.close(); }
});

test('notices: with them on, a download that finishes while another tab is in front is announced by the system; in front of the page, or with them off, it is not', { skip }, async () => {
  const w = await world({ add: ['downloads', 'notifications'] });
  try {
    const media = w.mount('m', 'hls-ts');
    const notices = () => w.app.evaluate(() => new Promise((resolve) => chrome.notifications.getAll((all) => resolve(Object.keys(all)))));
    const finish = async (title) => {
      const id = await w.add(title, media.url('index.m3u8'));
      const done = await eventually(() => w.jobs(), (list) => list.find((job) => job.id === id)?.state === 'completed', 60000);
      assert.equal(done.find((job) => job.id === id)?.state, 'completed');
      return id;
    };
    const other = await w.ext.context.newPage();
    await other.goto(w.site.url('/p/watch'));

    // Off (the default): nothing, even in the background.
    assert.equal(await w.field('Tell me when a download finishes').isChecked(), false);
    await other.bringToFront();
    assert.equal(await eventually(() => w.app.evaluate(async () => (await chrome.tabs.getCurrent()).active), (value) => value === false), false);
    await finish('Quiet');
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.deepEqual(await notices(), []);

    // On, and the page in front: the row itself says it.
    await w.app.bringToFront();
    await w.field('Tell me when a download finishes').check();
    assert.equal(await eventually(() => w.stored('notify.enabled'), (value) => value === true), true);
    await finish('Watched');
    await new Promise((resolve) => setTimeout(resolve, 500));
    assert.deepEqual(await notices(), []);

    // On, and another tab in front.
    await other.bringToFront();
    assert.equal(await eventually(() => w.app.evaluate(async () => (await chrome.tabs.getCurrent()).active), (value) => value === false), false);
    const id = await finish('Away');
    const shown = await eventually(notices, (list) => list.length > 0, 5000);
    assert.deepEqual(shown.map((key) => key.split(':').slice(0, 3).join(':')), [`gdl:${id}:completed`]);
    assert.deepEqual(w.ext.problems, []);
  } finally { await w.close(); }
});

test('without the permission, turning notices on asks the browser and saves nothing until it is given', async () => {
  const w = await world();
  try {
    assert.equal(await w.app.evaluate(() => chrome.permissions.contains({ permissions: ['notifications'] })), false);
    await w.field('Tell me when a download finishes').click();
    await new Promise((resolve) => setTimeout(resolve, 1000));
    assert.equal(await w.stored('notify.enabled'), null, 'not saved: the browser has not said yes');
  } finally { await w.close(); }
});

test('temporary space: what is in use is shown, and parts that belong to no download are deleted on request while those of an unfinished one stay', { skip }, async () => {
  const w = await world();
  try {
    const media = w.mount('m', 'hls-ts', { delayMs: 300 });
    const id = await w.add('Kept', media.url('index.m3u8'));
    assert.equal((await eventually(() => w.jobs(), (list) => list[0]?.state === 'downloading', 15000))[0]?.state, 'downloading');
    await w.pause(id);
    assert.equal((await eventually(() => w.jobs(), (list) => list[0]?.state === 'paused', 15000))[0]?.state, 'paused');
    // Parts left by something that no longer exists.
    await w.app.evaluate(async () => {
      const stage = await (await navigator.storage.getDirectory()).getDirectoryHandle('stage', { create: true });
      for (const name of ['gone-1', 'gone-2']) {
        const dir = await stage.getDirectoryHandle(name, { create: true });
        const file = await (await dir.getFileHandle('part', { create: true })).createWritable();
        await file.write(new Uint8Array(300000));
        await file.close();
      }
    });
    const staged = () => w.app.evaluate(async () => { const names = []; for await (const [name] of (await (await navigator.storage.getDirectory()).getDirectoryHandle('stage')).entries()) names.push(name); return names.sort(); });
    assert.deepEqual(await staged(), ['gone-1', 'gone-2', id].sort());
    const clear = w.app.locator('button[data-action="clear-storage"]');
    const usage = w.app.locator('[data-storage="usage"]');
    assert.match(await eventually(() => usage.textContent(), (text) => /\d/.test(text ?? '')), /\d.*B$/, 'a size is shown');
    assert.equal(await clear.isDisabled(), false);
    await clear.click();
    assert.deepEqual(await eventually(staged, (names) => names.length === 1, 5000), [id], 'the paused download keeps its parts');
    assert.deepEqual(w.ext.problems, []);
  } finally { await w.close(); }
});
