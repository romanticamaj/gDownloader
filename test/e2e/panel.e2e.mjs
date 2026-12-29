import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { MOCK_HOSTS, eventually, launchExtension, repoRoot } from './helpers/extension.mjs';
import { hasFfmpeg, mediaFixtures } from '../helpers/media-fixtures.mjs';
import { startSite } from '../helpers/mock-site.mjs';
import { formatBytes } from '../../extension/src/core/format.mjs';

const skip = hasFfmpeg() ? false : 'needs ffmpeg and ffprobe';
const shots = process.env.GD_SHOTS ? path.join(repoRoot, 'docs/design/screens') : null;
const PLAYER = `<script>
  window.attach = (video) => { video.src = URL.createObjectURL(new MediaSource()); };
  window.load = async (url) => {
    const text = await (await fetch(url)).text();
    const first = text.split('\\n').find((line) => line.trim() && !line.startsWith('#'));
    if (first && /\\.m3u8/.test(first)) await fetch(new URL(first, url));
  };
</script>`;
const STYLE = '<style>body { margin: 0; background: #20242c; } video { display: block; width: 640px; height: 360px; margin: 20px; background: #06080c; }</style>';
const HOSTILE = '../../etc/<img src=x onerror="window.pwned=1"><script>window.pwned=1</script> Final cut';
const sizeOfAll = (dir, pattern) => fs.readdirSync(dir).filter((name) => pattern.test(name)).reduce((sum, name) => sum + fs.statSync(path.join(dir, name)).size, 0);

async function setup({ hosts = MOCK_HOSTS } = {}) {
  const fixtures = mediaFixtures();
  const site = await startSite();
  const ext = await launchExtension({ hosts });
  const app = await ext.open('app.html');
  await app.getByRole('button', { name: 'English' }).click();
  return { fixtures, site, ext, app, mount: (name, dir, options) => site.mount(name, path.join(fixtures.root, dir), options),
    async visit(name) {
      const page = await ext.context.newPage();
      await page.setViewportSize({ width: 900, height: 700 });
      await page.goto(site.url(`/p/${name}`), { waitUntil: 'domcontentloaded' });
      return { page, tabId: await ext.tabId(app, page) };
    },
    async panel(tabId, extra = '') {
      const panel = await ext.context.newPage();
      await panel.setViewportSize({ width: 400, height: 640 });
      await panel.goto(ext.url(`panel.html?tab=${tabId}${extra}`));
      await panel.locator('#panel[data-ready="true"]').waitFor();
      return panel;
    },
    async close() { await ext.close(); await site.close(); } };
}
const card = (panel, n) => panel.locator('.video').nth(n);
const settled = (panel) => panel.locator('#panel[data-settled="true"]').waitFor();
const estimate = async (locator) => { const data = await locator.locator('[data-estimate]').evaluate((node) => ({ ...node.dataset })); return { from: data.from, bytes: Number(data.bytes), low: Number(data.low || data.bytes), high: Number(data.high || data.bytes) }; };

