import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createTransport, openUnit, probeFile } from '../../extension/src/app/transport.mjs';

const ALLOW = { allowed: true, credentials: 'include', redirect: 'error' };
const bytes = (n, fill = 7) => new Uint8Array(n).fill(fill);

// A server over one file. `behave(request)` may return an override for the response.
function server(size, { etag = '"v1"', behave = () => null, chunk = 1000 } = {}) {
  const calls = [];
  const fetch = async (url, init = {}) => {
    const range = /^bytes=(\d+)-(\d*)$/.exec(init.headers?.Range ?? '');
    const call = { url, range: init.headers?.Range ?? null, ifRange: init.headers?.['If-Range'] ?? null, credentials: init.credentials, redirect: init.redirect, aborted: false };
    calls.push(call);
    init.signal?.addEventListener('abort', () => { call.aborted = true; });
    const over = behave(call, calls.length) ?? {};
    if (over.throw) throw over.throw;
    const headers = new Headers(over.headers ?? {});
    let status = over.status ?? 200;
    let start = 0;
    let end = size - 1;
    if (!over.status && range && !over.ignoreRange) {
      status = 206; start = Number(range[1]); end = range[2] === '' ? size - 1 : Math.min(size - 1, Number(range[2]));
      headers.set('Content-Range', over.contentRange ?? `bytes ${start}-${end}/${size}`);
    }
    if (etag && !headers.has('ETag')) headers.set('ETag', over.etag ?? etag);
    const length = end - start + 1;
    if (over.contentLength !== false && !headers.has('Content-Length')) headers.set('Content-Length', String(over.contentLength ?? length));
    const send = over.send ?? length;
    let sent = 0;
    const body = new ReadableStream({
      async pull(controller) {
        if (over.stallAfter !== undefined && sent >= over.stallAfter) return new Promise((_, reject) => { init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))); });
        if (over.breakAfter !== undefined && sent >= over.breakAfter) throw new TypeError('network error');
        if (sent >= send) return controller.close();
        const part = Math.min(chunk, send - sent);
        controller.enqueue(bytes(part, (start + sent) & 255));
        sent += part;
        return undefined;
      },
    });
    return { ok: status >= 200 && status < 300, status, headers, body };
  };
  return { fetch, calls };
}
const drain = async (opened) => { let total = 0; for await (const chunk of opened.chunks) total += chunk.byteLength; return total; };
const failure = async (promise) => promise.then(() => assert.fail('expected a failure'), (error) => ({ kind: error.kind, status: error.status ?? null }));

test('the first request learns the size, the validator and whether ranges work, and reads no more than a byte', async () => {
  const site = server(5000);
  assert.deepEqual(await probeFile({ fetch: site.fetch, url: 'https://a.example/v.mp4', policy: ALLOW }), { total: 5000, ranged: true, validator: '"v1"', type: null });
  assert.deepEqual(site.calls.map((call) => [call.range, call.credentials, call.redirect]), [['bytes=0-0', 'include', 'error']]);
  const plain = server(5000, { behave: () => ({ ignoreRange: true }) });
  const result = await probeFile({ fetch: plain.fetch, url: 'https://a.example/v.mp4', policy: ALLOW });
  assert.deepEqual([result.total, result.ranged], [5000, false]);
  assert.equal(plain.calls[0].aborted, true, 'the unwanted body is abandoned, not downloaded');
  assert.deepEqual(await failure(probeFile({ fetch: server(1, { behave: () => ({ status: 403 }) }).fetch, url: 'https://a.example/v.mp4', policy: ALLOW })), { kind: 'http', status: 403 });
});

