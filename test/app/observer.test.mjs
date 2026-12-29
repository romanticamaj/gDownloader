import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installObserver, readObserved } from '../../extension/src/app/observer.mjs';
import { resolveTab } from '../../extension/src/app/resolve.mjs';

function fakeChrome() {
  const data = {};
  const listeners = {};
  const event = (name) => ({ addListener(fn, ...rest) { listeners[name] = { fn, rest }; } });
  return { data, listeners, runtime: { id: 'ext' },
    storage: { session: { async get(key) { return key in data ? { [key]: structuredClone(data[key]) } : {}; }, async set(items) { Object.assign(data, structuredClone(items)); }, async remove(key) { delete data[key]; } } },
    webRequest: { onHeadersReceived: event('headers') }, tabs: { onRemoved: event('removed') } };
}
const headers = (type, length) => [{ name: 'Content-Type', value: type }, ...(length === undefined ? [] : [{ name: 'content-length', value: String(length) }])];
const details = (extra = {}) => ({ tabId: 5, frameId: 0, documentId: 'DOC', url: 'https://cdn.example/a.m3u8', type: 'xmlhttprequest', method: 'GET', statusCode: 200, timeStamp: 1000,
  responseHeaders: headers('application/vnd.apple.mpegurl', 300), initiator: 'https://site.example', ...extra });

test('the observer remembers playlist-like responses per tab and forgets them when the tab navigates or closes', async () => {
  const chrome = fakeChrome();
  const observer = installObserver(chrome);
  assert.deepEqual(chrome.listeners.headers.rest, [{ urls: ['http://*/*', 'https://*/*'] }, ['responseHeaders']], 'read-only: no blocking, no request headers');
  const fire = chrome.listeners.headers.fn;
  fire(details());
  fire(details({ url: 'https://cdn.example/seg1.ts', responseHeaders: headers('video/mp2t', 900000), timeStamp: 1100 }));
  fire(details({ url: 'https://cdn.example/list.txt', responseHeaders: headers('text/plain'), timeStamp: 1200, frameId: 3, documentId: 'FRAME' }));
  fire(details({ url: 'https://cdn.example/own.m3u8', initiator: 'chrome-extension://ext', timeStamp: 1300 }));
  fire(details({ tabId: -1, url: 'https://cdn.example/background.m3u8' }));
  fire(details({ tabId: 6, url: 'https://cdn.example/other-tab.mpd', responseHeaders: headers('application/dash+xml') }));
  await observer.idle();
  assert.deepEqual(await readObserved(chrome, 5), [
    { url: 'https://cdn.example/a.m3u8', documentId: 'DOC', frameId: 0, time: 1000, hint: 'manifest' },
    { url: 'https://cdn.example/list.txt', documentId: 'FRAME', frameId: 3, time: 1200, hint: 'possible' }]);
  assert.equal((await readObserved(chrome, 6)).length, 1);
  fire(details({ type: 'main_frame', url: 'https://site.example/next', responseHeaders: headers('text/html') }));
  fire(details({ url: 'https://cdn.example/after.m3u8', documentId: 'DOC2', timeStamp: 2000 }));
  await observer.idle();
  assert.deepEqual((await readObserved(chrome, 5)).map((item) => item.url), ['https://cdn.example/after.m3u8'], 'a new page starts clean');
  chrome.listeners.removed.fn(5);
  await observer.idle();
  assert.deepEqual(await readObserved(chrome, 5), []);
  assert.deepEqual(Object.keys(chrome.data), ['observed:6']);
  assert.deepEqual(await readObserved(chrome, 77), []);
});