test('the panel lists the videos of a page with their facts, choices, measured size and a safe name', { skip }, async () => {
  const t = await setup();
  try {
    const stream = t.mount('stream', 'hls-ts');
    const file = t.mount('media', 'file');
    t.site.page('lesson', `${STYLE}${PLAYER}<video id="a" muted></video><figure><video id="b" muted preload="metadata" src="${file.url('clip.mp4')}"></video><figcaption></figcaption></figure>`, { title: 'Lesson 3 | Learn' });
    const { page, tabId } = await t.visit('lesson');
    await page.evaluate((label) => document.getElementById('b').setAttribute('aria-label', label), HOSTILE);
    await page.evaluate(async (url) => { window.attach(document.getElementById('a')); await window.load(url); }, stream.url('master.m3u8'));
    // Let the page's own player finish asking for the file first, so what follows is the extension's doing.
    await page.waitForFunction(() => document.getElementById('b').readyState >= 1);
    await new Promise((resolve) => setTimeout(resolve, 300));
    t.site.clearRequests();
    const panel = await t.panel(tabId);
    await settled(panel);
    assert.equal(await panel.locator('.panel-count').textContent(), '2 videos on this page');
    assert.deepEqual(await panel.locator('.video').evaluateAll((nodes) => nodes.map((node) => node.dataset.state)), ['ready', 'ready']);

    const a = card(panel, 0);
    assert.equal(await a.locator('h2').textContent(), 'Lesson 3 Learn');
    assert.equal(await a.locator('input[type="text"]').inputValue(), 'Lesson 3 Learn.mp4');
    assert.deepEqual(await a.locator('select option').allTextContents(), ['180p, 30 fps', '90p, 30 fps']);
    const facts = await a.locator('.facts').textContent();
    assert.ok(facts.includes('320×180') && facts.includes('30 fps') && facts.includes('0:12'), facts);
    const high = await estimate(a);
    const actualHigh = sizeOfAll(path.join(t.fixtures.root, 'hls-ts'), /^seg-\d+\.ts$/);
    assert.equal(high.from, 'probe');
    assert.ok(high.low <= actualHigh && actualHigh <= high.high, `${high.low}..${high.high} should contain ${actualHigh}`);
    const media = () => t.site.requests.filter((entry) => /\.ts$/.test(entry.path));
    assert.deepEqual(media().map((entry) => [entry.range, entry.bytes]), [['bytes=0-0', 1], ['bytes=0-0', 1], ['bytes=0-0', 1]], 'three one-byte looks, no media downloaded');
    assert.ok(media().every((entry) => entry.referer === null), 'the extension\'s own requests carry no referrer, which tells them from the page\'s');
    assert.equal(await a.getByRole('button', { name: 'Download' }).isEnabled(), true, 'a video that has been looked at can be downloaded (the whole way is in download.e2e.mjs)');

    await a.locator('select').selectOption('90');
    await panel.locator('.video[data-state="ready"] .facts:has-text("160×90")').waitFor();
    await settled(panel);
    const low = await estimate(card(panel, 0));
    const actualLow = sizeOfAll(path.join(t.fixtures.root, 'hls-ts'), /^low-\d+\.ts$/);
    assert.ok(low.low <= actualLow && actualLow <= low.high, `${low.low}..${low.high} should contain ${actualLow}`);
    assert.equal(media().filter((entry) => /low-/.test(entry.path)).length, 3);

    const b = card(panel, 1);
    const name = await b.locator('input[type="text"]').inputValue();
    assert.ok(/Final cut\.mp4$/.test(name) && !/[<>/\\]/.test(name), name);
    assert.ok((await b.locator('h2').textContent()).includes('Final cut'));
    assert.equal(await panel.evaluate(() => window.pwned ?? document.querySelector('.video img, .video script')), null, 'a title is text, never markup');
    const exact = await estimate(b);
    assert.deepEqual([exact.from, exact.bytes], ['header', 418889]);
    assert.ok((await b.locator('[data-estimate]').textContent()).includes(formatBytes(418889)));
    assert.deepEqual(t.site.requests.filter((entry) => /clip\.mp4$/.test(entry.path)).map((entry) => entry.range), ['bytes=0-65535', 'bytes=0-0'], 'one look at what it is, one at how large; the file itself is not fetched');
    if (shots) await panel.screenshot({ path: path.join(shots, 'panel-live-list.png') });
    assert.deepEqual(t.ext.problems, []);
  } finally { await t.close(); }
});