test('a whole part is streamed and its length checked against what the server announced', async () => {
  const site = server(2500);
  const opened = await openUnit({ fetch: site.fetch, unit: 'https://a.example/seg-1.ts', policy: { ...ALLOW, credentials: 'omit' } });
  assert.equal(opened.expectedBytes, 2500);
  assert.equal(await drain(opened), 2500);
  assert.deepEqual([site.calls[0].range, site.calls[0].credentials], [null, 'omit']);
  const short = await openUnit({ fetch: server(2500, { behave: () => ({ send: 1200 }) }).fetch, unit: 'https://a.example/seg-1.ts', policy: ALLOW });
  assert.deepEqual(await failure(drain(short)), { kind: 'truncated', status: null });
  const unknown = await openUnit({ fetch: server(2500, { behave: () => ({ contentLength: false }) }).fetch, unit: 'https://a.example/seg-1.ts', policy: ALLOW });
  assert.equal(unknown.expectedBytes, null);
  assert.equal(await drain(unknown), 2500);
});

test('a byte range is stored only when the answer is exactly that range', async () => {
  const unit = { url: 'https://a.example/v.mp4', offset: 1000, length: 2000 };
  const site = server(9000);
  const opened = await openUnit({ fetch: site.fetch, unit, policy: ALLOW, ifRange: '"v1"', total: 9000 });
  assert.equal(opened.expectedBytes, 2000);
  assert.equal(await drain(opened), 2000);
  assert.deepEqual([site.calls[0].range, site.calls[0].ifRange], ['bytes=1000-2999', '"v1"']);
  const cases = [
    [{ ignoreRange: true }, 'range-ignored'],
    [{ ignoreRange: true, etag: '"v2"' }, 'changed'],
    [{ contentRange: 'bytes 0-1999/9000' }, 'range-mismatch'],
    [{ contentRange: 'bytes 1000-2999/9500' }, 'changed'],
    [{ etag: '"v2"' }, 'changed'],
    [{ status: 416 }, 'range-unsatisfiable'],
    [{ status: 404 }, 'http'],
  ];
  for (const [over, kind] of cases) {
    const bad = server(9000, { behave: () => over });
    assert.equal((await failure(openUnit({ fetch: bad.fetch, unit, policy: ALLOW, ifRange: '"v1"', total: 9000 }))).kind, kind, JSON.stringify(over));
    assert.equal(bad.calls[0].aborted, true, `the refused body is abandoned: ${JSON.stringify(over)}`);
  }
  const more = await openUnit({ fetch: server(9000, { behave: () => ({ send: 2600, contentLength: false }) }).fetch, unit, policy: ALLOW });
  assert.equal((await failure(drain(more))).kind, 'too-large', 'never more than the range, whatever arrives');
});

test('failures are typed: refused by policy, network, stalled, oversized, and a server asking to wait', async () => {
  const unit = 'https://a.example/seg-1.ts';
  const none = server(10);
  assert.equal((await failure(openUnit({ fetch: none.fetch, unit, policy: { allowed: false, reason: 'unobserved' } }))).kind, 'refused');
  assert.equal(none.calls.length, 0);
  assert.equal((await failure(openUnit({ fetch: server(10, { behave: () => ({ throw: new TypeError('Failed to fetch') }) }).fetch, unit, policy: ALLOW }))).kind, 'network');
  const broken = await openUnit({ fetch: server(5000, { behave: () => ({ breakAfter: 2000 }) }).fetch, unit, policy: ALLOW });
  assert.equal((await failure(drain(broken))).kind, 'network');
  const stalling = server(5000, { behave: () => ({ stallAfter: 1000 }) });
  const stalled = await openUnit({ fetch: stalling.fetch, unit, policy: ALLOW, idleMs: 40 });
  assert.equal((await failure(drain(stalled))).kind, 'stalled');
  assert.equal(stalling.calls[0].aborted, true);
  assert.equal((await failure(openUnit({ fetch: server(10, { behave: () => ({ contentLength: String(65 * 1024 * 1024) }) }).fetch, unit, policy: ALLOW }))).kind, 'too-large');
  const busy = await openUnit({ fetch: server(10, { behave: () => ({ status: 429, headers: { 'Retry-After': '7' } }) }).fetch, unit, policy: ALLOW }).catch((error) => error);
  assert.deepEqual([busy.kind, busy.status, busy.retryAfter], ['http', 429, 7]);
  const outer = new AbortController();
  const cancelled = await openUnit({ fetch: server(5000, { behave: () => ({ stallAfter: 1000 }) }).fetch, unit, policy: ALLOW, signal: outer.signal });
  const reading = failure(drain(cancelled));
  outer.abort();
  assert.equal((await reading).kind, 'aborted');
});

