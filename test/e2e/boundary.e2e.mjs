// The security boundary, measured in Chromium (task 5.4; SEC-01, E19).
// A web page is untrusted, and so is the script this extension runs inside it: a page that takes over its own
// renderer can say anything that script could say. These tests speak from that script's own world (found through
// the debugging protocol) and from the page itself, and check that neither can read what was downloaded, plant or
// steer a download, open the extension's pages, or load its files.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decodeErrors, hasFfmpeg, mediaFixtures, probe } from '../helpers/media-fixtures.mjs';
import { startSite } from '../helpers/mock-site.mjs';
import { BENCH, MOCK_HOSTS, eventually, launchExtension, patched } from './helpers/extension.mjs';

const PLAYER = '<style>video { display: block; width: 640px; height: 360px; }</style><video id="a" muted></video>';

const skip = hasFfmpeg() ? false : 'needs ffmpeg and ffprobe';
async function world({ without = [] } = {}) {
  const fx = mediaFixtures();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'gdl-boundary-'));
  const saved = path.join(work, 'Downloads');
  fs.mkdirSync(saved);
  const site = await startSite();
  site.page('watch', PLAYER, { title: 'Watch' });
  const copy = patched({ hosts: MOCK_HOSTS, add: ['downloads'], without });
  let ext = await launchExtension({ profile: path.join(work, 'profile'), dir: copy, saveTo: saved });
  const appPages = () => ext.context.pages().filter((page) => page.url().startsWith(ext.url('app.html')));
  return { fx, site, get ext() { return ext; }, saved, appPages, copy,
    async relaunch() { await ext.close(); ext = await launchExtension({ profile: path.join(work, 'profile'), dir: copy, saveTo: saved }); },
    mount: (name, dir, options) => site.mount(name, path.join(fx.root, dir), options),
    jobs: (page) => page.evaluate(async () => Object.entries(await chrome.storage.local.get(null)).filter(([key]) => key.startsWith('job:')).map(([, job]) => job)),
    /** Run an expression in the world of this extension's script inside the page; the value comes back by copy. */
    async scriptWorld(page) {
      const cdp = await ext.context.newCDPSession(page);
      const seen = [];
      cdp.on('Runtime.executionContextCreated', ({ context }) => seen.push(context));
      await cdp.send('Runtime.enable');
      const mine = await eventually(() => seen.find((context) => context.auxData?.type === 'isolated' && String(context.origin).includes(ext.id)), Boolean, 10000);
      assert.ok(mine, `the extension's script world was not found among ${JSON.stringify(seen.map((context) => [context.name, context.origin, context.auxData?.type]))}`);
      return async (expression) => {
        const answer = await cdp.send('Runtime.evaluate', { contextId: mine.id, expression, awaitPromise: true, returnByValue: true });
        if (answer.exceptionDetails) return `threw: ${answer.exceptionDetails.exception?.description ?? answer.exceptionDetails.text}`;
        return answer.result.value;
      };
    },
    async close() { await ext.close(); await site.close(); fs.rmSync(copy, { recursive: true, force: true }); fs.rmSync(work, { recursive: true, force: true }); } };
}

const forged = (url) => ({ title: 'Forged', pageUrl: 'https://forged.example/', videoKey: 'forged', destination: { backend: 'downloads', folder: '' },
  candidate: { url, kind: 'hls', evidence: 'observed', frameUrl: 'https://forged.example/' } });

