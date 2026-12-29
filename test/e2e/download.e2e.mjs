// The whole way in Chromium: a video on a page, the panel's Download button, the engine on
// the downloads page, conversion, and a file Chrome saved to disk (tasks 3.3–3.5 together).
// The extension is loaded with the `downloads` permission and site access already given:
// their prompts cannot be pressed by automation and are on the owner's manual list.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decodeErrors, hasFfmpeg, mediaFixtures, probe } from '../helpers/media-fixtures.mjs';
import { startSite } from '../helpers/mock-site.mjs';
import { MOCK_HOSTS, eventually, launchExtension, patched } from './helpers/extension.mjs';

const skip = hasFfmpeg() ? false : 'needs ffmpeg and ffprobe';
const PLAYER = `<script>
  window.attach = (video) => { video.src = URL.createObjectURL(new MediaSource()); };
  window.load = async (url) => {
    const text = await (await fetch(url)).text();
    const first = text.split('\\n').find((line) => line.trim() && !line.startsWith('#'));
    if (first && /\\.m3u8/.test(first)) await fetch(new URL(first, url));
  };
</script>`;
const tree = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).filter((name) => fs.statSync(path.join(dir, name)).isFile()).sort();

async function world() {
  const fx = mediaFixtures();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'gdl-flow-'));
  const saved = path.join(work, 'Downloads');
  const chosen = path.join(work, 'Chosen');
  for (const dir of [saved, chosen]) fs.mkdirSync(dir);
  const site = await startSite();
  const copy = patched({ hosts: MOCK_HOSTS, add: ['downloads'] });
  const ext = await launchExtension({ profile: path.join(work, 'profile'), dir: copy, saveTo: saved });
  const first = await ext.open('app.html');
  await first.getByRole('button', { name: 'English' }).click();
  const appPages = () => ext.context.pages().filter((page) => page.url().startsWith(ext.url('app.html')));
  return { fx, saved, chosen, site, ext, first, appPages,
    mount: (name, dir) => site.mount(name, path.join(fx.root, dir)),
    async visit(name) {
      const page = await ext.context.newPage();
      await page.goto(site.url(`/p/${name}`), { waitUntil: 'domcontentloaded' });
      return { page, tabId: await ext.tabId(first, page) };
    },
    async panel(tabId) {
      const panel = await ext.context.newPage();
      await panel.setViewportSize({ width: 400, height: 640 });
      await panel.goto(ext.url(`panel.html?tab=${tabId}`));
      await panel.locator('#panel[data-settled="true"]').waitFor();
      return panel;
    },
    jobs: (page) => page.evaluate(async () => Object.entries(await chrome.storage.local.get(null)).filter(([key]) => key.startsWith('job:')).map(([, job]) => job)),
    async close() { await ext.close(); await site.close(); fs.rmSync(copy, { recursive: true, force: true }); fs.rmSync(work, { recursive: true, force: true }); } };
}