test('when the extension\'s own request is turned away, the page\'s context is tried, and what worked is remembered per origin', async () => {
  const direct = server(3000, { behave: () => ({ status: 403 }) });
  const page = server(3000);
  const transport = createTransport([{ name: 'extension', fetch: direct.fetch }, { name: 'page', fetch: page.fetch }]);
  const first = await transport.openUnit({ unit: 'https://cdn.example/seg-1.ts', policy: ALLOW });
  assert.equal(first.context, 'page');
  assert.equal(await drain(first), 3000);
  await drain(await transport.openUnit({ unit: 'https://cdn.example/seg-2.ts', policy: ALLOW }));
  assert.deepEqual([direct.calls.length, page.calls.length], [1, 2], 'the second part goes straight to what worked');
  await transport.openUnit({ unit: 'https://other.example/seg-1.ts', policy: ALLOW }).then(drain);
  assert.equal(direct.calls.length, 2, 'another origin starts with the extension again');
  assert.equal(transport.contextFor('https://cdn.example/x'), 'page');
});

test('when neither context is let in, that is said once and not hammered; other failures do not switch context', async () => {
  const direct = server(3000, { behave: () => ({ status: 403 }) });
  const page = server(3000, { behave: () => ({ status: 401 }) });
  const transport = createTransport([{ name: 'extension', fetch: direct.fetch }, { name: 'page', fetch: page.fetch }]);
  const error = await transport.openUnit({ unit: 'https://cdn.example/seg-1.ts', policy: ALLOW }).catch((caught) => caught);
  assert.deepEqual([error.kind, error.status, error.blocked], ['http', 401, true]);
  assert.deepEqual([direct.calls.length, page.calls.length], [1, 1]);
  const missing = server(3000, { behave: () => ({ status: 404 }) });
  const untouched = server(3000);
  const other = createTransport([{ name: 'extension', fetch: missing.fetch }, { name: 'page', fetch: untouched.fetch }]);
  assert.equal((await failure(other.openUnit({ unit: 'https://cdn.example/gone.ts', policy: ALLOW }))).kind, 'http');
  assert.equal(untouched.calls.length, 0, 'a missing file is missing for the page too');
  const cors = createTransport([{ name: 'extension', fetch: server(10, { behave: () => ({ throw: new TypeError('Failed to fetch') }) }).fetch }, { name: 'page', fetch: untouched.fetch }]);
  assert.equal((await cors.openUnit({ unit: 'https://cdn.example/seg-1.ts', policy: ALLOW })).context, 'page', 'a request the browser would not let the extension read is tried from the page');
  const alone = createTransport([{ name: 'extension', fetch: direct.fetch }]);
  const only = await alone.openUnit({ unit: 'https://cdn.example/seg-9.ts', policy: ALLOW }).catch((caught) => caught);
  assert.deepEqual([only.kind, only.status, only.blocked], ['http', 403, true]);
});