test('a plain video whose file is on another origin than its page is listed with its size and offered for download', { skip }, async () => {
  const t = await setup();
  try {
    const media = t.mount('cdn', 'file');
    const elsewhere = media.url('clip.mp4', { host: t.site.url('').replace('127.0.0.1', 'localhost').replace(/\/$/, '') });
    assert.notEqual(new URL(elsewhere).origin, new URL(t.site.url('/')).origin);
    t.site.page('plain', `<h1>Plain</h1><video id="v" muted src="${elsewhere}" style="width:320px;height:180px"></video>`, { title: 'Plain' });
    const { page, tabId } = await t.visit('plain');
    await page.waitForFunction(() => document.getElementById('v').readyState >= 1);
    const panel = await t.panel(tabId);
    await settled(panel);
    assert.deepEqual(await panel.locator('.video').evaluateAll((nodes) => nodes.map((node) => node.dataset.state)), ['ready']);
    const size = fs.statSync(path.join(t.fixtures.root, 'file/clip.mp4')).size;
    const found = await estimate(card(panel, 0));
    assert.deepEqual([found.from, found.bytes], ['header', size]);
    assert.equal(await card(panel, 0).getByRole('button', { name: 'Download' }).isEnabled(), true);
    assert.deepEqual(t.ext.problems, []);
  } finally { await t.close(); }
});

test('two possible sources ask for a choice; what cannot be downloaded says why; a silent player says what to do', { skip }, async () => {
  const t = await setup();
  try {
    const stream = t.mount('stream', 'hls-ts');
    const other = t.mount('other', 'other');
    t.site.page('preroll', `${STYLE}${PLAYER}<video id="a" muted preload="metadata" src="${other.url('low.mp4')}"></video>`, { title: 'Programme' });
    t.site.page('locked', `${STYLE}${PLAYER}<video id="a" muted></video>`, { title: 'Members stream' });
    t.site.page('silent', `${STYLE}<video id="a"></video>`, { title: 'Quiet' });

    const first = await t.visit('preroll');
    await first.page.evaluate((url) => window.load(url), stream.url('index.m3u8'));
    const choose = await t.panel(first.tabId);
    await settled(choose);
    const item = card(choose, 0);
    assert.equal(await item.getAttribute('data-state'), 'ambiguous');
    assert.equal(await item.locator('input[type="text"]').count(), 0, 'nothing to name until a source is chosen');
    const radios = item.getByRole('radio');
    assert.equal(await radios.count(), 2);
    assert.deepEqual(await radios.evaluateAll((nodes) => nodes.map((node) => node.checked)), [false, false], 'no guess is made');
    if (shots) await choose.screenshot({ path: path.join(shots, 'panel-live-choose.png') });
    await item.getByRole('radio', { name: /index\.m3u8/ }).check();
    await choose.locator('.video[data-state="ready"] input[type="text"]').waitFor();
    await settled(choose);
    assert.equal(await card(choose, 0).locator('input[type="text"]').inputValue(), 'Programme.mp4');
    assert.equal((await estimate(card(choose, 0))).from, 'probe');
    assert.equal(await card(choose, 0).getByRole('radio', { name: /index\.m3u8/ }).isChecked(), true, 'the choice stays visible and changeable');

    const second = await t.visit('locked');
    await second.page.evaluate(async (url) => { window.attach(document.getElementById('a')); await window.load(url); }, other.url('encrypted.m3u8'));
    const locked = await t.panel(second.tabId);
    await settled(locked);
    assert.equal(await card(locked, 0).getAttribute('data-state'), 'unsupported');
    assert.ok((await card(locked, 0).textContent()).includes('it is encrypted'));
    assert.equal(await card(locked, 0).getByRole('button', { name: 'Download' }).count(), 0);

    const third = await t.visit('silent');
    const silent = await t.panel(third.tabId);
    await settled(silent);
    assert.equal(await card(silent, 0).getAttribute('data-state'), 'needs-playback');
    assert.ok((await card(silent, 0).textContent()).includes('Press play on the page'));
    assert.deepEqual(t.ext.problems, []);
  } finally { await t.close(); }
});

