import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MOCK_HOSTS, launchExtension } from './helpers/extension.mjs';
import { hasFfmpeg, mediaFixtures } from '../helpers/media-fixtures.mjs';
import { startSite } from '../helpers/mock-site.mjs';

const skip = hasFfmpeg() ? false : 'needs ffmpeg and ffprobe';
// What a script-driven player does, without being one: attach a MediaSource to the element
// and fetch the playlist (and its first variant) from script.
const PLAYER = `<script>
  window.attach = (video) => { video.src = URL.createObjectURL(new MediaSource()); };
  window.load = async (url) => {
    const text = await (await fetch(url)).text();
    const first = text.split('\\n').find((line) => line.trim() && !line.startsWith('#'));
    if (first && /\\.m3u8/.test(first)) await fetch(new URL(first, url));
  };
</script>`;
const resolve = (app, tabId) => app.evaluate(async (id) => (await import('/src/app/resolve.mjs')).resolveTab({ chrome, fetch: (...args) => fetch(...args) }, id), tabId);
const brief = (video) => [video.state, video.reason, video.options.map((option) => [new URL(option.url).pathname.split('/').pop(), option.kind, option.evidence])];
async function eventually(read, check, ms = 5000) {
  let value;
  for (const end = Date.now() + ms; Date.now() < end; ) { value = await read(); if (check(value)) return value; await new Promise((r) => setTimeout(r, 100)); }
  return value;
}

async function setup() {
  const fixtures = mediaFixtures();
  const site = await startSite();
  const ext = await launchExtension({ hosts: MOCK_HOSTS });
  const app = await ext.open('app.html');
  const open = async (name) => {
    const page = await ext.context.newPage();
    await page.goto(site.url(`/p/${name}`), { waitUntil: 'domcontentloaded' });
    return { page, tabId: await ext.tabId(app, page) };
  };
  return { fixtures, site, ext, app, open, mount: (name, dir, options) => site.mount(name, path.join(fixtures.root, dir), options), async close() { await ext.close(); await site.close(); } };
}

test('playlists are recognised by content, matched to the right player, and no media is fetched to find out', { skip }, async () => {
  const t = await setup();
  const misc = fs.mkdtempSync(path.join(os.tmpdir(), 'gdl-misc-'));
  try {
    fs.writeFileSync(path.join(misc, 'notes.txt'), 'just some words\n');
    fs.writeFileSync(path.join(misc, 'fake.m3u8'), '<html><body>#EXTM3U not really</body></html>');
    fs.writeFileSync(path.join(misc, 'data.json'), '{"playlist":"#EXTM3U"}');
    const other = t.site.mount('misc', misc);
    const hls = t.mount('hls', 'hls-ts', { alias: { 'list.txt': 'master.m3u8' }, contentType: { 'list.txt': 'text/plain' } });
    const dash = t.mount('dash', 'dash-number', { alias: { stream: 'manifest.mpd' }, contentType: { stream: 'application/octet-stream' } });
    const file = t.mount('file', 'file');
    t.site.page('watch', `${PLAYER}
      <video id="a" muted width="640" height="360"></video>
      <video id="b" muted width="320" height="180"><source src="${dash.url('stream')}"></video>
      <video id="c" muted preload="none" width="200" height="120" src="${file.url('clip.mp4')}"></video>
      <script>(async () => {
        attach(document.getElementById('a'));
        await load('${hls.url('list.txt')}');
        for (const url of ['${other.url('notes.txt')}', '${other.url('fake.m3u8')}', '${other.url('data.json')}']) await fetch(url);
        attach(document.getElementById('b'));
        document.title = 'loaded';
      })();</script>`);
    const { page, tabId } = await t.open('watch');
    await page.waitForFunction(() => document.title === 'loaded');
    // Responses are recorded as they arrive; wait for the picture to be complete, not merely plausible.
    const result = await eventually(() => resolve(t.app, tabId), (value) => value.videos.every((video) => video.state === 'ready')
      && value.videos[0]?.options[0]?.url.endsWith('list.txt'));
    assert.equal(result.ok, true);
    const [a, b, c] = result.videos;
    assert.deepEqual(brief(a), ['ready', null, [['list.txt', 'hls', 'observed']]], 'a playlist named .txt and served as text/plain; its variants are not separate choices');
    // `b` first loaded its declared source and was then handed a Blob. Whether the page's other playlist is still
    // listed behind the declared one depends on whether the sensor saw that hand-over; the declared one leads either way.
    assert.deepEqual([b.state, brief(b)[2][0]], ['ready', ['stream', 'dash', 'declared']], 'a Blob src beside a declared source');
    assert.deepEqual(brief(b)[2].slice(1).filter((item) => item.join() !== 'list.txt,hls,observed'), []);
    assert.deepEqual(brief(c), ['ready', null, [['clip.mp4', 'file', 'element']]], 'never played, still listed');
    assert.equal(b.options[0].duration, 12);
    const byExtension = (pattern) => t.site.requestsFor(pattern);
    assert.equal(byExtension(/\.(ts|m4s)$/).length, 0, 'no segment was fetched by anyone');
    assert.deepEqual(byExtension(/clip\.mp4$/).map((entry) => [entry.range, entry.bytes <= 65536]), [['bytes=0-65535', true]], 'the file was only sniffed');
    assert.deepEqual(t.ext.problems, []);
  } finally { fs.rmSync(misc, { recursive: true, force: true }); await t.close(); }
});