test('through a page on another origin the range header is hidden: the length stands in for it, and the size comes from a second look', async () => {
  // What a script sees of a cross-origin answer: status and length, not Content-Range or ETag.
  const hiding = (site) => async (url, init) => {
    const response = await site.fetch(url, init);
    const headers = new Headers();
    if (response.headers.has('content-length')) headers.set('content-length', response.headers.get('content-length'));
    return { ...response, headers, limitedHeaders: true };
  };
  const site = server(9000);
  const unit = { url: 'https://cdn.example/v.mp4', offset: 1000, length: 2000 };
  const opened = await openUnit({ fetch: hiding(site), unit, policy: ALLOW, total: 9000 });
  assert.equal(await drain(opened), 2000);
  const wrong = server(9000, { behave: () => ({ contentLength: '1500', send: 1500 }) });
  assert.equal((await failure(openUnit({ fetch: hiding(wrong), unit, policy: ALLOW }))).kind, 'range-mismatch');
  assert.equal((await failure(openUnit({ fetch: hiding(server(9000, { behave: () => ({ ignoreRange: true }) })), unit, policy: ALLOW }))).kind, 'range-ignored');

  const probed = server(9000);
  assert.deepEqual(await probeFile({ fetch: hiding(probed), url: 'https://cdn.example/v.mp4', policy: ALLOW }), { total: 9000, ranged: true, validator: null, type: null });
  assert.deepEqual(probed.calls.map((call) => [call.range, call.aborted]), [['bytes=0-0', true], [null, true]], 'one look for ranges, one for the size, neither downloads the file');
  const noRanges = server(9000, { behave: () => ({ ignoreRange: true }) });
  assert.deepEqual(await probeFile({ fetch: hiding(noRanges), url: 'https://cdn.example/v.mp4', policy: ALLOW }), { total: 9000, ranged: false, validator: null, type: null });
  assert.equal(noRanges.calls.length, 1);
});

test('a whole file from a server without ranges may be as large as the caller allows', async () => {
  const announce = String(80 * 1024 * 1024);
  const big = () => server(10, { behave: () => ({ contentLength: announce }) });
  assert.equal((await failure(openUnit({ fetch: big().fetch, unit: 'https://a.example/v.mp4', policy: ALLOW }))).kind, 'too-large', 'a part of a stream is capped');
  const opened = await openUnit({ fetch: big().fetch, unit: 'https://a.example/v.mp4', policy: ALLOW, maxBytes: 4 * 2 ** 30 });
  assert.equal(opened.expectedBytes, 80 * 1024 * 1024);
  const unknown = await openUnit({ fetch: server(5000, { behave: () => ({ contentLength: false }) }).fetch, unit: 'https://a.example/v.mp4', policy: ALLOW, maxBytes: 3000 });
  assert.equal((await failure(drain(unknown))).kind, 'too-large');
});

test('a playlist\'s text is read through the same ladder, whole, and bounded', async () => {
  const text = '#EXTM3U\n#EXTINF:4,\nseg-1.ts\n#EXT-X-ENDLIST\n';
  const serve = (body, extra = {}) => { const data = new TextEncoder().encode(body); return async (url, init) => ({ ok: true, status: 200, headers: new Headers({ 'content-length': String(data.length) }), body: new ReadableStream({ start(c) { c.enqueue(data); c.close(); } }), ...extra }); };
  const refusedDirect = server(10, { behave: () => ({ status: 403 }) });
  const transport = createTransport([{ name: 'extension', fetch: refusedDirect.fetch }, { name: 'page', fetch: serve(text) }]);
  assert.deepEqual(await transport.readText({ url: 'https://cdn.example/v.m3u8', policy: ALLOW }), { text, context: 'page' });
  const huge = createTransport([{ name: 'extension', fetch: serve('#EXTM3U\n' + 'x'.repeat(5000)) }]);
  assert.equal((await failure(huge.readText({ url: 'https://cdn.example/v.m3u8', policy: ALLOW, maxBytes: 1000 }))).kind, 'too-large');
  assert.equal((await failure(transport.readText({ url: 'https://cdn.example/v.m3u8', policy: { allowed: false, reason: 'scheme' } }))).kind, 'refused');
});