test('E19: the script inside a page can neither read what was downloaded, plant a download, steer one, nor open the extension\'s pages', async () => {
  const w = await world();
  try {
    const media = w.mount('stream', 'hls-ts', { delayMs: 400 });
    const bait = w.mount('bait', 'hls-ts');
    const app = await w.ext.open('app.html');
    const bench = await w.ext.open(BENCH);
    // One real download, paused: a record with an address in it, and something to steer.
    const added = await bench.evaluate((request) => chrome.runtime.sendMessage({ type: 'job-enqueue', request }),
      { title: 'Private talk', pageUrl: w.site.url('/p/watch'), videoKey: 'real', destination: { backend: 'downloads', folder: '' }, candidate: { url: media.url('index.m3u8'), kind: 'hls', evidence: 'observed', frameUrl: w.site.url('/p/watch') } });
    assert.equal(added?.ok, true);
    await app.locator(`.job[data-id="${added.job.id}"] button[data-action="pause"]`).click();
    await eventually(() => w.jobs(bench), (list) => list[0]?.state === 'paused', 10000);

    const page = await w.ext.context.newPage();
    await page.goto(w.site.url('/p/watch'), { waitUntil: 'domcontentloaded' });
    const inScript = await w.scriptWorld(page);
    assert.equal(await inScript('typeof chrome.runtime.sendMessage'), 'function', 'speaking from the script\'s world');

    // What was downloaded, from where, and the addresses with their tokens: not readable, not writable.
    const read = await inScript('chrome.storage.local.get(null).then((all) => "read " + Object.keys(all).filter((key) => key.startsWith("job:")).length + " job records", (error) => "refused")');
    assert.equal(read, 'refused');
    const plant = await inScript(`chrome.storage.local.set({ 'job:forged': ${JSON.stringify({ id: 'forged', state: 'queued', phase: 'resolving', epoch: 0, order: 99, key: 'k', title: 'Forged', createdAt: 1, updatedAt: 1,
      destination: { backend: 'downloads', folder: '' }, request: forged(bait.url('index.m3u8')) })} }).then(() => 'written', () => 'refused')`);
    assert.equal(plant, 'refused');
    assert.equal(await inScript('chrome.storage.local.remove("ui.locale").then(() => "removed", () => "refused")'), 'refused');

    // Asking the engine: a download of its choosing, and commands on the real one.
    const asked = await inScript(`chrome.runtime.sendMessage({ type: 'job-enqueue', request: ${JSON.stringify(forged(bait.url('index.m3u8')))} }).then((answer) => JSON.stringify(answer ?? null), (error) => 'no answer')`);
    assert.ok(asked === 'null' || asked === 'no answer', asked);
    for (const command of ['resume', 'cancel', 'remove', 'restart']) {
      const told = await inScript(`chrome.runtime.sendMessage({ type: 'job-command', id: ${JSON.stringify(added.job.id)}, command: '${command}' }).then((answer) => JSON.stringify(answer ?? null), () => 'no answer')`);
      assert.ok(told === 'null' || told === 'no answer', `${command}: ${told}`);
    }
    // The channel the extension uses to fetch through a page cannot be opened from a page's side.
    const port = await inScript(`new Promise((resolve) => { const port = chrome.runtime.connect({ name: 'gdl-fetch' }); port.onDisconnect.addListener(() => resolve('closed')); port.onMessage.addListener((message) => resolve('answered ' + JSON.stringify(message)));
      try { port.postMessage({ t: 'open', url: ${JSON.stringify(media.url('index.m3u8'))}, range: null, ifRange: null, credentials: 'include', credit: 4 }); } catch { resolve('closed'); } setTimeout(() => resolve('silent'), 1500); })`);
    assert.ok(port === 'closed' || port === 'silent', port);
    await new Promise((resolve) => setTimeout(resolve, 800));
    const after = await w.jobs(bench);
    assert.deepEqual(after.map((job) => [job.title, job.state]), [['Private talk', 'paused']], 'one job, as the user left it');
    assert.equal(w.site.requestsFor(/^\/m\/bait\//).length, 0, 'nothing of the forged download was asked for');

    // Opening the extension's own pages is for the extension's pages. (The button on a video opens the panel, nothing else.)
    await app.close();
    await inScript(`chrome.runtime.sendMessage({ type: 'open-app', route: 'settings' }).then(() => 1, () => 0)`);
    await new Promise((resolve) => setTimeout(resolve, 1200));
    assert.equal(w.appPages().length, 0, 'the downloads page was not opened by a page');
    const strange = await inScript(`chrome.runtime.sendMessage({ type: 'open-panel', video: '../../x' }).then((answer) => JSON.stringify(answer ?? null), () => 'no answer')`);
    assert.ok(strange === 'null' || strange === 'no answer', strange);
    assert.deepEqual(w.ext.problems, []);
  } finally { await w.close(); }
});

test('E19: the page itself has no way in: no messaging, and none of the extension\'s files or pages can be loaded or framed', async () => {
  const w = await world();
  try {
    const page = await w.ext.context.newPage();
    await page.goto(w.site.url('/p/watch'), { waitUntil: 'domcontentloaded' });
    assert.equal(await page.evaluate(() => typeof globalThis.chrome?.runtime?.sendMessage), 'undefined', 'a page cannot message the extension');
    const reach = await page.evaluate(async (base) => {
      const out = {};
      for (const file of ['app.html', 'panel.html', 'sw.js', 'src/app/engine.mjs', 'manifest.json', 'src/content/page.js']) out[file] = await fetch(base + file).then((response) => `loaded ${response.status}`, () => 'refused');
      out.framed = await new Promise((resolve) => { const frame = document.createElement('iframe'); frame.src = `${base}app.html`; frame.onload = () => { try { resolve(frame.contentDocument ? 'blank' : 'cross-origin document'); } catch { resolve('cross-origin document'); } };
        document.body.append(frame); setTimeout(() => resolve('nothing'), 1500); });
      return out;
    }, w.ext.url(''));
    const { framed, ...files } = reach;
    assert.deepEqual([...new Set(Object.values(files))], ['refused'], JSON.stringify(files));
    // Chromium shows its own error page in the frame; the extension's page is not in it.
    const frames = page.frames().map((frame) => frame.url());
    assert.equal(frames.some((url) => url.startsWith(w.ext.url('')) ), false, `${framed} ${JSON.stringify(frames)}`);
    const manifest = JSON.parse(fs.readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '../../extension/manifest.json'), 'utf8'));
    assert.deepEqual([manifest.web_accessible_resources, manifest.externally_connectable, (manifest.permissions ?? []).concat(manifest.optional_permissions ?? []).includes('cookies')], [undefined, undefined, false]);
  } finally { await w.close(); }
});