test('two players, or a pre-roll, give a choice instead of a guess', { skip }, async () => {
  const t = await setup();
  try {
    const hls = t.mount('hls', 'hls-ts');
    const other = t.mount('other', 'other');
    t.site.page('two', `${PLAYER}<video id="a" muted width="640" height="360"></video><video id="b" muted width="320" height="180"></video>
      <script>(async () => { attach(document.getElementById('a')); attach(document.getElementById('b')); await load('${hls.url('master.m3u8')}'); await load('${other.url('index.m3u8')}'); document.title = 'loaded'; })();</script>`);
    t.site.page('preroll', `${PLAYER}<video id="a" muted width="640" height="360" src="${other.url('low.mp4')}"></video>
      <script>(async () => { await load('${hls.url('index.m3u8')}'); document.title = 'loaded'; })();</script>`);
    const two = await t.open('two');
    await two.page.waitForFunction(() => document.title === 'loaded');
    const both = await eventually(() => resolve(t.app, two.tabId), (value) => value.videos.every((video) => video.options.length === 2));
    for (const video of both.videos) assert.deepEqual(brief(video), ['ambiguous', null, [['index.m3u8', 'hls', 'observed'], ['master.m3u8', 'hls', 'observed']]]);
    const ad = await t.open('preroll');
    await ad.page.waitForFunction(() => document.title === 'loaded');
    const [video] = (await eventually(() => resolve(t.app, ad.tabId), (value) => value.videos[0].options.length === 2)).videos;
    assert.deepEqual(brief(video), ['ambiguous', null, [['index.m3u8', 'hls', 'observed'], ['low.mp4', 'file', 'element']]], 'the programme is listed first; the playing file is not assumed to be it');
    assert.deepEqual(t.ext.problems, []);
  } finally { await t.close(); }
});

