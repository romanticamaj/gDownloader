// The engine in Chromium, with the real stage, job records, network and page relay.
// Putting the file together and saving it are tasks 3.4 and 3.5; here they are stand-ins
// that digest every staged byte in order, so "the result" is the exact byte sequence.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { startSite } from '../helpers/mock-site.mjs';
import { BENCH, MOCK_HOSTS, eventually, launchExtension, patched } from './helpers/extension.mjs';

const sha = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');
const pattern = (size, seed) => { const bytes = Buffer.alloc(size); for (let i = 0; i < size; i += 1) bytes[i] = (i * 31 + seed * 7) & 255; return bytes; };

function stream(dir, name, count, size) {
  const folder = path.join(dir, name);
  fs.mkdirSync(folder, { recursive: true });
  const parts = Array.from({ length: count }, (_, i) => pattern(size + i, i + name.length));
  parts.forEach((bytes, i) => fs.writeFileSync(path.join(folder, `seg-${String(i).padStart(3, '0')}.ts`), bytes));
  fs.writeFileSync(path.join(folder, 'index.m3u8'), `#EXTM3U\n#EXT-X-TARGETDURATION:4\n${parts.map((_, i) => `#EXTINF:4,\nseg-${String(i).padStart(3, '0')}.ts\n`).join('')}#EXT-X-ENDLIST\n`);
  return { folder, expected: sha(Buffer.concat(parts)), bytes: parts.reduce((sum, part) => sum + part.length, 0), count };
}

const boot = (app, limits = {}) => app.evaluate(async (given) => {
  const { createEngine } = await import('/src/app/engine.mjs');
  const { openJobStore } = await import('/src/app/job-store.mjs');
  const { pageFetch } = await import('/src/app/page-fetch.mjs');
  const { canPin, pinningFetch } = await import('/src/app/pin.mjs');
  const jobs = await openJobStore(chrome.storage.local);
  const root = await navigator.storage.getDirectory();
  const assemble = async ({ layout, stage }) => {
    const files = [];
    for (const [track, info] of layout.tracks.entries()) for (let unit = 0; unit < info.units; unit += 1) files.push(await stage.read(track, unit));
    const whole = await new Blob(files).arrayBuffer();
    const digest = [...new Uint8Array(await crypto.subtle.digest('SHA-256', whole))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    return { sha: digest, bytes: whole.byteLength };
  };
  const engine = createEngine({ jobs, root, backends: ['test'], limits: given, assemble,
    deliver: async ({ job, artifact }) => ({ backend: 'test', name: job.fileName, ...artifact }),
    contextsFor: (job) => [{ name: 'extension', fetch: pinningFetch((url, init) => fetch(url, init), Request), pin: canPin(Request) ? 'option' : 'none' },
      ...(job.candidate.tabId ? [{ name: 'page', fetch: pageFetch(chrome, { tabId: job.candidate.tabId, documentId: job.candidate.documentId }), pin: 'browser' }] : [])] });
  window.gd = { jobs, engine };
  await engine.start();
}, limits);

async function world({ profile, hosts = MOCK_HOSTS, args = [] } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdl-engine-'));
  const site = await startSite();
  site.page('watch', '<h1>Watch</h1>');
  const copy = patched({ hosts });
  let ext = await launchExtension({ hosts, profile, dir: copy, args });
  let app = await ext.open(BENCH);
  const self = {
    dir, site, get ext() { return ext; }, get app() { return app; },
    enqueue: (tag, url, candidate = {}) => app.evaluate(async ([t, u, c]) => (await window.gd.engine.enqueue({ title: `Video ${t}`, pageUrl: c.frameUrl, videoKey: t, destination: { backend: 'test' },
      candidate: { url: u, kind: 'hls', evidence: 'observed', ...c } })).job.id, [tag, url, { frameUrl: site.url('/p/watch'), ...candidate }]),
    jobs: () => app.evaluate(() => Object.fromEntries(window.gd.jobs.list().map((job) => [job.videoKey, job]))),
    job: async (tag) => (await self.jobs())[tag],
    until: async (tag, check, ms = 30000) => { const job = await eventually(() => self.job(tag), (found) => found && check(found), ms); assert.ok(check(job), `${tag}: ${job?.state} ${job?.reason ?? ''} ${job?.detail ?? ''}`); return job; },
    command: (id, type) => app.evaluate(([i, t]) => window.gd.engine.command(i, t), [id, type]),
    progress: (id) => app.evaluate((i) => window.gd.engine.progress(i), id),
    async reopen() { await app.close(); app = await ext.open(BENCH); },
    async relaunch() { await ext.close(); ext = await launchExtension({ hosts, profile, dir: copy, args }); app = await ext.open(BENCH); },
    parts: (name) => site.requestsFor(new RegExp(`^/m/${name}/seg-`)).filter((entry) => entry.method === 'GET'),
    async close() { await ext.close(); await site.close(); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(copy, { recursive: true, force: true }); },
  };
  return self;
}
// The most requests that were open at one moment.
function overlap(entries) {
  const marks = entries.flatMap((entry) => [[entry.at, 1], [entry.end ?? Infinity, -1]]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  let now = 0;
  let most = 0;
  for (const [, change] of marks) { now += change; most = Math.max(most, now); }
  return most;
}
const counts = (entries) => { const seen = {}; for (const entry of entries) seen[entry.path] = (seen[entry.path] ?? 0) + 1; return seen; };

test('three downloads: two run, one waits; at most six requests at once and three per download; every result is exact', async () => {
  const w = await world();
  try {
    const media = ['a', 'b', 'c'].map((name) => ({ name, ...stream(w.dir, name, 24, 60000) }));
    const mounts = media.map((item) => w.site.mount(item.name, item.folder, { delayMs: 15 }));
    await boot(w.app);
    for (const [i, item] of media.entries()) await w.enqueue(item.name, mounts[i].url('index.m3u8'));
    const early = await eventually(() => w.jobs(), (jobs) => jobs.a?.state === 'downloading' && jobs.b?.state === 'downloading');
    assert.deepEqual([early.a.state, early.b.state, early.c.state], ['downloading', 'downloading', 'queued']);
    for (const item of media) assert.equal((await w.until(item.name, (job) => job.state === 'completed' || job.state === 'failed' || job.state === 'waiting', 60000)).receipt?.sha, item.expected, item.name);
    const all = ['a', 'b', 'c'].flatMap((name) => w.parts(name));
    assert.equal(all.length, 72, 'each part once');
    assert.ok(overlap(all) <= 6, `at most six at once, saw ${overlap(all)}`);
    assert.ok(overlap(all) >= 4, `and the budget was used, saw ${overlap(all)}`);
    for (const name of ['a', 'b', 'c']) assert.ok(overlap(w.parts(name)) <= 3, `${name}: at most three, saw ${overlap(w.parts(name))}`);
    // The record is marked complete first and the staged parts are removed right after, so this is polled.
    const staged = () => w.app.evaluate(async () => { const names = []; try { for await (const name of (await (await navigator.storage.getDirectory()).getDirectoryHandle('stage')).keys()) names.push(name); } catch { /* none */ } return names; });
    assert.deepEqual(await eventually(staged, (names) => names.length === 0, 5000), [], 'nothing is left staged');
    assert.deepEqual(w.ext.problems, []);
  } finally { await w.close(); }
});

test('pause and resume, cancel, a dropped connection and a busy server: finished parts are not fetched again and the result is exact', async () => {
  const w = await world();
  try {
    const a = stream(w.dir, 'a', 30, 50000);
    const b = stream(w.dir, 'b', 30, 50000);
    const c = stream(w.dir, 'c', 12, 50000);
    const ma = w.site.mount('a', a.folder, { delayMs: 25 });
    const mb = w.site.mount('b', b.folder, { delayMs: 25 });
    const mc = w.site.mount('c', c.folder);
    mc.fail(/seg-003/, { cutAfter: 20000 });
    mc.fail(/seg-007/, { status: 503 });
    await boot(w.app);
    const idA = await w.enqueue('a', ma.url('index.m3u8'));
    const idB = await w.enqueue('b', mb.url('index.m3u8'));
    await eventually(() => w.progress(idA), (p) => p?.units.done >= 6);
    await w.command(idA, 'pause');
    const paused = (await w.progress(idA)) ?? null;
    assert.equal(paused, null, 'a paused job has nothing in flight');
    assert.equal((await w.job('a')).state, 'paused');
    await w.command(idB, 'cancel');
    const before = counts(w.parts('a'));
    const stagedAtPause = Object.keys(before).length;
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.deepEqual(counts(w.parts('a')), before, 'no request while paused');
    assert.equal(w.parts('b').length < 30, true, 'the cancelled one stopped');
    await w.enqueue('c', mc.url('index.m3u8'));
    await w.command(idA, 'resume');
    assert.equal((await w.until('a', (job) => job.state !== 'queued' && job.state !== 'resolving' && job.state !== 'downloading' && job.state !== 'assembling' && job.state !== 'exporting', 60000)).receipt?.sha, a.expected);
    assert.equal((await w.until('c', (job) => !['queued', 'resolving', 'downloading', 'assembling', 'exporting'].includes(job.state), 60000)).receipt?.sha, c.expected, 'the cut and the refused part were fetched again');
    const after = counts(w.parts('a'));
    const twice = Object.entries(after).filter(([, n]) => n > 1).map(([name]) => name);
    // Two parts prove identity (the earliest and the latest saved); parts that were in flight at the pause (at most three) were let go and fetched afresh.
    assert.ok(twice.includes('/m/a/seg-000.ts'));
    assert.ok(twice.length <= 5, `fetched twice: ${twice}`);
    assert.ok(Object.values(after).every((n) => n <= 2));
    assert.ok(stagedAtPause >= 6);
    assert.deepEqual([(await w.job('b')).state, (await w.job('a')).epoch], ['canceled', 2]);
    assert.deepEqual(counts(w.parts('c'))['/m/c/seg-003.ts'], 2);
    assert.deepEqual(counts(w.parts('c'))['/m/c/seg-007.ts'], 2);
  } finally { await w.close(); }
});

test('two downloads run together and each is interrupted in its own way: neither disturbs the other, the limits hold, and both results are exact', async () => {
  const w = await world();
  try {
    const a = stream(w.dir, 'a', 24, 50000);
    const b = stream(w.dir, 'b', 24, 50000);
    const ma = w.site.mount('a', a.folder, { delayMs: 25 });
    const mb = w.site.mount('b', b.folder, { delayMs: 25 });
    // b loses a connection in the middle of one part and is refused another, while a is paused and resumed.
    mb.fail(/seg-009/, { cutAfter: 20000 });
    mb.fail(/seg-015/, { status: 503 });
    await boot(w.app);
    const idA = await w.enqueue('a', ma.url('index.m3u8'));
    await w.enqueue('b', mb.url('index.m3u8'));
    await eventually(() => w.progress(idA), (p) => p?.units.done >= 5);
    await w.command(idA, 'pause');
    assert.equal((await w.job('a')).state, 'paused');
    const bAtPause = (await w.job('b')).state;
    assert.ok(['downloading', 'assembling', 'exporting', 'completed'].includes(bAtPause), `b went on while a was paused: ${bAtPause}`);
    const aBefore = counts(w.parts('a'));
    assert.equal((await w.until('b', (job) => !['queued', 'resolving', 'downloading', 'assembling', 'exporting'].includes(job.state), 60000)).receipt?.sha, b.expected, 'b finished exactly while a stood still');
    assert.deepEqual(counts(w.parts('a')), aBefore, 'a asked for nothing while paused, whatever b did');
    await w.command(idA, 'resume');
    assert.equal((await w.until('a', (job) => !['queued', 'resolving', 'downloading', 'assembling', 'exporting'].includes(job.state), 60000)).receipt?.sha, a.expected);
    const bCounts = counts(w.parts('b'));
    assert.deepEqual([bCounts['/m/b/seg-009.ts'], bCounts['/m/b/seg-015.ts']], [2, 2], 'only the cut part and the refused part were asked for again');
    assert.deepEqual(Object.entries(bCounts).filter(([, n]) => n > 1).map(([name]) => name).sort(), ['/m/b/seg-009.ts', '/m/b/seg-015.ts']);
    const aTwice = Object.entries(counts(w.parts('a'))).filter(([, n]) => n > 1);
    assert.ok(aTwice.length <= 5 && Object.values(counts(w.parts('a'))).every((n) => n <= 2), `a fetched twice: ${aTwice.map(([name]) => name)}`);
    const all = [...w.parts('a'), ...w.parts('b')];
    assert.ok(overlap(all) <= 6, `at most six requests at once, saw ${overlap(all)}`);
    assert.ok(overlap(w.parts('a')) <= 3 && overlap(w.parts('b')) <= 3, 'at most three per download');
    assert.deepEqual([(await w.job('a')).epoch, (await w.job('b')).epoch], [2, 1], 'only the paused one began again');
  } finally { await w.close(); }
});

test('closing the downloads page, and then the whole browser, in the middle: on return the download continues and the result is exact', async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'gdl-engine-profile-'));
  const w = await world({ profile });
  try {
    const a = stream(w.dir, 'a', 90, 30000);
    const mount = w.site.mount('a', a.folder, { delayMs: 12 });
    await boot(w.app);
    const id = await w.enqueue('a', mount.url('index.m3u8'));
    await eventually(() => w.progress(id), (p) => p?.units.done >= 20);
    await w.reopen();
    const stored = await w.app.evaluate(async () => { const { openJobStore } = await import('/src/app/job-store.mjs'); return (await openJobStore(chrome.storage.local)).list().map((job) => job.state); });
    assert.deepEqual(stored, ['downloading'], 'the closed page left the record as it was');
    await new Promise((resolve) => setTimeout(resolve, 300));
    const whileClosed = w.parts('a').length;
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(w.parts('a').length, whileClosed, 'nothing downloads while no downloads page is open');
    await boot(w.app);
    await eventually(() => w.progress(id), (p) => p?.units.done >= 50);
    const firstRound = counts(w.parts('a'));
    await w.relaunch();
    await boot(w.app);
    const done = await w.until('a', (job) => !['queued', 'resolving', 'downloading', 'assembling', 'exporting'].includes(job.state), 90000);
    assert.equal(done.receipt?.sha, a.expected, 'the same bytes as an uninterrupted download');
    assert.equal(done.epoch, 3);
    const total = counts(w.parts('a'));
    const repeats = Object.values(total).reduce((sum, n) => sum + n - 1, 0);
    // Per interruption: up to 15 finished parts since the last checkpoint, 3 in flight, and one identity check.
    assert.ok(repeats <= 2 * 19, `parts fetched again: ${repeats}`);
    assert.ok(Object.keys(firstRound).length >= 50);
    assert.ok(w.parts('a').length < 90 + 2 * 19 + 1);
    assert.deepEqual(w.ext.problems, []);
  } finally { await w.close(); fs.rmSync(profile, { recursive: true, force: true }); }
});

