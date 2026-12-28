// G-transport: the two ways of requesting a download's bytes, measured in Chromium
// against a mock site whose servers check the session, the referrer or the origin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startSite } from '../helpers/mock-site.mjs';
import { MOCK_HOSTS, launchExtension } from './helpers/extension.mjs';

const MIB = 1024 * 1024;
const pattern = (size, seed) => { const bytes = Buffer.alloc(size); for (let i = 0; i < size; i += 1) bytes[i] = (i * 31 + seed) & 255; return bytes; };
const sha = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

async function world({ hosts }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdl-transport-'));
  const small = pattern(3 * MIB + 4321, 7);
  fs.writeFileSync(path.join(dir, 'clip.bin'), small);
  const site = await startSite();
  const cdn = { host: site.otherOrigin };
  const mounts = {
    session: site.mount('session', dir, { requireCookie: true }),
    referer: site.mount('referer', dir, { requireReferer: site.origin }),
    strict: site.mount('strict', dir, { allowOrigin: site.origin, requireOrigin: site.origin }),
    open: site.mount('open', dir),
    plain: site.mount('plain', dir, { requireReferer: site.origin, expose: false }),
  };
  const urls = { session: mounts.session.url('clip.bin'), referer: mounts.referer.url('clip.bin', cdn), strict: mounts.strict.url('clip.bin', cdn), open: mounts.open.url('clip.bin', cdn), plain: mounts.plain.url('clip.bin', cdn) };
  site.page('watch', '<h1>Watch</h1>');
  const ext = await launchExtension({ hosts });
  const login = await ext.context.newPage();
  await login.goto(site.url('/login'));
  await login.close();
  const source = await ext.context.newPage();
  await source.goto(site.url('/p/watch'));
  const app = await ext.open('app.html');
  const tabId = await ext.tabId(app, source);
  await app.bringToFront();
  // Everything a test needs inside the extension page.
  await app.evaluate(async ({ tab }) => {
    const { openUnit, createTransport } = await import('/src/app/transport.mjs');
    const { pageFetch } = await import('/src/app/page-fetch.mjs');
    const { openStage } = await import('/src/app/stage-store.mjs');
    // The id of the document now in the tab's main frame, as the extension is told it.
    const documentOf = async () => (await chrome.scripting.executeScript({ target: { tabId: tab }, func: () => 1 }))[0].documentId;
    const hex = async (buffer) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', buffer))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    window.gd = {
      openUnit, createTransport, pageFetch, openStage, hex, documentOf,
      contexts: async () => ({ extension: (url, init) => fetch(url, init), page: pageFetch(chrome, { tabId: tab, documentId: await documentOf() }) }),
      // Fetch one range through one context: the digest of what arrived, or how it failed.
      async attempt(context, url, credentials, unit = { offset: 1000, length: 70000 }) {
        const fetchers = await window.gd.contexts();
        try {
          const opened = await openUnit({ fetch: fetchers[context], unit: { url, ...unit }, policy: { allowed: true, credentials, redirect: 'error' } });
          const parts = [];
          for await (const chunk of opened.chunks) parts.push(chunk);
          return { ok: true, sha: await hex(await new Blob(parts).arrayBuffer()) };
        } catch (error) {
          return { ok: false, kind: error.kind ?? error.message, status: error.status ?? null };
        }
      },
    };
  }, { tab: tabId });
  return { dir, small, site, mounts, urls, ext, source, app, tabId,
    async close() { await ext.close(); await site.close(); fs.rmSync(dir, { recursive: true, force: true }); } };
}
const seen = (site, name) => site.requestsFor(new RegExp(`^/m/${name}/`)).filter((entry) => entry.method === 'GET').map((entry) => ({ status: entry.status, cookie: Boolean(entry.cookie), referer: entry.referer, origin: entry.origin }));