test('the button on a video still speaks the language chosen in settings, now that page scripts cannot read the settings themselves', async () => {
  const w = await world();
  try {
    const app = await w.ext.open('app.html');
    await app.evaluate(() => chrome.storage.local.set({ 'ui.locale': 'zh-TW' }));
    const names = async () => {
      const page = await w.ext.context.newPage();
      await page.goto(w.site.url('/p/watch'), { waitUntil: 'domcontentloaded' });
      const cdp = await w.ext.context.newCDPSession(page);
      const read = async () => (await cdp.send('Accessibility.getFullAXTree')).nodes.filter((node) => node.role?.value === 'button').map((node) => node.name?.value);
      const found = await eventually(read, (list) => list.length > 0, 10000);
      await page.close();
      return found;
    };
    assert.deepEqual(await names(), ['下載']);
    await app.evaluate(() => chrome.storage.local.set({ 'ui.locale': 'en' }));
    assert.deepEqual(await names(), ['Download']);
  } finally { await w.close(); }
});

test('the closed storage stays closed across a browser restart, before the worker has said so again', async () => {
  // The worker closes the storage each time it starts. A page restored with the browser could run its script first.
  // Measured by starting the same profile again with a copy of the extension whose worker no longer makes the call.
  const w = await world();
  try {
    const first = await w.ext.open(BENCH);
    await first.evaluate(() => chrome.storage.local.set({ 'job:kept': { id: 'kept', state: 'completed' } }));
    const file = path.join(w.copy, 'sw.js');
    const source = fs.readFileSync(file, 'utf8');
    const call = "chrome.storage.local.setAccessLevel({ accessLevel: 'TRUSTED_CONTEXTS' })";
    assert.equal(source.split(call).length, 2, 'the call is in the worker once');
    await w.ext.close();
    fs.writeFileSync(file, source.replace(call, 'Promise.resolve()'));
    await w.relaunch();
    const page = await w.ext.context.newPage();
    await page.goto(w.site.url('/p/watch'), { waitUntil: 'domcontentloaded' });
    const inScript = await w.scriptWorld(page);
    const read = await inScript('chrome.storage.local.get(null).then((all) => "read " + Object.keys(all).length + " keys", () => "refused")');
    assert.equal(read, 'refused');
  } finally { await w.close(); }
});