test('parts that only the source page is let in to are fetched through it; when that page goes away the job waits and says so', async () => {
  const w = await world();
  try {
    const a = stream(w.dir, 'a', 40, 40000);
    const mount = w.site.mount('a', a.folder, { requireReferer: w.site.origin, expose: false, delayMs: 20 });
    const source = await w.ext.context.newPage();
    await source.goto(w.site.url('/p/watch'));
    const tabId = await w.ext.tabId(w.app, source);
    await w.app.bringToFront();
    const documentId = await w.app.evaluate(async (tab) => (await chrome.scripting.executeScript({ target: { tabId: tab }, func: () => 1 }))[0].documentId, tabId);
    await boot(w.app);
    const id = await w.enqueue('a', mount.url('index.m3u8', { host: w.site.otherOrigin }), { tabId, documentId });
    await eventually(() => w.progress(id), (p) => p?.units.done >= 10);
    await source.close();
    const waiting = await w.until('a', (job) => job.state === 'waiting' || job.state === 'failed' || job.state === 'completed');
    assert.deepEqual([waiting.state, waiting.reason, waiting.detail], ['waiting', 'source', 'source-gone']);
    const refusedDirect = w.site.requestsFor(/^\/m\/a\//).filter((entry) => entry.status === 403);
    assert.equal(refusedDirect.length, 1, 'the extension asked once on its own, then used the page');

    // The page is opened again: a different document, which the job is pointed at before it continues.
    const again = await w.ext.context.newPage();
    await again.goto(w.site.url('/p/watch'));
    const tabAgain = await w.ext.tabId(w.app, again);
    await w.app.bringToFront();
    await w.app.evaluate(async ([jobId, tab]) => {
      const fresh = (await chrome.scripting.executeScript({ target: { tabId: tab }, func: () => 1 }))[0].documentId;
      await window.gd.engine.resupply(jobId, { tabId: tab, documentId: fresh });
      await window.gd.engine.command(jobId, 'retry');
    }, [id, tabAgain]);
    const done = await w.until('a', (job) => !['queued', 'resolving', 'downloading', 'assembling', 'exporting'].includes(job.state), 60000);
    assert.equal(done.receipt?.sha, a.expected);
  } finally { await w.close(); }
});

test('a plain file: in ranges when the server allows, in one piece when it does not, and one piece starts over after a break', async () => {
  const w = await world();
  try {
    const data = pattern(5 * 1024 * 1024 + 77, 9);
    fs.mkdirSync(path.join(w.dir, 'f'));
    fs.writeFileSync(path.join(w.dir, 'f', 'clip.mp4'), data);
    const ranged = w.site.mount('ranged', path.join(w.dir, 'f'));
    const whole = w.site.mount('whole', path.join(w.dir, 'f'), { range: false });
    whole.fail(/clip\.mp4/, { cutAfter: 3000000 });
    ranged.fail(/clip\.mp4/, { cutAfter: 100000 });
    await boot(w.app, { rangeBytes: 1024 * 1024 });
    await w.enqueue('r', ranged.url('clip.mp4'), { kind: 'file' });
    await w.enqueue('w', whole.url('clip.mp4'), { kind: 'file' });
    for (const tag of ['r', 'w']) assert.equal((await w.until(tag, (job) => !['queued', 'resolving', 'downloading', 'assembling', 'exporting'].includes(job.state), 60000)).receipt?.sha, sha(data), tag);
    assert.deepEqual((await w.job('r')).totals, { units: 6, bytes: data.length });
    const gets = (name) => w.site.requestsFor(new RegExp(`^/m/${name}/clip`)).filter((entry) => entry.method === 'GET');
    const served = (name) => gets(name).reduce((sum, entry) => sum + entry.bytes, 0);
    assert.ok(gets('ranged').every((entry) => entry.range), 'always in ranges');
    assert.ok(served('ranged') < data.length + 1024 * 1024 + 200000, 'a break costs one range, not the file');
    assert.deepEqual(gets('whole').filter((entry) => entry.status === 200 && !entry.cut).length >= 1, true);
    assert.ok(served('whole') >= data.length + 3000000, 'without ranges a break means starting over, and the bytes served show it');
  } finally { await w.close(); }
});

test('a public-looking name that resolves to this machine is not reached, while a page that is itself local still works', async () => {
  // Every *.test name resolves to the loopback address, as a hostile DNS record could arrange for a router or a local service.
  const w = await world({ hosts: [...MOCK_HOSTS, 'http://*.test/*'], args: ['--host-resolver-rules=MAP *.test 127.0.0.1'] });
  try {
    const port = new URL(w.site.origin).port;
    const a = stream(w.dir, 'a', 4, 20000);
    w.site.mount('a', a.folder);
    await boot(w.app, { baseRetryDelayMs: 20 });
    const reachable = await w.app.evaluate(async (url) => (await fetch(url)).status, `http://device.test:${port}/m/a/seg-001.ts`);
    assert.equal(reachable, 200, 'without the pin the extension does reach it: the name resolves and access is granted');
    const before = w.site.requestsFor(/^\/m\/a\//).length;
    await w.enqueue('named', `http://media.test:${port}/m/a/index.m3u8`, { frameUrl: `http://site.test:${port}/p/watch` });
    const named = await w.until('named', (job) => job.state === 'waiting' || job.state === 'failed' || job.state === 'completed');
    assert.deepEqual([named.state, named.reason], ['waiting', 'network']);
    assert.equal(w.site.requestsFor(/^\/m\/a\//).length, before, 'no request reached the server');
    // A page that is itself on the local network keeps working, by its literal address.
    await w.enqueue('local', w.site.url('/m/a/index.m3u8'));
    assert.equal((await w.until('local', (job) => !['queued', 'resolving', 'downloading', 'assembling', 'exporting'].includes(job.state))).receipt?.sha, a.expected);
  } finally { await w.close(); }
});