test('a late playlist is picked up, a switched video drops the old one, and a stopped worker wakes for new responses', { skip }, async () => {
  const t = await setup();
  try {
    const hls = t.mount('hls', 'hls-ts');
    const other = t.mount('other', 'other');
    t.site.page('late', `${PLAYER}<video id="v" muted width="640" height="360"></video><script>attach(document.getElementById('v'));</script>`);
    const { page, tabId } = await t.open('late');
    const first = (await resolve(t.app, tabId)).videos[0];
    assert.deepEqual(brief(first), ['needs-playback', 'no-source', []], 'nothing has been loaded yet');

    await page.evaluate((url) => window.load(url), hls.url('master.m3u8'));
    const second = (await eventually(() => resolve(t.app, tabId), (value) => value.videos[0].state === 'ready')).videos[0];
    assert.deepEqual(brief(second), ['ready', null, [['master.m3u8', 'hls', 'observed']]]);
    assert.equal(second.key, first.key, 'the same load of the same element');

    await page.evaluate(() => window.attach(document.getElementById('v')));
    const third = (await eventually(() => resolve(t.app, tabId), (value) => value.videos[0].key !== first.key)).videos[0];
    assert.deepEqual(brief(third), ['needs-playback', 'no-source', []], 'the previous video\'s playlist is not offered for the next one');

    const worker = await t.ext.stopWorker(t.app);
    assert.equal(worker.gone, true, 'the service worker was stopped');

    await page.evaluate((url) => window.load(url), other.url('index.m3u8'));
    const fourth = (await eventually(() => resolve(t.app, tabId), (value) => value.videos[0].state === 'ready')).videos[0];
    assert.deepEqual(brief(fourth), ['ready', null, [['index.m3u8', 'hls', 'observed']]], 'only the new playlist, seen by a worker that had to wake up');
    assert.equal(await worker.running(), true, 'the response woke the worker');
    assert.deepEqual(t.ext.problems, []);
  } finally { await t.close(); }
});

test('encrypted, live, protected and multi-period sources are listed with the reason, each in its own frame', { skip }, async () => {
  const t = await setup();
  try {
    const other = t.mount('other', 'other');
    const cases = { enc: ['encrypted.m3u8', 'encrypted'], live: ['live.m3u8', 'live'], drm: ['protected.mpd', 'protected'], periods: ['multi-period.mpd', 'multi-period'] };
    for (const [name, [file]] of Object.entries(cases)) {
      t.site.page(name, `${PLAYER}<video id="v" muted width="300" height="170"></video><script>(async () => { attach(document.getElementById('v')); await load('${other.url(file)}'); parent.postMessage('${name}', '*'); })();</script>`);
    }
    t.site.page('frames', `<script>window.seen = []; addEventListener('message', (event) => window.seen.push(event.data));</script>
      ${Object.keys(cases).map((name) => `<iframe src="/p/${name}" width="320" height="190"></iframe>`).join('')}`);
    const { page, tabId } = await t.open('frames');
    await page.waitForFunction(() => window.seen.length === 4);
    const result = await eventually(() => resolve(t.app, tabId), (value) => value.videos.length === 4 && value.videos.every((video) => video.state === 'unsupported'));
    const byFrame = Object.fromEntries(result.videos.map((video) => [new URL(video.frameUrl).pathname.split('/').pop(), [video.state, video.reason, video.options.length, video.pageUrl]]));
    for (const [name, [, reason]] of Object.entries(cases)) assert.deepEqual(byFrame[name], ['unsupported', reason, 1, t.site.url('/p/frames')], name);
    assert.equal(new Set(result.videos.map((video) => video.documentId)).size, 4, 'each frame is its own document');
    assert.deepEqual(t.ext.problems, []);
  } finally { await t.close(); }
});