test('the badge counts videos, the button appears on the video by itself, and using it leads to that video in the list', { skip }, async () => {
  const t = await setup();
  try {
    const file = t.mount('media', 'file');
    t.site.page('two', `${STYLE}<video id="a" muted preload="metadata" src="${file.url('clip.mp4')}"></video><iframe src="/p/inner" style="width:700px;height:420px;border:0"></iframe>`, { title: 'Two' });
    t.site.page('inner', `${STYLE}<video id="b" muted preload="metadata" src="${file.url('clip.mp4')}" aria-label="Inner clip"></video>`, { title: 'Inner' });
    t.site.page('empty', '<p>Nothing here</p>', { title: 'Empty' });
    const { page, tabId } = await t.visit('two');
    const badge = () => t.app.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId);
    assert.equal(await eventually(badge, (text) => text === '2'), '2', 'top frame and inner frame are both counted');

    const panel = await t.panel(tabId);
    await settled(panel);
    assert.equal(await panel.locator('.video').count(), 2);
    await page.bringToFront();
    await page.evaluate(() => { const video = document.createElement('video'); video.muted = true; video.style.cssText = 'width:100px;height:60px'; document.body.append(video); });
    await panel.locator('.video').nth(2).waitFor({ timeout: 8000 });
    assert.equal(await eventually(badge, (text) => text === '3'), '3', 'a video added later is counted, and an open panel shows it');

    // The button is in a closed shadow root: find it the way assistive technology does.
    const cdp = await page.context().newCDPSession(page);
    const { nodes } = await cdp.send('Accessibility.getFullAXTree');
    const buttons = nodes.filter((node) => node.role?.value === 'button' && !node.ignored && /Download/.test(node.name?.value ?? ''));
    assert.equal(buttons.length, 1, 'one button in the top frame: the large video has it, the thumbnail-sized new one does not');
    const { model } = await cdp.send('DOM.getBoxModel', { backendNodeId: buttons[0].backendDOMNodeId });
    await page.mouse.click((model.border[0] + model.border[4]) / 2, (model.border[1] + model.border[5]) / 2);
    const focus = await eventually(() => t.app.evaluate(async (id) => (await chrome.storage.session.get(`focus:${id}`))[`focus:${id}`]?.key ?? null, tabId), (key) => key !== null);
    assert.match(focus, /^0:[0-9A-F]{32}:v\d+$/, 'frame, Chrome document id and the sensor\'s video id');

    const focused = await t.panel(tabId, `&focus=${encodeURIComponent(focus)}`);
    await settled(focused);
    const marked = focused.locator('.video[data-focus="true"]');
    assert.equal(await marked.count(), 1);
    assert.equal(await marked.locator('h2').textContent(), 'Two', 'the top-frame video, not the inner one');
    assert.equal(await focused.evaluate(() => document.activeElement?.closest('.video')?.dataset.focus), 'true', 'keyboard focus starts there');

    await page.goto(t.site.url('/p/empty'));
    assert.equal(await eventually(badge, (text) => text === ''), '', 'a page without videos clears the badge');
    assert.deepEqual(t.ext.problems, []);
  } finally { await t.close(); }
});

test('without access to the site the panel shows nothing and looks at nothing', { skip }, async () => {
  const t = await setup({ hosts: null });
  try {
    const file = t.mount('media', 'file');
    t.site.page('one', `${STYLE}<video id="a" muted preload="metadata" src="${file.url('clip.mp4')}"></video>`, { title: 'One' });
    const { tabId } = await t.visit('one');
    t.site.clearRequests();
    const panel = await t.panel(tabId);
    await settled(panel);
    assert.equal(await panel.locator('.video').count(), 0);
    // Without access Chrome does not even tell the extension the tab's address, so there is no site to name.
    assert.equal(await panel.locator('.pane.empty h3').textContent(), 'This page is off limits');
    assert.equal(await t.app.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId), '');
    // The page's own requests name the page as referrer; the extension's do not (checked in the first test).
    assert.deepEqual(t.site.requests.filter((entry) => !entry.referer), [], 'the extension made no request of its own');
    assert.deepEqual(t.ext.problems, []);
  } finally { await t.close(); }
});
