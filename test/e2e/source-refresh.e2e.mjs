// A link that stops working in the middle of a download (task 5.1; RESUME-02, IDENTITY-01, LEASE-03;
// the browser halves of E14, E15 and E23). The signature sits in the directory directly above
// the parts. The page is opened again by the user, shows the video under a new signature, and
// the download goes on from what is saved — or does not, when the page now shows other content.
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
  window.play = async (url) => {
    document.querySelector('video').src = URL.createObjectURL(new MediaSource());
    await (await fetch(url)).text();
  };
</script><video muted></video>`;

// Every staged part of a job with its size, read from the extension's private file system.
const STAGED = async (jobId) => {
  const dir = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('stage')).getDirectoryHandle(jobId);
  const out = [];
  for await (const [name, handle] of dir.entries()) {
    if (handle.kind !== 'directory') continue;
    for await (const [part, file] of handle.entries()) out.push(`${name}/${part}:${(await file.getFile()).size}`);
  }
  return out.sort();
};
// The browser itself notes each refused request of the dying link in the console; that is the scenario, not a fault.
const unexpected = (problems) => problems.filter((line) => !/status of 403/.test(line));

async function world() {
  const fx = mediaFixtures();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'gdl-source-'));
  const saved = path.join(work, 'Downloads');
  fs.mkdirSync(saved);
  const site = await startSite();
  site.page('lesson', PLAYER, { title: 'Lesson 9' });
  const copy = patched({ hosts: MOCK_HOSTS, add: ['downloads'] });
  const ext = await launchExtension({ profile: path.join(work, 'profile'), dir: copy, saveTo: saved });
  const app = await ext.open('app.html');
  await app.getByRole('button', { name: 'English' }).click();
  const self = { fx, work, saved, site, ext, app,
    jobs: () => app.evaluate(async () => Object.entries(await chrome.storage.local.get(null)).filter(([key]) => key.startsWith('job:')).map(([, job]) => job)),
    row: (id) => app.locator(`.job[data-id="${id}"]`),
    // The video is on a page, the panel's button is pressed, and the link dies after some parts are saved.
    async startThenExpire(media) {
      const page = await ext.context.newPage();
      await page.goto(site.url('/p/lesson'), { waitUntil: 'domcontentloaded' });
      await page.evaluate((url) => window.play(url), media.url('index.m3u8'));
      const tabId = await ext.tabId(app, page);
      const panel = await ext.context.newPage();
      await panel.goto(ext.url(`panel.html?tab=${tabId}`));
      await panel.locator('#panel[data-settled="true"]').waitFor();
      await panel.locator('button[data-action="download"]').click();
      await eventually(() => self.jobs(), (list) => list.length === 1, 15000);
      await panel.close();
      const [{ id }] = await self.jobs();
      const got = () => site.requestsFor(/seg-\d+\.ts$/).filter((entry) => entry.status === 200).length;
      assert.ok(await eventually(got, (count) => count >= 3, 20000) >= 3, 'some parts arrived');
      const old = media.token;
      media.rotate();
      const job = await eventually(async () => (await self.jobs())[0], (found) => found.state === 'waiting' || found.state === 'completed', 30000);
      assert.deepEqual([job.state, job.reason, job.detail], ['waiting', 'source', 'access-denied']);
      return { id, page, tabId, old, savedBefore: got() };
    },
    async close() { await ext.close(); await site.close(); fs.rmSync(copy, { recursive: true, force: true }); fs.rmSync(work, { recursive: true, force: true }); } };
  return self;
}

test('the link expires mid-download: the row says so and offers the page; once the page plays the video again the download goes on with what was saved', { skip }, async () => {
  const w = await world();
  try {
    const media = w.site.mount('stream', path.join(w.fx.root, 'hls-ts'), { token: true, tokenAt: 'above-segments', delayMs: 400 });
    const { id, page, old, savedBefore } = await w.startThenExpire(media);
    await w.app.bringToFront();
    const row = w.row(id);
    assert.match(await row.textContent(), /expired or was refused/);
    assert.equal(await row.locator('button[data-action="resolve-wait"]').textContent(), 'Reopen the page');
    assert.match(await row.textContent(), /continues with what is already saved/);

    // The page is still open: the button brings it forward instead of opening a second copy.
    const lessons = () => w.ext.context.pages().filter((item) => item.url() === w.site.url('/p/lesson'));
    await row.locator('button[data-action="resolve-wait"]').click();
    assert.equal(await eventually(() => page.evaluate(() => document.visibilityState), (state) => state === 'visible', 5000), 'visible');
    assert.equal(lessons().length, 1);
    // Nothing happens by itself while the page shows only the dead link.
    await new Promise((resolve) => setTimeout(resolve, 6500));
    assert.equal((await w.jobs())[0].state, 'waiting');

    // The user loads the page again and plays: the same video under a new signature.
    w.site.clearRequests();
    media.set({ delayMs: 0 });
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.evaluate((url) => window.play(url), media.url('index.m3u8'));
    const done = await eventually(async () => (await w.jobs())[0], (job) => job.state === 'completed' || job.state === 'failed', 60000);
    assert.deepEqual([done.state, done.reason], ['completed', null]);
    assert.ok(done.candidate.url.includes(media.token) && !done.candidate.url.includes(old), 'the job now names the new address');
    const parts = w.site.requestsFor(/seg-\d+\.ts$/);
    assert.ok(parts.every((entry) => entry.status === 200 && entry.path.includes(media.token)), 'nothing more was asked of the dead address');
    assert.ok(parts.length <= 6 - savedBefore + 2 && parts.length < 6, `only what was missing, and the latest and earliest saved part once more as proof: ${parts.length} requests with ${savedBefore} saved before`);
    const file = path.join(w.saved, done.receipt.name);
    const made = probe(file);
    assert.deepEqual([made.video.packets, decodeErrors(file)], [w.fx.reference.video.packets, 0], 'the file is whole');
    assert.deepEqual(unexpected(w.ext.problems), []);
  } finally { await w.close(); }
});

test('the page now shows other content under the same layout: it is not attached, the saved parts stay, and starting over is offered', { skip }, async () => {
  const w = await world();
  try {
    const media = w.site.mount('stream', path.join(w.fx.root, 'hls-ts'), { token: true, tokenAt: 'above-segments', delayMs: 400 });
    const { id, page } = await w.startThenExpire(media);
    // The same file names and playlist, other bytes in every part.
    const other = path.join(w.work, 'other');
    fs.cpSync(path.join(w.fx.root, 'hls-ts'), other, { recursive: true });
    for (const name of fs.readdirSync(other).filter((item) => item.endsWith('.ts'))) { const bytes = fs.readFileSync(path.join(other, name)); for (let i = 400; i < bytes.length; i += 97) bytes[i] ^= 0x5a; fs.writeFileSync(path.join(other, name), bytes); }
    media.swap(other);
    media.set({ delayMs: 0 });
    const kept = await w.app.evaluate(STAGED, id).catch((error) => String(error));
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.evaluate((url) => window.play(url), media.url('index.m3u8'));
    const job = await eventually(async () => (await w.jobs())[0], (found) => found.detail === 'not-same-video' || found.state === 'completed', 30000);
    assert.deepEqual([job.state, job.reason, job.detail], ['waiting', 'source', 'not-same-video']);
    assert.ok(!job.candidate.url.includes(media.token), 'the job keeps its own source');
    await w.app.bringToFront();
    const row = w.row(id);
    assert.match(await row.textContent(), /is not the video this download started from/);
    assert.equal(await row.locator('button[data-action="restart"]').count(), 1, 'starting over is offered');
    assert.equal(await row.locator('button[data-action="resolve-wait"]').count(), 1);
    const after = await w.app.evaluate(STAGED, id).catch((error) => String(error));
    assert.deepEqual(after, kept, 'what was saved is as it was');
    assert.ok(Array.isArray(kept) && kept.length > 0, `there is saved work to keep: ${kept}`);
    // It is not tried over and over.
    w.site.clearRequests();
    await new Promise((resolve) => setTimeout(resolve, 11000));
    assert.equal(w.site.requestsFor(/seg-\d+\.ts$/).length, 0);
    assert.deepEqual(unexpected(w.ext.problems), []);
  } finally { await w.close(); }
});

test('the link dies before anything is saved: nothing can be compared, so no source is attached, not even the one playing where the video was', { skip }, async () => {
  const w = await world();
  try {
    const media = w.site.mount('stream', path.join(w.fx.root, 'hls-ts'), { token: true, tokenAt: 'above-segments' });
    // A second video further down the page, cut the same way, under a link that keeps working.
    const second = w.site.mount('second', path.join(w.fx.root, 'hls-ts'));
    w.site.page('lesson', `${PLAYER}<video id="b" muted></video><script>
      window.playSecond = async (url) => { document.getElementById('b').src = URL.createObjectURL(new MediaSource()); await (await fetch(url)).text(); };
    </script>`, { title: 'Lesson 9' });
    const page = await w.ext.context.newPage();
    await page.goto(w.site.url('/p/lesson'), { waitUntil: 'domcontentloaded' });
    await page.evaluate((url) => window.play(url), media.url('index.m3u8'));
    const tabId = await w.ext.tabId(w.app, page);
    const panel = await w.ext.context.newPage();
    await panel.goto(w.ext.url(`panel.html?tab=${tabId}`));
    await panel.locator('#panel[data-settled="true"]').waitFor();
    const old = media.token;
    media.rotate();
    await panel.locator('button[data-action="download"]').first().click();
    const stopped = await eventually(async () => (await w.jobs())[0] ?? null, (job) => job?.state === 'waiting' || job?.state === 'completed', 30000);
    assert.deepEqual([stopped.state, stopped.reason, stopped.detail, stopped.phase], ['waiting', 'source', 'access-denied', 'resolving']);
    await panel.close();

    // The page is loaded again and the other video plays. (Before this rule the other video was attached here:
    // after a reload it is the first element to play and so carries the number the first video had.)
    await page.reload({ waitUntil: 'domcontentloaded' });
    w.site.clearRequests();
    await page.evaluate((url) => window.playSecond(url), second.url('low.m3u8'));
    const refused = await eventually(async () => (await w.jobs())[0], (job) => job.detail === 'nothing-saved' || job.state === 'completed', 20000);
    assert.deepEqual([refused.state, refused.reason, refused.detail], ['waiting', 'source', 'nothing-saved']);
    assert.ok(refused.candidate.url.includes(old), 'the job keeps its own source');
    // Then the video itself plays again, where it was: still nothing to tell it by.
    await page.evaluate((url) => window.play(url), media.url('index.m3u8'));
    await new Promise((resolve) => setTimeout(resolve, 8000));
    const still = (await w.jobs())[0];
    assert.deepEqual([still.state, still.detail, still.candidate.url.includes(old)], ['waiting', 'nothing-saved', true]);
    assert.equal(w.site.requestsFor(/\.ts$/).length, 0, 'no part of either video was fetched for it');
    await w.app.bringToFront();
    const row = w.row(still.id);
    assert.match(await row.textContent(), /before any part was saved/);
    assert.equal(await row.locator('button[data-action="resolve-wait"]').textContent(), 'Reopen the page');
    assert.equal(await row.locator('button[data-action="restart"]').count(), 0, 'starting over would ask the dead link again');
    assert.deepEqual(unexpected(w.ext.problems), []);
  } finally { await w.close(); }
});
