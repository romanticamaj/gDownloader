import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { MOCK_HOSTS, eventually, launchExtension, repoRoot } from './helpers/extension.mjs';
import { hasFfmpeg, mediaFixtures } from '../helpers/media-fixtures.mjs';
import { startSite } from '../helpers/mock-site.mjs';

const skip = hasFfmpeg() ? false : 'needs ffmpeg and ffprobe';
const shots = process.env.GD_SHOTS ? path.join(repoRoot, 'docs/design/screens') : null;
const STYLE = '<style>body { margin: 0; } video { display: block; width: 640px; height: 360px; margin: 20px; background: #06080c; }</style>';
const PLAYER = `<script>
  window.attach = (video) => { video.src = URL.createObjectURL(new MediaSource()); };
  window.load = async (url) => {
    const text = await (await fetch(url)).text();
    const first = text.split('\\n').find((line) => line.trim() && !line.startsWith('#'));
    if (first && /\\.m3u8/.test(first)) await (await fetch(new URL(first, url))).text();
  };
</script>`;

async function setup(hosts) {
  const fixtures = mediaFixtures();
  const site = await startSite();
  const ext = await launchExtension({ hosts });
  const app = await ext.open('app.html');
  await app.getByRole('button', { name: 'English' }).click();
  const visit = async (name) => {
    const page = await ext.context.newPage();
    await page.setViewportSize({ width: 900, height: 700 });
    await page.goto(site.url(`/p/${name}`), { waitUntil: 'domcontentloaded' });
    return { page, tabId: await ext.tabId(app, page) };
  };
  const panel = async (tabId) => {
    const page = await ext.context.newPage();
    await page.goto(ext.url(`panel.html?tab=${tabId}`));
    await page.locator('#panel[data-settled="true"]').waitFor();
    return page;
  };
  return { fixtures, site, ext, app, visit, panel, mount: (name, dir, options) => site.mount(name, path.join(fixtures.root, dir), options), async close() { await ext.close(); await site.close(); } };
}
// Buttons drawn on videos live in closed shadow roots; count them the way assistive technology finds them.
async function drawnButtons(page) {
  const cdp = await page.context().newCDPSession(page);
  const { nodes } = await cdp.send('Accessibility.getFullAXTree');
  await cdp.detach();
  return nodes.filter((node) => node.role?.value === 'button' && !node.ignored && /Download/.test(node.name?.value ?? '')).length;
}