test('Download in the panel ends as a playable file in Downloads, with the downloads page opened by itself and showing where it went', { skip }, async () => {
  const w = await world();
  try {
    const media = w.mount('stream', 'hls-ts');
    const file = w.mount('media', 'file');
    w.site.page('lesson', `${PLAYER}<video id="a" muted></video><video id="b" muted preload="metadata" src="${file.url('clip.mp4')}"></video>`, { title: 'Lesson 3 | Learn' });
    const { page, tabId } = await w.visit('lesson');
    await page.evaluate(async (url) => { window.attach(document.getElementById('a')); await window.load(url); }, media.url('master.m3u8'));
    await page.waitForFunction(() => document.getElementById('b').readyState >= 1);
    // No downloads page is open: the button has to bring the engine up itself.
    await w.first.close();
    assert.equal(w.appPages().length, 0);
    const panel = await w.panel(tabId);
    // The stream offers a choice of quality; the plain file does not.
    const stream = panel.locator('.video', { has: panel.locator('select') });
    const plain = panel.locator('.video', { hasNot: panel.locator('select') });
    const button = (card) => card.locator('button[data-action="download"]');
    await stream.locator('input[type="text"]').fill('My lesson.mp4');
    await button(stream).click();
    assert.equal(await eventually(() => button(stream).textContent(), (text) => text === 'In queue', 15000), 'In queue');
    assert.equal(await button(stream).isDisabled(), true);
    assert.equal(await eventually(() => w.appPages().length, (count) => count === 1), 1, 'the downloads page was opened');
    assert.equal(await w.appPages()[0].evaluate(async () => (await chrome.tabs.getCurrent()).active), false, 'in the background: the panel stays in front');
    await button(plain).click();
    assert.equal(await eventually(() => button(plain).textContent(), (text) => text === 'In queue', 15000), 'In queue');

    const app = w.appPages()[0];
    const jobs = await eventually(() => w.jobs(app), (list) => list.length === 2 && list.every((job) => ['completed', 'failed', 'waiting'].includes(job.state)), 60000);
    assert.deepEqual(jobs.map((job) => [job.state, job.reason]), [['completed', null], ['completed', null]]);
    assert.deepEqual(tree(w.saved), ['My lesson.mp4', jobs.find((job) => job.candidate.kind === 'file').receipt.name].sort());
    const made = probe(path.join(w.saved, 'My lesson.mp4'));
    assert.deepEqual([made.video.height, made.video.packets, decodeErrors(path.join(w.saved, 'My lesson.mp4'))], [180, w.fx.reference.video.packets, 0]);
    assert.equal(fs.statSync(path.join(w.saved, jobs.find((job) => job.candidate.kind === 'file').receipt.name)).size, fs.statSync(path.join(w.fx.root, 'file/clip.mp4')).size);

    await app.bringToFront();
    await app.goto(w.ext.url('app.html#history'));
    await app.locator('.job').first().waitFor();
    assert.deepEqual(await app.locator('.job').evaluateAll((rows) => rows.map((row) => [row.dataset.state, row.querySelector('.job-title').textContent, row.querySelector('.path')?.textContent ?? null]).sort((a, b) => (a[1] < b[1] ? -1 : 1))),
      jobs.map((job) => ['completed', job.title, `Downloads/${job.receipt.name}`]).sort((a, b) => (a[1] < b[1] ? -1 : 1)));
    assert.deepEqual(w.ext.problems, []);
  } finally { await w.close(); }
});

test('settings: a subfolder of Downloads is used for the next download; one that would leave Downloads is refused and said', { skip }, async () => {
  const w = await world();
  try {
    const file = w.mount('media', 'file');
    w.site.page('clip', `<video muted preload="metadata" src="${file.url('clip.mp4')}"></video>`, { title: 'Clip' });
    const app = w.first;
    await app.goto(w.ext.url('app.html#settings'));
    const downloads = app.locator('input[name="destination"][value="downloads"]');
    const sub = app.locator('input[data-field="subfolder"]');
    assert.equal(await downloads.isChecked(), true);
    assert.equal(await sub.isEnabled(), true);
    await sub.fill('Videos\\Talks');
    await sub.press('Tab');
    assert.deepEqual(await eventually(() => app.evaluate(async () => (await chrome.storage.local.get('destination.default'))['destination.default']), (value) => value?.folder === 'Videos/Talks'), { backend: 'downloads', folder: 'Videos/Talks' });
    assert.equal(await eventually(() => app.locator('input[data-field="subfolder"]').inputValue(), (value) => value === 'Videos/Talks'), 'Videos/Talks', 'shown as it will be used');
    await app.locator('input[data-field="subfolder"]').fill('../../Desktop');
    await app.locator('input[data-field="subfolder"]').press('Tab');
    await app.locator('[data-note="destination"]').waitFor();
    assert.match(await app.locator('[data-note="destination"]').textContent(), /inside Downloads/);
    assert.deepEqual(await app.evaluate(async () => (await chrome.storage.local.get('destination.default'))['destination.default']), { backend: 'downloads', folder: 'Videos/Talks' });

    const { page, tabId } = await w.visit('clip');
    await page.waitForFunction(() => document.querySelector('video').readyState >= 1);
    const panel = await w.panel(tabId);
    await panel.locator('button[data-action="download"]').click();
    const jobs = await eventually(() => w.jobs(app), (list) => list.length === 1 && list[0].state === 'completed', 30000);
    assert.deepEqual(jobs.map((job) => job.state), ['completed']);
    assert.deepEqual(tree(w.saved), [`Videos/Talks/${jobs[0].receipt.name}`]);
    assert.deepEqual(w.ext.problems, []);
  } finally { await w.close(); }
});

