import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { pageFetch } from '../../extension/src/app/page-fetch.mjs';
import { openUnit } from '../../extension/src/app/transport.mjs';
import { portPair } from '../helpers/fake-ports.mjs';

const ID = 'ext-id';
const RELAY = fs.readFileSync(new URL('../../extension/src/content/relay.js', import.meta.url), 'utf8');
const pattern = (n, seed = 3) => { const bytes = new Uint8Array(n); for (let i = 0; i < n; i += 1) bytes[i] = (i * 31 + seed) & 255; return bytes; };

// A page with the relay script in it. `respond(url, init)` plays the network as the page sees it.
function page(respond, { sender = { id: ID, url: `chrome-extension://${ID}/app.html` }, receiver = true } = {}) {
  const fetched = [];
  const onConnect = [];
  const pairs = [];
  const world = { chrome: { runtime: { id: ID, getURL: (path) => `chrome-extension://${ID}/${path}`, onConnect: { addListener: (fn) => onConnect.push(fn) } } },
    fetch: async (url, init) => { const call = { url, init, aborted: false, pulled: 0 }; fetched.push(call); init.signal?.addEventListener('abort', () => { call.aborted = true; }); return respond(url, init, call); },
    AbortController, URL, Uint8Array, btoa, setTimeout, clearTimeout, Promise, Headers, location: { origin: 'https://site.example' } };
  world.globalThis = world;
  const injected = [];
  const chrome = {
    runtime: { id: ID },
    scripting: { executeScript: async (details) => { injected.push(details); if (receiver) vm.runInNewContext(RELAY, world); return [{}]; } },
    tabs: { connect: (tabId, info) => {
      const pair = portPair(info.name, sender);
      pairs.push(pair);
      if (onConnect.length) for (const listener of onConnect) listener(pair.far); else setImmediate(() => pair.far.disconnect());
      return pair.near;
    } },
  };
  return { chrome, fetched, injected, pairs, world };
}
// A response whose body hands out `data` in pieces and counts how much was taken.
function answer(data, { status = 200, headers = {}, piece = 100000, call } = {}) {
  let at = 0;
  return { ok: status >= 200 && status < 300, status, headers: new Headers(headers),
    body: new ReadableStream({ pull(controller) {
      if (at >= data.length) return controller.close();
      const part = data.subarray(at, Math.min(data.length, at + piece));
      at += part.length;
      if (call) call.pulled = at;
      controller.enqueue(part);
      return undefined;
    } }, { highWaterMark: 0 }) };
}
const readAll = async (response) => { const parts = []; for await (const chunk of response.body) parts.push(chunk); return Buffer.concat(parts); };
const settle = () => new Promise((resolve) => setTimeout(resolve, 30));

test('a request made through the page returns the same status, headers and bytes, and is sent as the page would send it', async () => {
  const data = pattern(1048576 + 123);
  const site = page((url, init, call) => answer(data, { status: 206, call, headers: { 'Content-Range': `bytes 0-${data.length - 1}/${data.length}`, ETag: '"v1"', 'Content-Length': String(data.length), 'Content-Type': 'video/mp4', 'Set-Cookie': 'x=1' } }));
  const fetch = pageFetch(site.chrome, { tabId: 5, documentId: 'DOC' });
  const response = await fetch('https://site.example/v.mp4', { credentials: 'omit', redirect: 'follow', headers: { Range: 'bytes=0-', 'If-Range': '"v1"', Cookie: 'stolen=1' } });
  assert.deepEqual([response.ok, response.status, response.headers.get('content-range'), response.headers.get('etag'), response.headers.get('content-type')],
    [true, 206, `bytes 0-${data.length - 1}/${data.length}`, '"v1"', 'video/mp4']);
  assert.equal(response.headers.get('set-cookie'), null, 'only the headers a download needs come back');
  assert.ok(Buffer.from(data).equals(await readAll(response)));
  const { url, init } = site.fetched[0];
  assert.deepEqual([url, init.credentials, init.redirect, init.cache, init.method ?? 'GET', { ...init.headers }], ['https://site.example/v.mp4', 'omit', 'error', 'no-store', 'GET', { Range: 'bytes=0-', 'If-Range': '"v1"' }],
    'the relay never follows redirects and forwards only the range headers');
  assert.deepEqual(site.injected.map((item) => [item.target, item.files]), [[{ tabId: 5, documentIds: ['DOC'] }, ['src/content/relay.js']]]);
  await fetch('https://cdn.example/other.mp4', {}).then(readAll);
  assert.equal(site.injected.length, 1, 'the relay is put into the page once');
});