const MEDIA = '#EXTM3U\n#EXTINF:4,\na.ts\n#EXT-X-ENDLIST\n';
function fakeFetch(bodies) {
  const calls = [];
  const fetch = async (url, options = {}) => {
    const call = { url, range: options.headers?.Range ?? null, credentials: options.credentials, redirect: options.redirect };
    calls.push(call);
    const body = bodies[url];
    if (body === undefined) return { ok: false, status: 404, headers: new Headers(), body: null };
    if (body instanceof Error) throw body;
    const all = typeof body === 'string' ? new TextEncoder().encode(body) : body;
    const ranged = options.headers?.Range && !bodies.noRange?.includes(url);
    const end = ranged ? Math.min(all.length, Number(/bytes=0-(\d+)/.exec(options.headers.Range)[1]) + 1) : all.length;
    let sent = 0;
    const stream = new ReadableStream({ pull(controller) { if (sent >= end) return controller.close(); const next = Math.min(end, sent + 16384); controller.enqueue(all.subarray(sent, next)); sent = next; return undefined; }, cancel() { call.canceledAt = sent; } });
    return { ok: true, status: ranged ? 206 : 200, headers: new Headers(ranged ? { 'Content-Range': `bytes 0-${end - 1}/${all.length}` } : {}), body: stream };
  };
  return { fetch, calls };
}
const snapshot = (videos, extra = {}) => ({ documentId: 'own', url: 'https://site.example/watch', top: true, hints: {}, videos, ...extra });
const scripting = (videos, extra) => ({ async executeScript(options) { return options.files ? [] : [{ frameId: 0, documentId: 'DOC', result: snapshot(videos, extra) }]; } });
const blobVideo = { id: 'v1', epoch: 1, currentSrc: 'blob:https://site.example/1', rect: { x: 0, y: 0, width: 640, height: 360 }, visible: true };

test('resolving a tab checks content with small ranged reads and never pulls a whole media file', async () => {
  const chrome = { ...fakeChrome(), scripting: scripting([blobVideo, { id: 'v2', epoch: 1, currentSrc: 'https://cdn.example/big.mp4', rect: { x: 0, y: 0, width: 10, height: 10 }, visible: true }]) };
  const long = '#EXTM3U\n' + '#EXTINF:4,\nsegment-with-a-long-name.ts\n'.repeat(4000) + '#EXT-X-ENDLIST\n';
  chrome.data['observed:5'] = [{ url: 'https://cdn.example/long', documentId: 'DOC', frameId: 0, time: 1, hint: 'possible' }, { url: 'https://cdn.example/api', documentId: 'DOC', frameId: 0, time: 2, hint: 'possible' },
    { url: 'https://cdn.example/gone.m3u8', documentId: 'DOC', frameId: 0, time: 3, hint: 'manifest' }, { url: 'https://cdn.example/down.m3u8', documentId: 'DOC', frameId: 0, time: 4, hint: 'manifest' }];
  const { fetch, calls } = fakeFetch({ 'https://cdn.example/long': long, 'https://cdn.example/api': 'plain words', 'https://cdn.example/big.mp4': new Uint8Array(5000000).fill(7), 'https://cdn.example/down.m3u8': new Error('network') });
  const result = await resolveTab({ chrome, fetch }, 5);
  assert.equal(result.ok, true);
  const [player, file] = result.videos;
  assert.deepEqual([player.state, player.options.map((item) => [item.url, item.kind, item.duration])], ['ready', [['https://cdn.example/long', 'hls', 16000]]]);
  assert.deepEqual([file.state, file.options.map((item) => item.kind)], ['ready', ['file']], 'the playlist belongs to the player beside it');
  const media = calls.filter((call) => call.url.endsWith('big.mp4'));
  assert.deepEqual(media, [], 'a file on another origin that the browser was not seen loading is not requested to find out');
  assert.deepEqual(calls.filter((call) => call.url.endsWith('/long')).map((call) => call.range), ['bytes=0-65535', null], 'a long playlist is read in full only after its head says it is one');
  assert.equal(calls.filter((call) => call.url.endsWith('/api')).length, 1);  // Once the element has loaded that file, the browser has fetched it: one small look, without the session.
  const loaded = { ...fakeChrome(), scripting: scripting([{ id: 'v2', epoch: 1, currentSrc: 'https://cdn.example/big.mp4', readyState: 4, rect: { x: 0, y: 0, width: 10, height: 10 }, visible: true }]) };
  const again = fakeFetch({ 'https://cdn.example/big.mp4': new Uint8Array(5000000).fill(7) });
  const seen = await resolveTab({ chrome: loaded, fetch: again.fetch }, 5);
  assert.deepEqual(again.calls.map((call) => [call.url, call.range, call.credentials]), [['https://cdn.example/big.mp4', 'bytes=0-65535', 'omit']]);
  assert.deepEqual(seen.videos.map((video) => [video.state, video.options.map((item) => [item.kind, item.loaded])]), [['ready', [['file', true]]]]);
});