test('with access to one site only, a playlist that site loads from another origin is still found and described', { skip }, async () => {
  const t = await setup(['http://127.0.0.1/*']);
  try {
    const cdn = t.mount('cdn', 'hls-ts');
    const far = cdn.url('master.m3u8', { host: t.site.otherOrigin });
    t.site.page('watch', `${STYLE}${PLAYER}<video id="a" muted></video>`, { title: 'Hosted elsewhere' });
    const { page, tabId } = await t.visit('watch');
    await page.evaluate(async (url) => { window.attach(document.getElementById('a')); await window.load(url); }, far);
    await new Promise((resolve) => setTimeout(resolve, 500));
    const seenByBrowser = await t.app.evaluate(async (id) => ((await chrome.storage.session.get(`observed:${id}`))[`observed:${id}`] ?? []).map((entry) => entry.url), tabId);
    assert.deepEqual(seenByBrowser, [], 'the browser reports nothing to the extension for an origin it was not allowed');
    t.site.clearRequests();
    const panel = await t.panel(tabId);
    const card = panel.locator('.video').first();
    assert.equal(await card.getAttribute('data-state'), 'ready');
    assert.deepEqual(await card.locator('select option').allTextContents(), ['180p, 30 fps', '90p, 30 fps']);
    assert.equal(await card.locator('[data-estimate]').getAttribute('data-from'), 'probe');
    // The page is the only witness of that load, so the reads are made through the page, as the page, without the session.
    const reads = t.site.requestsFor(/^\/m\/cdn\//).filter((entry) => entry.method === 'GET');
    assert.ok(reads.length > 0);
    assert.deepEqual([...new Set(reads.map((entry) => entry.origin))], [t.site.origin]);
    assert.ok(reads.every((entry) => entry.cookie === null), 'no session to the other origin');
    assert.deepEqual(t.ext.problems, []);
  } finally { await t.close(); }
});

test('a content network that answers the site alone, and shows scripts no extra headers, is still read: through the page', { skip }, async () => {
  const t = await setup(['http://127.0.0.1/*']);
  try {
    const cdn = t.mount('strict', 'hls-ts', { allowOrigin: t.site.origin, requireOrigin: t.site.origin, expose: false });
    const far = cdn.url('master.m3u8', { host: t.site.otherOrigin });
    t.site.page('watch', `${STYLE}${PLAYER}<video id="a" muted></video>`, { title: 'Strict network' });
    const { page, tabId } = await t.visit('watch');
    await page.evaluate(async (url) => { window.attach(document.getElementById('a')); await window.load(url); }, far);
    await new Promise((resolve) => setTimeout(resolve, 500));
    t.site.clearRequests();
    const panel = await t.panel(tabId);
    const card = panel.locator('.video').first();
    assert.equal(await card.getAttribute('data-state'), 'ready');
    assert.deepEqual(await card.locator('select option').allTextContents(), ['180p, 30 fps', '90p, 30 fps']);
    const estimate = card.locator('[data-estimate]');
    assert.ok(Number(await estimate.getAttribute('data-bytes')) > 0, 'a size is shown even though the server hides its range header');
    const reads = t.site.requestsFor(/^\/m\/strict\//).filter((entry) => entry.method === 'GET');
    assert.ok(reads.length > 0);
    assert.deepEqual([...new Set(reads.map((entry) => entry.origin))], [t.site.origin], 'every read was made as the page, none as the extension');
    assert.ok(reads.every((entry) => !entry.cookie), 'and none carried a session to the other origin');
    assert.deepEqual([...new Set(reads.map((entry) => entry.status))].sort(), [200, 206]);
    assert.equal(t.site.requests.filter((entry) => entry.method === 'OPTIONS').length, 0, 'nothing needed the server\'s leave first');
    assert.deepEqual(t.ext.problems, []);
  } finally { await t.close(); }
});

test('videos in frames the page wrote itself (srcdoc, about:blank, blob:) are counted and listed like any other', { skip }, async () => {
  const t = await setup(MOCK_HOSTS);
  try {
    const file = t.mount('media', 'file');
    const video = (label) => `<video muted preload="metadata" style="width:300px;height:170px" src="${file.url('clip.mp4')}" aria-label="${label}"></video>`;
    t.site.page('framed', `${STYLE}<iframe id="s"></iframe><iframe id="b"></iframe><iframe id="u"></iframe>
      <script>
        document.getElementById('s').srcdoc = '${video('In srcdoc')}';
        const blank = document.getElementById('b').contentDocument; blank.open(); blank.write('${video('In a blank page')}'); blank.close();
        document.getElementById('u').src = URL.createObjectURL(new Blob(['${video('In a blob page')}'], { type: 'text/html' }));
      </script>`, { title: 'Outer' });
    const { tabId } = await t.visit('framed');
    const badge = () => t.app.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId);
    assert.equal(await eventually(badge, (text) => text === '3'), '3');
    const panel = await t.panel(tabId);
    assert.deepEqual((await panel.locator('.video h2').allTextContents()).sort(), ['In a blank page', 'In a blob page', 'In srcdoc']);
    assert.deepEqual(t.ext.problems, []);
  } finally { await t.close(); }
});

test('the settings page shows which sites are watched, and a page told to stand down removes what it drew and goes quiet', { skip }, async () => {
  const t = await setup(MOCK_HOSTS);
  try {
    const file = t.mount('media', 'file');
    t.site.page('one', `${STYLE}<video id="a" muted preload="metadata" src="${file.url('clip.mp4')}"></video>`, { title: 'One' });
    const { page, tabId } = await t.visit('one');
    const badge = () => t.app.evaluate((id) => chrome.action.getBadgeText({ tabId: id }), tabId);
    assert.equal(await eventually(badge, (text) => text === '1'), '1');
    assert.equal(await eventually(() => drawnButtons(page), (n) => n === 1), 1);

    await t.app.bringToFront();
    await t.app.getByRole('link', { name: 'Settings' }).click();
    const listed = () => t.app.locator('.sites li > span').allTextContents();
    assert.deepEqual(await eventually(listed, (names) => names.length === 2), ['127.0.0.1', 'localhost']);
    assert.equal(await t.app.getByRole('button', { name: 'Watch all sites' }).count(), 1, 'all sites is offered, not assumed');
    // In this test the two hosts are access the extension was loaded with, which Chrome will not remove: the refusal is said.
    await t.app.locator('.sites li', { hasText: 'localhost' }).getByRole('button', { name: 'Stop watching' }).click();
    await t.app.getByRole('status').filter({ hasText: 'Chrome kept this access' }).waitFor();
    assert.deepEqual(await t.app.locator('.sites li > span').allTextContents(), ['127.0.0.1', 'localhost'], 'the list still tells the truth');
    if (shots) await t.app.screenshot({ path: path.join(shots, 'app-settings-live-sites.png') });

    // What the worker sends when access to a site is taken away (the removal itself needs Chrome's own dialog).
    await t.app.evaluate((id) => chrome.tabs.sendMessage(id, { type: 'stand-down' }), tabId);
    await page.bringToFront();
    assert.equal(await eventually(() => drawnButtons(page), (n) => n === 0), 0, 'what was drawn is removed');
    await page.evaluate(() => { const video = document.createElement('video'); video.style.cssText = 'width:640px;height:360px'; document.body.append(video); });
    await new Promise((resolve) => setTimeout(resolve, 800));
    assert.equal(await drawnButtons(page), 0, 'nothing new is drawn');
    assert.equal(await badge(), '1', 'and nothing new is reported');
    assert.deepEqual(t.ext.problems, []);
  } finally { await t.close(); }
});