test('E19: what a playlist and a title can say: a part that redirects is not followed, parts that are not web addresses are not fetched, and a title cannot place the file', async () => {
  const w = await world();
  try {
    const app = await w.ext.open('app.html');
    await app.getByRole('button', { name: 'English' }).click();
    const bench = await w.ext.open(BENCH);
    const add = async (title, url) => {
      const answer = await bench.evaluate((request) => chrome.runtime.sendMessage({ type: 'job-enqueue', request }),
        { title, pageUrl: w.site.url('/p/watch'), videoKey: title, destination: { backend: 'downloads', folder: '' }, details: { container: { value: 'mp4', from: 'manifest' } },
          candidate: { url, kind: 'hls', evidence: 'observed', frameUrl: w.site.url('/p/watch') } });
      assert.equal(answer?.ok, true, JSON.stringify(answer));
      return answer.job.id;
    };
    const ended = async (id) => eventually(async () => (await w.jobs(bench)).find((job) => job.id === id), (job) => ['completed', 'failed', 'waiting'].includes(job?.state), 60000);

    // 1. The third part answers with a redirect to another origin.
    const landing = w.mount('landing', 'hls-ts');
    const turning = w.mount('turning', 'hls-ts');
    turning.fail(/seg-002/, { status: 302, location: landing.url('seg-002.ts', { host: w.site.url('').replace('127.0.0.1', 'localhost').replace(/\/$/, '') }), times: 50 });
    const firstId = await add('Redirected', turning.url('index.m3u8'));
    const first = await ended(firstId);
    assert.deepEqual([first.state, first.reason, first.detail, first.receipt ?? null], ['failed', 'not-allowed', 'redirect', null]);
    assert.equal(w.site.requestsFor(/^\/m\/landing\//).length, 0, 'where the redirect pointed was never asked');
    assert.equal(w.site.requestsFor(/^\/m\/turning\/seg-002/).length, 1, 'and the part that redirects was asked for once');
    assert.match(await app.locator(`.job[data-id="${firstId}"]`).textContent(), /the server sends a part of it to another address/);
    assert.equal(await app.locator(`.job[data-id="${firstId}"] button[data-action="retry"]`).count(), 0, 'trying again is not offered: it would end the same way');

    // 2. Parts named by addresses that are not on the web.
    const names = ['file:///etc/hosts', `${w.ext.url('manifest.json')}`, 'data:video/mp2t;base64,R0FBQQ==', 'blob:http://127.0.0.1/0c5b1d1e-0000-4000-8000-000000000000', 'ftp://127.0.0.1/seg.ts'];
    for (const [index, name] of names.entries()) {
      const odd = w.mount(`odd${index}`, 'hls-ts', { rewrite: (file) => (file === 'index.m3u8' ? Buffer.from(`#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4,\nseg-000.ts\n#EXTINF:4,\n${name}\n#EXT-X-ENDLIST\n`) : null) });
      const job = await ended(await add(`Odd ${index}`, odd.url('index.m3u8')));
      // Refused when the playlist is read: an address that is not on the web makes the whole playlist one this extension does not take.
      assert.deepEqual([job.state, job.reason, job.detail, job.receipt ?? null], ['failed', 'unsupported', 'scheme', null], `${name}: ${job.state} ${job.reason} ${job.detail}`);
      assert.equal(w.site.requestsFor(new RegExp(`^/m/odd${index}/seg-`)).length, 0, `${name}: refused before any part was asked for`);
    }

    // 3. A title that tries to leave the folder and to dress the file up as something else.
    const plain = w.mount('plain', 'hls-ts');
    const done = await ended(await add('../../../evil/..\\..\\<b>x</b>\u202Egpj.exe\u0000 CON. ', plain.url('index.m3u8')));
    assert.deepEqual([done.state, done.reason], ['completed', null]);
    const all = fs.readdirSync(w.saved, { recursive: true }).map(String).filter((name) => !name.startsWith('.'));
    assert.deepEqual(all, [done.receipt.name], 'one file, directly in the folder');
    assert.match(done.receipt.name, /\.mp4$/);
    assert.doesNotMatch(done.receipt.name, /[\\/<>:"|?*\u0000-\u001f\u202a-\u202e\u2066-\u2069]/);
    assert.equal(fs.readdirSync(path.dirname(w.saved)).filter((name) => /evil|gpj/.test(name)).length, 0);
    // The row shows the title as text.
    assert.equal(await app.locator('.job b').count(), 0);
    assert.deepEqual(w.ext.problems.filter((line) => !/Failed to load resource|net::ERR/.test(line)), []);
  } finally { await w.close(); }
});

// What the extension's own requests do when a server redirects, asked directly from one of its pages.
const redirects = async ([bad, good]) => {
  const answers = [];
  for (let n = 0; n < 8; n += 1) {
    const control = new AbortController();
    const timer = setTimeout(() => control.abort(), 2500);
    answers.push(await fetch(bad, { cache: 'no-store', credentials: 'omit', redirect: 'error', signal: control.signal })
      .then(async (response) => { await response.body?.cancel(); return String(response.status); }, (error) => (error.name === 'AbortError' ? 'no answer' : 'refused')));
    clearTimeout(timer);
  }
  const control = new AbortController();
  const timer = setTimeout(() => control.abort(), 2500);
  const next = await fetch(good, { cache: 'no-store', credentials: 'omit', redirect: 'error', signal: control.signal }).then((response) => String(response.status), (error) => (error.name === 'AbortError' ? 'no answer' : 'refused'));
  clearTimeout(timer);
  return { answers: answers.join(' '), next };
};

test('a redirect that stays on its own origin is followed by the extension itself, one checked step at a time, and the saved file is whole', { skip }, async () => {
  const w = await world();
  try {
    const app = await w.ext.open('app.html');
    await app.getByRole('button', { name: 'English' }).click();
    const bench = await w.ext.open(BENCH);
    // Every part of the stream answers "go to the store", and the store answers once more "go to the node": two steps each.
    const node = w.mount('node', 'hls-ts');
    const store = w.mount('store', 'hls-ts');
    const front = w.mount('front', 'hls-ts');
    store.fail(/seg-\d+\.ts/, { status: 307, location: (file) => node.url(file), times: 1000 });
    front.fail(/seg-\d+\.ts/, { status: 302, location: (file) => store.url(file), times: 1000 });
    const answer = await bench.evaluate((request) => chrome.runtime.sendMessage({ type: 'job-enqueue', request }),
      { title: 'Moved', pageUrl: w.site.url('/p/watch'), videoKey: 'moved', destination: { backend: 'downloads', folder: '' }, details: { container: { value: 'mp4', from: 'manifest' } },
        candidate: { url: front.url('index.m3u8'), kind: 'hls', evidence: 'observed', frameUrl: w.site.url('/p/watch') } });
    assert.equal(answer?.ok, true, JSON.stringify(answer));
    const done = await eventually(async () => (await w.jobs(bench)).find((job) => job.id === answer.job.id), (job) => ['completed', 'failed', 'waiting'].includes(job?.state), 60000);
    assert.deepEqual([done.state, done.reason, done.detail], ['completed', null, null]);
    const made = probe(path.join(w.saved, done.receipt.name));
    assert.deepEqual([made.video.packets, made.audio.packets, decodeErrors(path.join(w.saved, done.receipt.name))], [w.fx.reference.video.packets, w.fx.reference.audio.packets, 0]);
    const parts = (name) => w.site.requestsFor(new RegExp(`^/m/${name}/seg-`)).filter((entry) => entry.method === 'GET');
    assert.deepEqual([parts('front').length, parts('store').length, parts('node').length], [6, 6, 6], 'each part: asked, sent on, sent on again, fetched');
    assert.ok(parts('node').every((entry) => entry.status === 200 || entry.status === 206));
    assert.deepEqual(w.ext.problems, []);
  } finally { await w.close(); }
});

test('a server that keeps redirecting cannot wear the connection to its host out: each answer arrives as a 3xx status and the host still answers', async () => {
  const w = await world();
  try {
    const mount = w.mount('turning', 'hls-ts');
    mount.fail(/seg-002/, { status: 302, location: mount.url('seg-001.ts'), times: 50 });
    for (const where of [await w.ext.open(BENCH), w.ext.worker]) {
      assert.deepEqual(await where.evaluate(redirects, [mount.url('seg-002.ts'), mount.url('index.m3u8')]), { answers: '302 302 302 302 302 302 302 302', next: '200' });
    }
    assert.equal(w.site.requestsFor(/seg-001/).length, 0, 'the address named was not asked');
    // A page's own requests are not touched by the rule: the browser follows its redirects as before.
    const page = await w.ext.context.newPage();
    await page.goto(w.site.url('/p/watch'), { waitUntil: 'domcontentloaded' });
    assert.deepEqual(await page.evaluate(async (url) => { const response = await fetch(url); return [response.status, response.redirected]; }, mount.url('seg-002.ts')), [200, true]);
  } finally { await w.close(); }
});

test('why the rule is there: without it Chromium refuses the redirect and never gives the connection back, and after six the host is out of reach', async () => {
  // A copy of the extension without the permission. If this test starts failing because the host answers, Chromium has
  // changed, and the rule (and its permission) can be reconsidered.
  const w = await world({ without: ['declarativeNetRequestWithHostAccess'] });
  try {
    const mount = w.mount('turning', 'hls-ts');
    mount.fail(/seg-002/, { status: 302, location: mount.url('seg-001.ts'), times: 50 });
    const bench = await w.ext.open(BENCH);
    assert.deepEqual(await bench.evaluate(redirects, [mount.url('seg-002.ts'), mount.url('index.m3u8')]), { answers: 'refused refused refused refused refused refused no answer no answer', next: 'no answer' });
    assert.equal(w.site.requestsFor(/seg-001/).length, 0, 'refused either way: the address named is never asked');
  } finally { await w.close(); }
});