test('a server that ignores Range is cut off instead of drained, and an oversized playlist is not trusted', async () => {
  const chrome = { ...fakeChrome(), scripting: scripting([{ ...blobVideo, currentSrc: 'https://site.example/big.mp4' }, { ...blobVideo, id: 'v2' }]) };
  const endless = '#EXTM3U\n' + '#EXTINF:4,\nsegment-with-a-long-name.ts\n'.repeat(400000);
  chrome.data['observed:5'] = [{ url: 'https://cdn.example/endless', documentId: 'DOC', frameId: 0, time: 1, hint: 'manifest' }];
  const { fetch, calls } = fakeFetch({ noRange: ['https://site.example/big.mp4'], 'https://site.example/big.mp4': new Uint8Array(5000000).fill(7), 'https://cdn.example/endless': endless });
  const result = await resolveTab({ chrome, fetch }, 5);
  assert.ok(calls.find((call) => call.url.endsWith('big.mp4')).canceledAt <= 65536 + 16384, 'reading stops near the limit');
  assert.deepEqual(result.videos.map((video) => [video.state, video.options.length]), [['ready', 1], ['needs-playback', 0]], 'a playlist too large to read whole is not offered');
});

test('a tab without access resolves to that fact', async () => {
  const chrome = { ...fakeChrome(), scripting: { async executeScript() { throw new Error('Cannot access'); } } };
  assert.deepEqual(await resolveTab({ chrome, fetch: async () => { throw new Error('must not fetch'); } }, 5), { ok: false, reason: 'no-access', candidates: [], resources: [], videos: [] });
});

test('content checks follow the request policy: the session stays on the page\'s origin and unseen addresses elsewhere are left alone', async () => {
  const sources = [{ src: 'https://bank.example/transfer?to=x' }, { src: 'http://192.168.0.1/admin' }, { src: 'https://site.example/own.m3u8' }];
  const chrome = { ...fakeChrome(), scripting: scripting([{ ...blobVideo, sources }, { ...blobVideo, id: 'v2', currentSrc: 'http://10.0.0.8/cam.mp4' }]) };
  chrome.data['observed:5'] = [{ url: 'https://cdn.example/seen.m3u8', documentId: 'DOC', frameId: 0, time: 1, hint: 'manifest' }];
  const { fetch, calls } = fakeFetch({ 'https://cdn.example/seen.m3u8': MEDIA });
  const result = await resolveTab({ chrome, fetch }, 5);
  const by = Object.fromEntries(calls.map((call) => [call.url, [call.credentials, call.redirect]]));
  assert.deepEqual(by, { 'https://site.example/own.m3u8': ['include', 'error'], 'https://cdn.example/seen.m3u8': ['omit', 'error'] });
  const local = result.videos.find((video) => video.id === 'v2');
  assert.deepEqual([local.state, local.options.map((item) => [item.url, item.kind])], ['ready', [['http://10.0.0.8/cam.mp4', 'file']]], 'still listed; it was just not probed');
});

test('a playlist the page loaded from another origin is found through the page\'s own list of loads, and read without the session', async () => {
  // Access to the page's site only: the browser reported nothing for the other origin.
  const chrome = { ...fakeChrome(), scripting: scripting([blobVideo], { resources: [{ url: 'https://cdn.example/far.m3u8', type: 'fetch', time: 5, status: 200 }, { url: 'https://cdn.example/seg-1.ts', type: 'fetch', time: 6, status: 200 },
    { url: 'http://192.168.0.1/cam.m3u8', type: 'fetch', time: 7, status: 200 }, { url: 'https://cdn.example/tried.m3u8', type: 'fetch', time: 8, status: 0 }] }) };
  const { fetch, calls } = fakeFetch({ 'https://cdn.example/far.m3u8': MEDIA, 'http://192.168.0.1/cam.m3u8': MEDIA, 'https://cdn.example/tried.m3u8': MEDIA });
  // What only the page vouches for is asked through that page, so the browser applies the page's own limits to it.
  const own = fakeFetch({});
  const asked = [];
  const result = await resolveTab({ chrome, fetch: own.fetch, viaPage: (documentId) => { asked.push(documentId); return fetch; } }, 5);
  assert.deepEqual(own.calls, [], 'the extension itself requested nothing');
  assert.equal(new Set(asked).size, 1);
  assert.equal(typeof asked[0], 'string');
  assert.deepEqual(result.videos.map((video) => [video.state, video.options.map((item) => [item.url, item.kind, item.evidence])]), [['ready', [['https://cdn.example/far.m3u8', 'hls', 'observed']]]],
    'an address on the local network and a load that was only attempted are not looked at');
  assert.deepEqual(calls.map((call) => [call.url, call.credentials, call.redirect]), [['https://cdn.example/far.m3u8', 'omit', 'error']]);
});