test('settings: a folder handed to the page becomes the destination by name; until it may be written to, the download waits there and says so', { skip }, async () => {
  const w = await world();
  try {
    const file = w.mount('media', 'file');
    w.site.page('clip', `<video muted preload="metadata" src="${file.url('clip.mp4')}"></video>`, { title: 'Clip' });
    const app = w.first;
    await app.goto(w.ext.url('app.html#settings'));
    await app.locator('[data-drop="folder"]').waitFor();
    const box = await app.locator('[data-drop="folder"]').boundingBox();
    const cdp = await w.ext.context.newCDPSession(app);
    for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { type, x: Math.round(box.x + 20), y: Math.round(box.y + 10), data: { items: [], files: [w.chosen], dragOperationsMask: 1 } });
    const stored = await eventually(() => app.evaluate(async () => (await chrome.storage.local.get('destination.default'))['destination.default']), (value) => value?.backend === 'directory');
    assert.equal(stored?.backend, 'directory');
    assert.match(stored.ref, /^dir-[A-Za-z0-9]+$/);
    assert.equal(JSON.stringify(await app.evaluate(() => chrome.storage.local.get(null))).includes(w.chosen), false, 'no path is stored');
    assert.equal(await eventually(() => app.locator('input[name="destination"][value="folder"]').isChecked(), (checked) => checked === true), true);
    assert.equal(await app.locator('[data-folder="name"]').textContent(), 'Chosen');
    assert.equal(await app.locator('button[data-action="grant-folder"]').count(), 1, 'write access still has to be given, with a click');

    const { page, tabId } = await w.visit('clip');
    await page.waitForFunction(() => document.querySelector('video').readyState >= 1);
    const panel = await w.panel(tabId);
    await panel.locator('button[data-action="download"]').click();
    const jobs = await eventually(() => w.jobs(app), (list) => list.length === 1 && list[0].state === 'waiting', 30000);
    assert.deepEqual(jobs.map((job) => job.state), ['waiting']);
    assert.deepEqual([jobs[0].reason, jobs[0].detail, jobs[0].destination], ['permission', 'folder', { backend: 'directory', ref: stored.ref }]);
    assert.deepEqual([tree(w.chosen), tree(w.saved)], [[], []], 'nothing written to the folder, and nothing saved to Downloads instead');
    await app.bringToFront();
    await app.goto(w.ext.url('app.html#queue'));
    const row = app.locator('.job[data-state="waiting"]');
    await row.waitFor();
    assert.match(await row.locator('.job-note p').textContent(), /folder/i);
    assert.equal(await row.locator('button[data-action="resolve-wait"]').textContent(), 'Allow access to the folder');
    // Choosing Downloads again in settings changes where new downloads go, not this one.
    await app.goto(w.ext.url('app.html#settings'));
    await app.locator('input[name="destination"][value="downloads"]').check();
    assert.equal((await eventually(() => app.evaluate(async () => (await chrome.storage.local.get('destination.default'))['destination.default']), (value) => value?.backend === 'downloads'))?.backend, 'downloads');
    assert.deepEqual((await w.jobs(app))[0].destination, { backend: 'directory', ref: stored.ref });
    assert.deepEqual(w.ext.problems, []);
  } finally { await w.close(); }
});