test('a video first met while its load is already under way is not mistaken for one that had an earlier load', { skip }, async () => {
  const t = await setup();
  try {
    const stream = t.mount('stream', 'hls-ts');
    t.site.page('late', `${PLAYER}<main></main>`);
    const { page, tabId } = await t.open('late');
    assert.equal((await eventually(() => resolve(t.app, tabId), (result) => result.ok)).ok, true);
    // The player fetches its playlist first...
    await page.evaluate((url) => window.load(url), stream.url('master.m3u8'));
    // ...then gives a new element its source, and the page script meets that element before the element has
    // announced the load (the announcement is queued). Done in the page script's own world to make the order certain.
    await t.app.evaluate(async (id) => chrome.scripting.executeScript({ target: { tabId: id }, func: () => {
      const video = document.createElement('video');
      video.muted = true;
      video.src = URL.createObjectURL(new MediaSource());
      document.querySelector('main').append(video);
      globalThis.__gdl.detect.snapshot();
    } }), tabId);
    const result = await eventually(() => resolve(t.app, tabId), (value) => value.videos.length === 1 && value.videos[0].startedAt !== null);
    assert.equal(result.videos.length, 1);
    assert.notEqual(result.videos[0].startedAt, null, 'the start of the load was seen after the element was met');
    assert.deepEqual(brief(result.videos[0]), ['ready', null, [['master.m3u8', 'hls', 'observed']]], 'the playlist fetched just before belongs to this load');
  } finally { await t.close(); }
});

// Found on a public media wiki page (site survey, 2026-12-29).
test('a player that starts its element twice: the playlist fetched in between belongs to the video now playing, by its length, and not to idle elements beside it', { skip }, async () => {
  const t = await setup();
  try {
    const stream = t.mount('stream', 'hls-fmp4');
    const other = t.mount('other', 'other');
    t.site.page('twice', `${PLAYER}<video id="v" muted width="640" height="360"></video><video id="idle" width="320" height="180"></video><script>
      window.twice = async (playlist, init, seconds) => {
        const video = document.getElementById('v');
        attach(video);
        await new Promise((r) => setTimeout(r, 50));
        await load(playlist);
        const source = new MediaSource();
        video.src = URL.createObjectURL(source);
        await new Promise((r) => source.addEventListener('sourceopen', r, { once: true }));
        const buffer = source.addSourceBuffer('video/mp4; codecs="avc1.42c00c,mp4a.40.2"');
        buffer.appendBuffer(await (await fetch(init)).arrayBuffer());
        await new Promise((r) => buffer.addEventListener('updateend', r, { once: true }));
        source.duration = seconds;
      };
    </script>`);
    const { page, tabId } = await t.open('twice');
    assert.equal((await eventually(() => resolve(t.app, tabId), (result) => result.ok && result.videos.length === 2)).videos.length, 2);
    const text = fs.readFileSync(path.join(t.fixtures.root, 'hls-fmp4/index.m3u8'), 'utf8');
    const seconds = [...text.matchAll(/#EXTINF:([\d.]+)/g)].reduce((sum, match) => sum + Number(match[1]), 0);
    await page.evaluate(([playlist, init, length]) => window.twice(playlist, init, length), [stream.url('index.m3u8'), stream.url('init.mp4'), seconds]);
    const result = await eventually(() => resolve(t.app, tabId), (value) => value.videos.some((video) => video.state === 'ready'), 8000);
    const playing = result.videos.find((video) => video.source.kind === 'blob');
    const idle = result.videos.find((video) => video.source.kind === 'none');
    assert.ok(playing.previousStartedAt !== null && playing.startedAt > playing.previousStartedAt, 'the element was started twice');
    assert.ok(Math.abs(playing.duration - seconds) < 0.5, `the element has its length: ${playing.duration}`);
    assert.deepEqual(brief(playing), ['ready', null, [['index.m3u8', 'hls', 'observed']]]);
    assert.deepEqual(brief(idle), ['needs-playback', 'no-source', []], 'the element that loaded nothing is not offered the other one\'s playlist');
    // A playlist of another length fetched before the next start is still the previous video's.
    await page.evaluate(async (url) => { await window.load(url); window.attach(document.getElementById('v')); }, other.url('index.m3u8'));
    const next = await eventually(() => resolve(t.app, tabId), (value) => value.videos.find((video) => video.id === playing.id)?.key !== playing.key);
    assert.deepEqual(brief(next.videos.find((video) => video.id === playing.id)), ['needs-playback', 'no-source', []]);
    assert.deepEqual(t.ext.problems, []);
  } finally { await t.close(); }
});
