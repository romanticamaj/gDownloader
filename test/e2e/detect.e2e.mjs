import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { MOCK_HOSTS, launchExtension } from './helpers/extension.mjs';
import { hasFfmpeg, mediaFixtures } from '../helpers/media-fixtures.mjs';
import { startSite } from '../helpers/mock-site.mjs';

const skip = hasFfmpeg() ? false : 'needs ffmpeg and ffprobe';
const scan = (app, tabId) => app.evaluate(async (id) => (await import('/src/app/scan.mjs')).scanTab(chrome, id), tabId);
const inTab = (app, tabId, body) => app.evaluate(async ({ id, body }) => (await chrome.scripting.executeScript({ target: { tabId: id }, func: new Function(body) }))[0].result, { id: tabId, body });
const named = (candidates, tag) => candidates.find((item) => item.source.url?.endsWith(`#${tag}`));

async function setup({ hosts = MOCK_HOSTS } = {}) {
  const fixtures = mediaFixtures();
  const site = await startSite();
  const ext = await launchExtension({ hosts });
  const file = site.mount('file', path.join(fixtures.root, 'file'));
  const other = site.mount('other', path.join(fixtures.root, 'other'));
  const hls = site.mount('hls', path.join(fixtures.root, 'hls-ts'));
  const app = await ext.open('app.html');
  return { site, ext, app, file, other, hls, async close() { await ext.close(); await site.close(); } };
}