for (const [label, hosts] of [['access to the site and its content network', MOCK_HOSTS], ['access to the site only', ['http://127.0.0.1/*']]]) {
  test(`G-transport, ${label}: what each request context is let in to`, async (t) => {
    const w = await world({ hosts });
    try {
      const expected = sha(w.small.subarray(1000, 71000));
      const both = hosts.length === 2;
      const table = {};
      for (const name of ['session', 'referer', 'strict', 'open']) {
        for (const context of ['extension', 'page']) {
          w.site.clearRequests();
          const credentials = name === 'session' ? 'include' : 'omit';
          const result = await w.app.evaluate(([c, url, cred]) => window.gd.attempt(c, url, cred), [context, w.urls[name], credentials]);
          const request = seen(w.site, name).at(-1) ?? null;
          if (context === 'extension') assert.equal(request.referer, null, 'the extension\'s own request never carries a referrer');
          if (context === 'extension') assert.equal(request.origin, both || name === 'session' ? null : `chrome-extension://${w.ext.id}`, 'and names its own origin only where it has no access to the host');
          if (context === 'page') assert.ok(request.referer.startsWith(w.site.origin), 'the page\'s request carries the page\'s referrer');
          table[`${name}/${context}`] = result.ok ? (result.sha === expected ? 'bytes match' : 'WRONG BYTES') : `${result.kind}${result.status ? ` ${result.status}` : ''}`;
          t.diagnostic(`${name} via ${context}: ${table[`${name}/${context}`]}; server saw ${request ? `cookie=${request.cookie} referer=${request.referer} origin=${request.origin}` : 'no request'}`);
        }
      }
      assert.deepEqual(table, {
        // The session cookie (SameSite=Lax) travels with either context once the site is allowed.
        'session/extension': 'bytes match', 'session/page': 'bytes match',
        // The extension's own request has no referrer, so a server that checks it says no; the page's has one.
        'referer/extension': 'http 403', 'referer/page': 'bytes match',
        // A server that answers the site's origin only: refused outright, or unreadable when the extension has no access to that host.
        'strict/extension': both ? 'http 403' : 'network', 'strict/page': 'bytes match',
        'open/extension': 'bytes match', 'open/page': 'bytes match',
      });
      assert.deepEqual(w.ext.problems.filter((line) => !/Failed to load resource|net::ERR|CORS/.test(line)), []);
    } finally { await w.close(); }
  });
}

test('G-transport: a file the extension is refused is fetched in ranges through the page into the stage, byte for byte, from a server that exposes no headers', async (t) => {
  const w = await world({ hosts: MOCK_HOSTS });
  try {
    w.site.clearRequests();
    const result = await w.app.evaluate(async (url) => {
      const { fileUnits } = await import('/src/core/transfer.mjs');
      const transport = window.gd.createTransport(Object.entries(await window.gd.contexts()).map(([name, fetch]) => ({ name, fetch })));
      const policy = { allowed: true, credentials: 'omit', redirect: 'error' };
      const probe = await transport.probeFile({ url, policy });
      const stage = await window.gd.openStage(await navigator.storage.getDirectory(), 'ladder');
      await stage.begin({ epoch: 1, planKey: 'file' });
      const units = fileUnits(probe.total, 512 * 1024);
      const used = new Set([probe.context]);
      for (const [index, unit] of units.entries()) {
        const opened = await transport.openUnit({ unit: { url, ...unit }, policy, ifRange: probe.validator, total: probe.total });
        used.add(opened.context);
        await stage.write({ track: 0, unit: index, epoch: 1 }, opened.chunks, { expectedBytes: opened.expectedBytes });
      }
      await stage.checkpoint();
      const parts = [];
      for (let index = 0; index < units.length; index += 1) parts.push(await stage.read(0, index));
      return { probe, units: units.length, used: [...used], sha: await window.gd.hex(await new Blob(parts).arrayBuffer()), bytes: stage.bytes() };
    }, w.urls.plain);
    assert.deepEqual(result.probe, { total: w.small.length, ranged: true, validator: null, type: 'application/octet-stream', context: 'page' });
    assert.deepEqual([result.units, result.used, result.bytes], [7, ['page'], w.small.length]);
    assert.equal(result.sha, sha(w.small), 'the staged file is the served file');
    const log = w.site.requests.filter((entry) => entry.path.startsWith('/m/plain/'));
    assert.equal(log.filter((entry) => entry.method === 'OPTIONS').length, 0, 'no request needed the server\'s leave first');
    assert.deepEqual(log.filter((entry) => !entry.referer).map((entry) => entry.status), [403], 'the extension asked once, was refused, and did not ask again');
    const ranges = log.filter((entry) => entry.status === 206 && entry.range !== 'bytes=0-0').map((entry) => entry.range);
    assert.equal(new Set(ranges).size, 7);
    assert.equal(ranges.length, 7, 'each range was fetched once');
    t.diagnostic(`requests: ${log.length} (1 refused, 1 probe, 1 size, 7 ranges)`);
    assert.deepEqual(w.ext.problems.filter((line) => !/Failed to load resource/.test(line)), []);
  } finally { await w.close(); }
});