test('the page does not read ahead of what the extension has taken', async () => {
  const data = pattern(8 * 1048576);
  const site = page((url, init, call) => answer(data, { call }));
  const response = await pageFetch(site.chrome, { tabId: 5, documentId: 'DOC' })('https://cdn.example/big.ts', {});
  await settle();
  const { pulled } = site.fetched[0];
  assert.ok(pulled <= 2 * 1048576, `read ${pulled} bytes from the network with nobody consuming`);
  assert.ok(site.pairs[0].farState.sent.filter((message) => message.t === 'data').length <= 4, 'at most the granted window was posted');
  assert.ok(Buffer.from(data).equals(await readAll(response)), 'and the rest arrives once it is asked for');
});

test('cancelling lets go of the page\'s request', async () => {
  const site = page((url, init, call) => answer(pattern(8 * 1048576), { call }));
  const control = new AbortController();
  const response = await pageFetch(site.chrome, { tabId: 5, documentId: 'DOC' })('https://cdn.example/big.ts', { signal: control.signal });
  const reader = response.body.getReader();
  await reader.read();
  control.abort();
  await assert.rejects(async () => { for (;;) if ((await reader.read()).done) break; }, { name: 'AbortError' });
  await settle();
  assert.equal(site.fetched[0].aborted, true);
});

test('the relay answers only the extension\'s own pages, and only plain reads of web addresses', async () => {
  const ok = () => answer(pattern(10));
  for (const sender of [{ id: 'another-extension', url: 'chrome-extension://another-extension/x.html' }, { id: ID, url: 'https://site.example/watch' }, { id: ID }]) {
    const stranger = page(ok, { sender });
    await assert.rejects(() => pageFetch(stranger.chrome, { tabId: 5, documentId: 'DOC' })('https://cdn.example/a.ts', {}), /refused|gone/i, JSON.stringify(sender));
    assert.equal(stranger.fetched.length, 0);
  }
  const site = page(ok);
  const fetch = pageFetch(site.chrome, { tabId: 5, documentId: 'DOC' });
  for (const url of ['file:///etc/passwd', `chrome-extension://${ID}/app.html`, 'data:text/plain,hi', 'blob:https://site.example/1', 'javascript:1', 'not a url']) await assert.rejects(() => fetch(url, {}), /refused/, url);
  await assert.rejects(() => fetch('https://cdn.example/a.ts', { headers: { Range: 'bytes=0-1, 5-9' } }), /refused/);
  await assert.rejects(() => fetch('https://cdn.example/a.ts', { method: 'POST' }), /refused/);
  await assert.rejects(() => fetch('https://cdn.example/a.ts', { body: 'x' }), /refused/);
  assert.equal(site.fetched.length, 0, 'none of these reached the network');
  // A raw message that skips the client's own checks is refused by the page side as well.
  const live = page(ok);
  await pageFetch(live.chrome, { tabId: 5, documentId: 'DOC' })('https://cdn.example/ok.ts', {}).then(readAll);
  for (const open of [{ method: 'POST', credentials: 'omit' }, { credentials: 'same-origin' }, { credentials: 'omit', url: 'file:///etc/passwd' }, { credentials: 'omit', range: 'bytes=0-1\r\nX: y' }, { credentials: 'omit', credit: 1000 }]) {
    const raw = live.chrome.tabs.connect(5, { name: 'gdl-fetch' });
    const replies = [];
    raw.onMessage.addListener((message) => replies.push(message));
    raw.postMessage({ t: 'open', url: 'https://cdn.example/a.ts', credit: 4, ...open });
    await settle();
    assert.deepEqual(replies, [{ t: 'error', kind: 'refused' }], JSON.stringify(open));
  }
  assert.equal(live.fetched.length, 1, 'only the one honest request reached the network');
});

