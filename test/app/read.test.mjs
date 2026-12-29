import { test } from 'node:test';
import assert from 'node:assert/strict';
import { playlistText, sizeOf } from '../../extension/src/app/read.mjs';

const POLICY = { allowed: true, credentials: 'omit', redirect: 'error' };
// A server as a page sees another origin: ranges work, but Content-Range is withheld.
function hidden(body) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const range = /^bytes=(\d+)-(\d+)$/.exec(init.headers?.Range ?? '');
    const call = { range: init.headers?.Range ?? null, aborted: false };
    calls.push(call);
    init.signal?.addEventListener('abort', () => { call.aborted = true; });
    const slice = range ? body.subarray(Number(range[1]), Number(range[2]) + 1) : body;
    let sent = false;
    return { ok: true, status: range ? 206 : 200, limitedHeaders: true, headers: new Headers({ 'content-length': String(slice.length), 'content-type': 'video/mp2t' }),
      body: new ReadableStream({ pull(controller) { if (sent) return controller.close(); sent = true; controller.enqueue(slice); return undefined; }, cancel() { call.aborted = true; } }) };
  };
  return { fetch, calls };
}
const playlist = (bytes) => { const head = '#EXTM3U\n#EXT-X-TARGETDURATION:4\n'; const line = '#EXTINF:4,\nseg.ts\n'; return new TextEncoder().encode(head + line.repeat(Math.ceil((bytes - head.length) / line.length)) + '#EXT-X-ENDLIST\n'); };

test('a playlist longer than the first look is read whole even when the server\'s range header is hidden', async () => {
  const long = playlist(200000);
  const site = hidden(long);
  const text = await playlistText(site.fetch, 'https://cdn.example/long.m3u8', POLICY);
  assert.equal(text?.length, long.length, 'not cut at the first 64 KiB');
  assert.ok(text.endsWith('#EXT-X-ENDLIST\n'));
  assert.deepEqual(site.calls.map((call) => call.range), ['bytes=0-65535', null]);
  const short = hidden(playlist(3000));
  assert.ok((await playlistText(short.fetch, 'https://cdn.example/short.m3u8', POLICY)).endsWith('#EXT-X-ENDLIST\n'));
  assert.equal(short.calls.length, 1, 'a short one needs no second request');
});

test('the size of a file whose range header is hidden comes from a second look that downloads nothing', async () => {
  const site = hidden(new Uint8Array(750000));
  assert.deepEqual(await sizeOf(site.fetch, 'https://cdn.example/seg-1.ts', POLICY), { bytes: 750000, type: 'video/mp2t' });
  assert.deepEqual(site.calls.map((call) => [call.range, call.aborted]), [['bytes=0-0', true], [null, true]]);
});

test('a playlist that arrived from another origin than the one asked is not read: its addresses would be judged by the wrong origin', async () => {
  const text = new TextEncoder().encode('#EXTM3U\n#EXTINF:4,\n/account/export.ts\n#EXT-X-ENDLIST\n');
  const answer = (crossedOrigin) => async () => Object.assign({ ok: true, status: 200, headers: new Headers({ 'content-length': String(text.length) }),
    body: new ReadableStream({ start(controller) { controller.enqueue(text); controller.close(); } }) }, crossedOrigin ? { crossedOrigin: true } : {});
  assert.match(await playlistText(answer(false), 'https://a.example/v.m3u8', POLICY), /^#EXTM3U/);
  assert.equal(await playlistText(answer(true), 'https://a.example/v.m3u8', POLICY), null);
});