test('G-transport: speed of each context, and what happens when the source page goes away', async (t) => {
  const w = await world({ hosts: MOCK_HOSTS });
  try {
    const big = pattern(24 * MIB, 99);
    fs.writeFileSync(path.join(w.dir, 'big.bin'), big);
    const url = w.mounts.open.url('big.bin', { host: w.site.otherOrigin });
    const timed = await w.app.evaluate(async (address) => {
      const fetchers = await window.gd.contexts();
      const out = {};
      for (const context of ['extension', 'page']) {
        const stage = await window.gd.openStage(await navigator.storage.getDirectory(), `speed-${context}`);
        await stage.begin({ epoch: 1, planKey: 'file' });
        const started = performance.now();
        for (let index = 0; index < 3; index += 1) {
          const opened = await window.gd.openUnit({ fetch: fetchers[context], unit: { url: address, offset: index * 8388608, length: 8388608 }, policy: { allowed: true, credentials: 'omit', redirect: 'error' } });
          await stage.write({ track: 0, unit: index, epoch: 1 }, opened.chunks, { expectedBytes: opened.expectedBytes });
        }
        const ms = performance.now() - started;
        const parts = [];
        for (let index = 0; index < 3; index += 1) parts.push(await stage.read(0, index));
        out[context] = { ms, sha: await window.gd.hex(await new Blob(parts).arrayBuffer()) };
      }
      return out;
    }, url);
    for (const context of ['extension', 'page']) {
      assert.equal(timed[context].sha, sha(big), `${context}: 24 MiB arrived intact`);
      t.diagnostic(`${context}: 24 MiB from a local server into the stage in ${Math.round(timed[context].ms)} ms (${(24 / (timed[context].ms / 1000)).toFixed(0)} MiB/s)`);
    }

    // The page's own scripts have no way to the relay.
    assert.deepEqual(await w.source.evaluate(() => [typeof globalThis.__gdl, typeof globalThis.chrome?.runtime?.connect]), ['undefined', 'undefined']);

    const before = await w.app.evaluate(() => window.gd.documentOf());
    // Mid-download the source page navigates away: the download says so instead of hanging or guessing.
    const cut = w.app.evaluate(async (address) => {
      const fetchers = await window.gd.contexts();
      const opened = await window.gd.openUnit({ fetch: fetchers.page, unit: address, policy: { allowed: true, credentials: 'omit', redirect: 'error' } });
      let received = 0;
      try { for await (const chunk of opened.chunks) { received += chunk.byteLength; if (received > 2000000) await new Promise((resolve) => setTimeout(resolve, 400)); } return { received, kind: null }; } catch (error) { return { received, kind: error.kind }; }
    }, w.mounts.open.url('clip.bin', { host: w.site.otherOrigin }).replace('clip.bin', 'big.bin'));
    await new Promise((resolve) => setTimeout(resolve, 600));
    await w.source.goto(w.site.url('/p/watch?again'));
    const interrupted = await cut;
    assert.equal(interrupted.kind, 'source-gone');
    assert.ok(interrupted.received > 0 && interrupted.received < big.length);
    // The document that was asked is gone even though the tab shows the same site again.
    const viaDocument = (documentId) => w.app.evaluate(async ([tab, id, address]) => window.gd.openUnit({ fetch: window.gd.pageFetch(chrome, { tabId: tab, documentId: id }), unit: { url: address, offset: 0, length: 1000 }, policy: { allowed: true, credentials: 'omit', redirect: 'error' } })
      .then(async (opened) => { for await (const chunk of opened.chunks) void chunk; return 'ok'; }, (error) => error.kind), [w.tabId, documentId, w.urls.open]);
    const after = await w.app.evaluate(() => window.gd.documentOf());
    assert.notEqual(after, before);
    assert.equal(await viaDocument(before), 'source-gone');
    assert.equal(await viaDocument(after), 'ok', 'the new document can be asked');
    await w.source.close();
    assert.equal(await viaDocument(after), 'source-gone', 'and a closed tab cannot');
  } finally { await w.close(); }
});

test('G-transport: without access to the site there is no page context, and the session does not travel', async () => {
  const w = await world({ hosts: null }).catch((error) => error);
  if (w instanceof Error) throw w;
  try {
    const result = await w.app.evaluate(async ([open, session, tab]) => {
      const policy = (credentials) => ({ allowed: true, credentials, redirect: 'error' });
      const kind = (promise) => promise.then(async (opened) => { for await (const chunk of opened.chunks) void chunk; return 'ok'; }, (error) => `${error.kind}${error.status ? ` ${error.status}` : ''}`);
      const unit = (url) => ({ url, offset: 0, length: 1000 });
      return {
        page: await kind(window.gd.openUnit({ fetch: window.gd.pageFetch(chrome, { tabId: tab, documentId: 'A0B1C2D3E4F5A6B7C8D9E0F1A2B3C4D5' }), unit: unit(open), policy: policy('omit') })),
        open: await kind(window.gd.openUnit({ fetch: (url, init) => fetch(url, init), unit: unit(open), policy: policy('omit') })),
        session: await kind(window.gd.openUnit({ fetch: (url, init) => fetch(url, init), unit: unit(session), policy: policy('include') })),
      };
    }, [w.urls.open, w.urls.session, w.tabId]);
    assert.deepEqual(result, { page: 'source-gone', open: 'ok', session: 'http 401' });
  } finally { await w.close(); }
});