test('finds every video a page has: late, in shadow roots, in another origin\'s frame, and says what each one is', { skip }, async () => {
  const t = await setup();
  try {
    const clip = t.file.url('clip.mp4');
    t.site.page('inner', `<video muted src="${t.file.url('clip.mp4', { host: t.site.otherOrigin })}#framed" width="300" height="170"></video>`, { title: 'Embedded player' });
    t.site.page('watch', `<meta property="og:title" content="OG title">
      <script type="application/ld+json">{"@context":"https://schema.org","@graph":[{"@type":"WebPage"},{"@type":"VideoObject","name":"Structured name"}]}</script>
      <script type="application/ld+json">{ not json</script>
      <figure><video muted aria-label="Main talk" src="${clip}#main" width="640" height="360"></video><figcaption>Caption text</figcaption></figure>
      <video muted width="320" height="180"><source src="${t.hls.url('master.m3u8')}#declared" type="application/x-mpegURL"></video>
      <div id="open"></div><div id="closed"></div>
      <iframe src="${t.site.otherOrigin}/p/inner" width="400" height="240"></iframe>
      <script>
        document.getElementById('open').attachShadow({ mode: 'open' }).innerHTML = '<section><video muted src="${clip}#shadow" width="200" height="120"></video></section>';
        document.getElementById('closed').attachShadow({ mode: 'closed' }).innerHTML = '<video muted src="${clip}#closed" width="200" height="120"></video>';
        const add = (id, set) => { const v = document.createElement('video'); v.id = id; v.width = 160; v.height = 90; set(v); document.body.append(v); };
        add('mse', (v) => { v.src = URL.createObjectURL(new MediaSource()); });
        add('stream', (v) => { v.srcObject = document.createElement('canvas').captureStream(); });
        add('empty', () => {});
        add('hidden', (v) => { v.src = '${clip}#hidden'; v.style.display = 'none'; });
        setTimeout(() => add('late', (v) => { v.src = '${clip}#late'; }), 250);
        // A page cannot speak for the sensor: this lives in the page's world, not the extension's.
        window.__gdl = { detect: { snapshot: () => ({ documentId: 'forged', url: 'https://evil.example/', top: true, hints: {}, videos: [{ id: 'forged', epoch: 1, currentSrc: 'https://evil.example/x.mp4#forged' }] }) } };
      </script>`, { title: 'Lesson 3 — Course' });
    const page = await t.ext.context.newPage();
    // A player waiting on a MediaSource holds back the load event, as on real sites.
    await page.goto(t.site.url('/p/watch'), { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('#late');
    await page.waitForFunction(() => document.querySelector('video').readyState >= 1);
    const tabId = await t.ext.tabId(t.app, page);
    const first = await scan(t.app, tabId);
    assert.equal(first.ok, true);
    const list = first.candidates;
    assert.equal(named(list, 'forged'), undefined, 'the page cannot inject candidates');
    const main = named(list, 'main');
    assert.equal(list[0].key, main.key, 'the largest visible video comes first');
    assert.deepEqual([main.source.state, main.width, main.height, main.duration, main.frameId, main.visible], ['ready', 320, 180, 12, 0, true]);
    assert.deepEqual([main.rect.width, main.rect.height], [640, 360]);
    assert.deepEqual(main.hints, { pageTitle: 'Lesson 3 — Course', ogTitle: 'OG title', videoObject: 'Structured name', label: 'Main talk', title: null, caption: 'Caption text' });
    assert.equal(main.pageUrl, t.site.url('/p/watch'));
    for (const tag of ['declared', 'shadow', 'late', 'closed']) assert.equal(named(list, tag)?.source.state, 'ready', `${tag} is found`);
    assert.equal(named(list, 'hidden').visible, false);
    const framed = named(list, 'framed');
    assert.ok(framed.frameId !== 0 && framed.frameUrl.startsWith(t.site.otherOrigin) && framed.pageUrl === t.site.url('/p/watch'), 'a framed video keeps its frame and the page it is watched on');
    assert.equal(framed.hints.pageTitle, 'Lesson 3 — Course', 'named after the page the user sees, not the embed');
    const byKind = (kind) => list.filter((item) => item.source.kind === kind).map((item) => [item.source.state, item.source.reason]);
    assert.deepEqual(byKind('blob'), [['needs-network', null]]);
    assert.deepEqual(byKind('stream'), [['unsupported', 'media-stream']]);
    assert.deepEqual(byKind('none'), [['needs-playback', 'no-source']]);
    assert.equal(list.length, 10);
    const drawn = () => page.evaluate(() => document.querySelectorAll('gdl-overlay, [data-gdl]').length);
    const before = await drawn();
    const again = await scan(t.app, tabId);
    assert.deepEqual(again.candidates.map((item) => item.key).sort(), list.map((item) => item.key).sort(), 'scanning twice changes nothing');
    assert.ok(before <= 1, 'at most the one host element of the on-video buttons');
    assert.equal(await drawn(), before, 'scanning adds nothing to the page');
    assert.deepEqual(t.ext.problems, []);
  } finally { await t.close(); }
});

test('a candidate goes stale when the element loads something else, is replaced, or the page navigates', { skip }, async () => {
  const t = await setup();
  try {
    t.site.page('spa', `<video id="v" muted src="${t.file.url('clip.mp4')}#one" width="640" height="360"></video>`);
    const page = await t.ext.context.newPage();
    await page.goto(t.site.url('/p/spa'));
    await page.waitForFunction(() => document.getElementById('v').readyState >= 1);
    const tabId = await t.ext.tabId(t.app, page);
    const stale = async (candidate) => (await t.app.evaluate(async ({ id, candidate }) => {
      const [{ scanTab }, { isStale }] = await Promise.all([import('/src/app/scan.mjs'), import('/src/core/candidates.mjs')]);
      const now = (await scanTab(chrome, id)).candidates;
      return { stale: isStale(candidate, now), now };
    }, { id: tabId, candidate }));
    const [one] = (await scan(t.app, tabId)).candidates;
    assert.equal((await stale(one)).stale, false);
    await inTab(t.app, tabId, 'globalThis.__changes = 0; globalThis.__gdl.detect.subscribe(() => { globalThis.__changes += 1; });');

    await page.evaluate((src) => { document.getElementById('v').src = src; }, `${t.other.url('different.mp4')}#two`);
    await page.waitForFunction(() => document.getElementById('v').currentSrc.endsWith('#two') && document.getElementById('v').readyState >= 1);
    const second = await stale(one);
    assert.equal(second.stale, true, 'same element, different source');
    const [two] = second.now;
    assert.deepEqual([two.id, two.epoch > one.epoch, two.documentId], [one.id, true, one.documentId]);
    await page.waitForTimeout(300);
    const heard = await inTab(t.app, tabId, 'return globalThis.__changes;');
    assert.ok(heard >= 1, 'subscribers hear about a source change');

    await page.evaluate(() => document.getElementById('v').load());
    await page.waitForFunction(() => document.getElementById('v').readyState >= 1);
    const third = await stale(two);
    assert.equal(third.stale, true, 'same address loaded again is a new load');

    await page.evaluate((src) => { history.pushState({}, '', '/p/spa?next=1'); const v = document.createElement('video'); v.muted = true; v.src = src; v.id = 'v'; document.getElementById('v').replaceWith(v); }, `${t.file.url('clip.mp4')}#three`);
    const fourth = await stale(third.now[0]);
    assert.equal(fourth.stale, true, 'element replaced during in-page navigation');
    assert.deepEqual([fourth.now.length, fourth.now[0].id !== one.id, fourth.now[0].pageUrl], [1, true, t.site.url('/p/spa?next=1')]);
    await page.waitForTimeout(300);
    assert.ok(await inTab(t.app, tabId, 'return globalThis.__changes;') > heard, 'and about a replaced element');

    await page.reload();
    const fifth = await stale(fourth.now[0]);
    assert.equal(fifth.stale, true, 'full navigation');
    assert.notEqual(fifth.now[0].documentId, one.documentId);
    assert.deepEqual(t.ext.problems, []);
  } finally { await t.close(); }
});

test('without access to the site nothing is injected and the scan says so', { skip }, async () => {
  const t = await setup({ hosts: null });
  try {
    t.site.page('plain', `<video muted src="${t.file.url('clip.mp4')}"></video>`);
    const page = await t.ext.context.newPage();
    await page.goto(t.site.url('/p/plain'));
    const tabId = await t.ext.tabId(t.app, page);
    assert.deepEqual(await scan(t.app, tabId), { ok: false, reason: 'no-access', candidates: [], resources: [] });
    assert.deepEqual(t.ext.problems, []);
  } finally { await t.close(); }
});