test('a pinned request carries the pin in the extension\'s context; a context that cannot pin is passed over, and the page\'s own context needs none', async () => {
  const PINNED = { ...ALLOW, addressSpace: 'public' };
  const seen = [];
  const answering = (name) => async (url, init) => { seen.push([name, init.targetAddressSpace ?? null]); return new Response('#EXTM3U', { status: 200 }); };
  await createTransport([{ name: 'extension', fetch: answering('extension'), pin: 'option' }]).readText({ url: 'https://site.example/a.m3u8', policy: PINNED });
  await createTransport([{ name: 'extension', fetch: answering('old'), pin: 'none' }, { name: 'page', fetch: answering('page'), pin: 'browser' }]).readText({ url: 'https://site.example/a.m3u8', policy: PINNED });
  await createTransport([{ name: 'extension', fetch: answering('old-unpinned'), pin: 'none' }]).readText({ url: 'http://nas.local/a.m3u8', policy: ALLOW });
  assert.deepEqual(seen, [['extension', 'public'], ['page', null], ['old-unpinned', null]]);
  const error = await createTransport([{ name: 'extension', fetch: answering('never'), pin: 'none' }]).readText({ url: 'https://site.example/a.m3u8', policy: PINNED }).catch((caught) => caught);
  assert.deepEqual([error.kind, error.reason], ['refused', 'unpinnable']);
  assert.equal(seen.length, 3, 'no request was made without the pin');
});

// Found on two public pages (site survey, 2026-12-29): manifests are sent compressed, and the announced length is the
// compressed one, while the bytes that arrive are already unpacked. Both downloads stopped at once as "too large".
test('an answer sent compressed is not measured against its announced length', async () => {
  const packed = server(2500, { behave: () => ({ headers: { 'Content-Encoding': 'gzip', 'Content-Length': '900' } }) });
  const opened = await openUnit({ fetch: packed.fetch, unit: 'https://a.example/seg-1.m4s', policy: ALLOW });
  assert.equal(opened.expectedBytes, null, 'the length of the packed form says nothing about what arrives');
  assert.equal(await drain(opened), 2500);
  // Still bounded.
  const endless = await openUnit({ fetch: packed.fetch, unit: 'https://a.example/seg-1.m4s', policy: ALLOW, maxBytes: 2000 });
  assert.deepEqual(await failure(drain(endless)), { kind: 'too-large', status: null });

  // A playlist read where the headers cannot all be seen (another origin, through the page): its text is whatever
  // arrives, up to the limit, whatever length was announced.
  const text = '#EXTM3U\n' + '#EXTINF:4,\nseg.ts\n'.repeat(200) + '#EXT-X-ENDLIST\n';
  const data = new TextEncoder().encode(text);
  const fetch = async () => ({ ok: true, status: 200, headers: new Headers({ 'content-length': '300' }), body: new ReadableStream({ start(controller) { controller.enqueue(data); controller.close(); } }) });
  const transport = createTransport([{ name: 'extension', fetch }]);
  assert.equal((await transport.readText({ url: 'https://cdn.example/v.m3u8', policy: ALLOW })).text, text);
  assert.equal((await failure(transport.readText({ url: 'https://cdn.example/v.m3u8', policy: ALLOW, maxBytes: 1000 }))).kind, 'too-large');
});

test('a playlist reached through another origin is refused as a redirect; media bytes reached that way are taken', async () => {
  const text = new TextEncoder().encode('#EXTM3U\n#EXTINF:4,\nseg-1.ts\n#EXT-X-ENDLIST\n');
  const fetch = async () => Object.assign({ ok: true, status: 200, crossedOrigin: true, headers: new Headers({ 'content-length': String(text.length) }),
    body: new ReadableStream({ start(controller) { controller.enqueue(text); controller.close(); } }) });
  const transport = createTransport([{ name: 'extension', fetch }]);
  const refused = await transport.readText({ url: 'https://a.example/v.m3u8', policy: ALLOW }).then(() => null, (error) => [error.kind, error.reason]);
  assert.deepEqual(refused, ['refused', 'redirect']);
  assert.equal(await drain(await openUnit({ fetch, unit: 'https://a.example/seg-1.ts', policy: ALLOW })), text.length);
});