test('a page that is gone, or goes away mid-download, is reported as the source being gone; a failed request as a network failure', async () => {
  const absent = page(() => answer(pattern(10)), { receiver: false });
  const gone = await pageFetch(absent.chrome, { tabId: 5, documentId: 'DOC' })('https://cdn.example/a.ts', {}).catch((error) => error);
  assert.equal(gone.sourceGone, true);
  const noAccess = page(() => answer(pattern(10)));
  noAccess.chrome.scripting.executeScript = async () => { throw new Error('Cannot access contents of the page'); };
  assert.equal((await pageFetch(noAccess.chrome, { tabId: 5, documentId: 'DOC' })('https://cdn.example/a.ts', {}).catch((error) => error)).sourceGone, true);

  const site = page((url, init, call) => answer(pattern(8 * 1048576), { call }));
  const response = await pageFetch(site.chrome, { tabId: 5, documentId: 'DOC' })('https://cdn.example/big.ts', {});
  const reader = response.body.getReader();
  await reader.read();
  site.pairs[0].far.disconnect();
  const error = await (async () => { for (;;) if ((await reader.read()).done) return null; })().catch((caught) => caught);
  assert.equal(error?.sourceGone, true);

  const failing = page(async () => { throw new TypeError('Failed to fetch'); });
  const failed = await pageFetch(failing.chrome, { tabId: 5, documentId: 'DOC' })('https://cdn.example/a.ts', {}).catch((caught) => caught);
  assert.deepEqual([failed.name, failed.sourceGone ?? false], ['TypeError', false]);
});

test('the transport treats the page like any other context, and names a missing page for what it is', async () => {
  const data = pattern(300000);
  const site = page((url, init, call) => answer(data.subarray(1000, 3000), { status: 206, call, headers: { 'Content-Range': 'bytes 1000-2999/300000', ETag: '"v1"' } }));
  const opened = await openUnit({ fetch: pageFetch(site.chrome, { tabId: 5, documentId: 'DOC' }), unit: { url: 'https://cdn.example/v.mp4', offset: 1000, length: 2000 }, policy: { allowed: true, credentials: 'include', redirect: 'error' }, ifRange: '"v1"', total: 300000 });
  const parts = [];
  for await (const chunk of opened.chunks) parts.push(chunk);
  assert.ok(Buffer.concat(parts).equals(Buffer.from(data.subarray(1000, 3000))));
  const absent = page(() => answer(pattern(10)), { receiver: false });
  const error = await openUnit({ fetch: pageFetch(absent.chrome, { tabId: 5, documentId: 'DOC' }), unit: 'https://cdn.example/a.ts', policy: { allowed: true, credentials: 'omit', redirect: 'error' } }).catch((caught) => caught);
  assert.equal(error.kind, 'source-gone');
});

test('to another origin the page sends no If-Range (it would need the server\'s leave first) and says the headers it got were filtered', async () => {
  const site = page(() => answer(pattern(10), { status: 206, headers: { 'Content-Length': '10' } }));
  const fetch = pageFetch(site.chrome, { tabId: 5, documentId: 'DOC' });
  const far = await fetch('https://cdn.example/v.mp4', { headers: { Range: 'bytes=0-9', 'If-Range': '"v1"' } });
  await readAll(far);
  const near = await fetch('https://site.example/v.mp4', { headers: { Range: 'bytes=0-9', 'If-Range': '"v1"' } });
  await readAll(near);
  assert.deepEqual(site.fetched.map((call) => ({ ...call.init.headers })), [{ Range: 'bytes=0-9' }, { Range: 'bytes=0-9', 'If-Range': '"v1"' }]);
  assert.deepEqual([far.limitedHeaders, near.limitedHeaders], [true, false]);
});
