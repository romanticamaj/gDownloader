import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { createEngine } from '../../extension/src/app/engine.mjs';
import { openJobStore } from '../../extension/src/app/job-store.mjs';
import { listStages, openStage } from '../../extension/src/app/stage-store.mjs';
import { fakeDirectory, fakeStorageArea } from '../helpers/fake-opfs.mjs';
import { fakeNet } from '../helpers/fake-net.mjs';

const sha = (bytes) => crypto.createHash('sha256').update(bytes).digest('hex');
const pattern = (size, seed) => { const bytes = new Uint8Array(size); for (let i = 0; i < size; i += 1) bytes[i] = (i * 31 + seed * 7) & 255; return bytes; };
const PAGE = 'https://site.example/watch';
const tick = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(check, label = 'condition', ms = 2000) {
  for (const end = Date.now() + ms; Date.now() < end; ) { if (await check()) return; await tick(2); }
  throw new Error(`timed out waiting for ${label}`);
}

// A stream of `count` parts for job `tag`, all on the page's own origin.
function hls(net, tag, count, { size = 2500, host = 'https://site.example', seed = 1 } = {}) {
  const base = `${host}/${tag}/`;
  const parts = Array.from({ length: count }, (_, i) => pattern(size + i, seed + i));
  net.put(`${base}index.m3u8`, `#EXTM3U\n#EXT-X-TARGETDURATION:4\n${parts.map((_, i) => `#EXTINF:4,\nseg-${i}.ts\n`).join('')}#EXT-X-ENDLIST\n`);
  parts.forEach((bytes, i) => net.put(`${base}seg-${i}.ts`, bytes));
  return { url: `${base}index.m3u8`, base, expected: sha(Buffer.concat(parts)), bytes: parts.reduce((sum, part) => sum + part.length, 0) };
}
const request = (tag, url, extra = {}) => ({ title: `Video ${tag}`, pageUrl: PAGE, videoKey: tag, destination: { backend: 'test' },
  candidate: { url, kind: 'hls', frameUrl: PAGE, evidence: 'observed', ...extra.candidate }, ...extra, candidate: { url, kind: 'hls', frameUrl: PAGE, evidence: 'observed', ...(extra.candidate ?? {}) } });

// The stages after downloading are 3.4 and 3.5; here they are stand-ins that prove every staged byte is there, in order.
async function concatenate({ layout, stage }) {
  const hash = crypto.createHash('sha256');
  let bytes = 0;
  for (const [track, info] of layout.tracks.entries()) {
    for (let unit = 0; unit < info.units; unit += 1) { const data = new Uint8Array(await (await stage.read(track, unit)).arrayBuffer()); hash.update(data); bytes += data.length; }
  }
  return { sha: hash.digest('hex'), bytes };
}

async function world({ limits = {}, area = fakeStorageArea(), root = fakeDirectory(), net = fakeNet(), assemble = concatenate, contexts, canReach, onProgress, refresh, space } = {}) {
  const jobs = await openJobStore(area);
  const delays = [];
  const history = {};
  jobs.subscribe((list) => { for (const job of list) { const seen = (history[job.id] ??= []); if (seen.at(-1) !== job.state) seen.push(job.state); } });
  let clock = 1000;
  let n = 0;
  const engine = createEngine({
    jobs, root, limits, canReach, onProgress, refresh, space, backends: ['test'],
    contextsFor: contexts ?? (() => [{ name: 'extension', fetch: net.fetch }]),
    assemble, deliver: async ({ job, artifact }) => ({ backend: 'test', name: job.fileName, bytes: artifact.bytes, sha: artifact.sha }),
    now: () => (clock += 1), newId: () => `job${n += 1}`,
    sleep: async (ms, signal) => { delays.push(ms); await tick(1); if (signal?.aborted) throw new DOMException('aborted', 'AbortError'); },
  });
  return { engine, jobs, root, net, area, delays, history, state: (id) => jobs.get(id)?.state ?? null, job: (id) => jobs.get(id), advance: (ms) => { clock += ms; }, time: () => clock };
}

test('a stream is downloaded part by part, each once, and the job completes only with a receipt', async () => {
  const w = await world();
  const media = hls(w.net, 'j1', 6);
  await w.engine.start();
  const { job } = await w.engine.enqueue(request('j1', media.url));
  await w.engine.settled();
  const done = w.job(job.id);
  assert.deepEqual(w.history[job.id], ['queued', 'resolving', 'downloading', 'assembling', 'exporting', 'completed']);
  assert.deepEqual(done.receipt, { backend: 'test', name: 'Video j1.mp4', bytes: media.bytes, sha: media.expected });
  assert.deepEqual(done.totals, { units: 6, bytes: null });
  for (let i = 0; i < 6; i += 1) assert.equal(w.net.count(new RegExp(`/j1/seg-${i}\\.ts$`)), 1, `part ${i}`);
  assert.ok(w.net.log.every((entry) => entry.credentials === 'include'), 'the page\'s own origin gets the session');
  assert.deepEqual(await listStages(w.root), [], 'the staged parts are removed once the file is delivered');
});

test('a file is fetched in ranges under one validator; a server without ranges gets one request for the whole file', async () => {
  const w = await world({ limits: { rangeBytes: 1000 } });
  const data = pattern(10500, 3);
  w.net.put('https://site.example/j1/clip.mp4', data);
  w.net.put('https://site.example/j2/clip.mp4', data);
  w.net.files.noRange = /\/j2\//;
  await w.engine.start();
  const ranged = (await w.engine.enqueue(request('j1', 'https://site.example/j1/clip.mp4', { candidate: { kind: 'file' } }))).job;
  const whole = (await w.engine.enqueue(request('j2', 'https://site.example/j2/clip.mp4', { candidate: { kind: 'file' } }))).job;
  await w.engine.settled();
  assert.deepEqual([w.job(ranged.id).receipt.sha, w.job(whole.id).receipt.sha], [sha(data), sha(data)]);
  assert.deepEqual(w.job(ranged.id).totals, { units: 11, bytes: 10500 });
  const parts = w.net.log.filter((entry) => entry.group === 'j1' && entry.range !== 'bytes=0-0');
  assert.equal(parts.length, 11);
  assert.ok(parts.every((entry) => entry.ifRange === '"v1"'), 'every range is tied to the version the first answer named');
  assert.deepEqual(w.net.log.filter((entry) => entry.group === 'j2').map((entry) => entry.range), ['bytes=0-0', null]);
  assert.deepEqual(w.job(whole.id).totals, { units: 1, bytes: 10500 });
});

test('limits hold: two jobs at a time, six requests in all, three per job, and waiting jobs start in order', async () => {
  const w = await world();
  const media = ['j1', 'j2', 'j3', 'j4'].map((tag) => hls(w.net, tag, 8));
  const gate = w.net.gate(/seg-\d+\.ts$/);
  await w.engine.start();
  const ids = [];
  for (const [i, item] of media.entries()) ids.push((await w.engine.enqueue(request(`j${i + 1}`, item.url))).job.id);
  await until(() => gate.waiting() === 6, 'six requests to be in flight');
  await tick(20);
  assert.equal(gate.waiting(), 6, 'no seventh request');
  assert.deepEqual(ids.map(w.state), ['downloading', 'downloading', 'queued', 'queued']);
  assert.deepEqual([w.net.active.by.j1, w.net.active.by.j2], [3, 3]);
  gate.release();
  await w.engine.settled();
  assert.deepEqual(ids.map(w.state), ['completed', 'completed', 'completed', 'completed']);
  assert.ok(w.net.active.max <= 6, `at most six at once, saw ${w.net.active.max}`);
  for (const tag of ['j1', 'j2', 'j3', 'j4']) assert.ok(w.net.active.maxBy[tag] <= 3, `${tag}: at most three, saw ${w.net.active.maxBy[tag]}`);
  ids.forEach((id, i) => assert.equal(w.job(id).receipt.sha, media[i].expected));
  const firstSeen = (tag) => w.net.log.findIndex((entry) => entry.group === tag);
  assert.ok(firstSeen('j3') < firstSeen('j4'), 'the older waiting job starts first');
});

test('a slow writer does not let bytes pile up in memory', async () => {
  const root = fakeDirectory();
  const w = await world({ root });
  const media = hls(w.net, 'j1', 9, { size: 40000 });
  let peak = 0;
  root.state.onWrite = async () => { peak = Math.max(peak, w.engine.progress('job1')?.buffered ?? 0); await tick(1); };
  await w.engine.start();
  await w.engine.enqueue(request('j1', media.url));
  await w.engine.settled();
  assert.equal(w.job('job1').receipt.sha, media.expected);
  assert.ok(peak > 0 && peak <= 3 * 1000, `at most one piece per request in flight was waiting, saw ${peak}`);
});

test('pausing one job stops its requests and leaves the other running; resuming fetches only what is missing', async () => {
  const w = await world();
  const a = hls(w.net, 'j1', 10);
  const b = hls(w.net, 'j2', 4);
  const gate = w.net.gate(/\/j1\/seg-[4-9]\.ts$/);
  await w.engine.start();
  const first = (await w.engine.enqueue(request('j1', a.url))).job.id;
  const second = (await w.engine.enqueue(request('j2', b.url))).job.id;
  await until(() => gate.waiting() === 3 && w.state(second) === 'completed', 'the first to be held and the second to finish');
  await w.engine.command(first, 'pause');
  assert.equal(w.state(first), 'paused');
  assert.equal(w.net.active.by.j1, 0, 'its requests were let go');
  const staged = (await (await openStage(w.root, first)).reconcile()).kept;
  assert.equal(staged, 4, 'what was finished is on disk and checkpointed');
  gate.release();
  w.net.clear();
  await w.engine.command(first, 'resume');
  await w.engine.settled();
  assert.equal(w.job(first).receipt.sha, a.expected);
  assert.equal(w.job(first).epoch, 2);
  const again = (i) => w.net.count(new RegExp(`/j1/seg-${i}\\.ts$`));
  // Two finished parts are fetched again, only to prove the source is still the same video: the latest and the earliest.
  assert.deepEqual([0, 1, 2, 3].map(again), [1, 0, 0, 1]);
  for (const i of [4, 5, 6, 7, 8, 9]) assert.equal(again(i), 1, `part ${i} was fetched`);
});

test('cancelling removes the staged parts and does not disturb another job', async () => {
  const w = await world();
  const a = hls(w.net, 'j1', 10);
  const b = hls(w.net, 'j2', 6);
  const gate = w.net.gate(/\/j1\/seg-[3-9]\.ts$/);
  await w.engine.start();
  const first = (await w.engine.enqueue(request('j1', a.url))).job.id;
  const second = (await w.engine.enqueue(request('j2', b.url))).job.id;
  await until(() => gate.waiting() === 3, 'the first to be held');
  await w.engine.command(first, 'cancel');
  await w.engine.settled();
  assert.deepEqual([w.state(first), w.state(second)], ['canceled', 'completed']);
  assert.equal(w.job(second).receipt.sha, b.expected);
  assert.deepEqual(await listStages(w.root), []);
  await assert.rejects(() => w.engine.command(first, 'resume'), /Cannot/);
  await w.engine.command(first, 'remove');
  assert.equal(w.job(first), null);
});

test('when the page running the downloads is closed and opened again, the job continues without fetching finished parts again', async () => {
  const area = fakeStorageArea();
  const root = fakeDirectory();
  const net = fakeNet();
  const media = hls(net, 'j1', 40);
  const gate = net.gate(/\/j1\/seg-(3[4-9])\.ts$/);
  const before = await world({ area, root, net });
  await before.engine.start();
  const id = (await before.engine.enqueue(request('j1', media.url))).job.id;
  await until(() => gate.waiting() === 3, 'the download to be held near the end');
  before.engine.stop();
  assert.equal(before.state(id), 'downloading', 'a closed page cannot tidy up: the record still says downloading');
  gate.release();
  net.clear();

  const after = await world({ area, root, net });
  await after.engine.start();
  await after.engine.settled();
  const done = after.job(id);
  assert.equal(done.state, 'completed');
  assert.equal(done.receipt.sha, media.expected, 'the result is the same as an uninterrupted download');
  assert.equal(done.epoch, 2);
  const fetched = new Set(net.log.filter((entry) => /seg-\d+\.ts$/.test(entry.url)).map((entry) => Number(/seg-(\d+)/.exec(entry.url)[1])));
  // 34 parts were finished; a checkpoint is written every 16, so 32 of them are known to be good and two are fetched again.
  const again = Array.from({ length: 33 }, (_, i) => i + 1).filter((i) => fetched.has(i));
  // The identity check adds the latest part known to be good, and the earliest.
  assert.equal(again.length, 3, `parts fetched again: ${again}`);
  assert.equal(net.count(/seg-0\.ts$/), 1, 'the earliest part, for the identity check');
  for (let i = 34; i < 40; i += 1) assert.equal(fetched.has(i), true, `part ${i}`);
});

test('a source that now holds other content, or another layout, is not joined onto the finished parts: the job waits and the work is kept', async () => {
  const w = await world();
  const a = hls(w.net, 'j1', 8);
  const b = hls(w.net, 'j2', 8);
  const gate = w.net.gate(/seg-[4-7]\.ts$/);
  await w.engine.start();
  const first = (await w.engine.enqueue(request('j1', a.url))).job.id;
  const second = (await w.engine.enqueue(request('j2', b.url))).job.id;
  await until(() => gate.waiting() === 6, 'both to be held');
  await w.engine.command(first, 'pause');
  await w.engine.command(second, 'pause');
  gate.release();
  // Same names, other bytes.
  const other = hls(w.net, 'j1', 8, { seed: 50 });
  // Same address, more parts.
  hls(w.net, 'j2', 9);
  await w.engine.command(first, 'resume');
  await w.engine.command(second, 'resume');
  await w.engine.settled();
  assert.deepEqual([w.job(first).state, w.job(first).reason, w.job(first).detail], ['waiting', 'source', 'content-changed']);
  assert.deepEqual([w.job(second).state, w.job(second).reason, w.job(second).detail], ['waiting', 'source', 'layout-changed']);
  assert.equal((await (await openStage(w.root, first)).reconcile()).kept, 4, 'nothing was thrown away');
  await w.engine.command(first, 'restart');
  await w.engine.settled();
  assert.equal(w.job(first).receipt.sha, other.expected, 'starting over downloads what is there now');
});

test('failures are handled by kind: a busy server is retried with growing waits, a refusal is not repeated, a missing part and a bad answer stop the job with a reason', async () => {
  const w = await world();
  await w.engine.start();
  const run = async (tag, arrange) => { const media = hls(w.net, tag, 4); arrange(media); const id = (await w.engine.enqueue(request(tag, media.url))).job.id; await w.engine.settled(); return { id, media, job: w.job(id) }; };

  const busy = await run('j1', () => { w.net.fail(/\/j1\/seg-2\.ts$/, { status: 503, times: 2 }); });
  assert.equal(busy.job.state, 'completed');
  assert.deepEqual(w.delays, [500, 1000], 'two waits, the second longer');
  assert.equal(w.net.count(/\/j1\/seg-2\.ts$/), 3);

  w.delays.length = 0;
  const asked = await run('j2', () => { w.net.fail(/\/j2\/seg-1\.ts$/, { status: 429, retryAfter: 7 }); });
  assert.deepEqual([asked.job.state, w.delays], ['completed', [7000]], 'the server\'s own waiting time is respected');

  const refused = await run('j3', () => { w.net.fail(/\/j3\/seg-1\.ts$/, { status: 403, times: 99 }); });
  assert.deepEqual([refused.job.state, refused.job.reason, refused.job.detail], ['waiting', 'source', 'access-denied']);
  assert.equal(w.net.count(/\/j3\/seg-1\.ts$/), 1, 'asked once, not hammered');

  const missing = await run('j4', (media) => { w.net.files.delete(`${media.base}seg-3.ts`); });
  assert.deepEqual([missing.job.state, missing.job.reason, missing.job.detail], ['waiting', 'source', 'not-found']);
  assert.equal((await (await openStage(w.root, missing.id)).reconcile()).kept, 3, 'the parts that did arrive are kept');

  w.delays.length = 0;
  const flaky = await run('j5', () => { w.net.fail(/\/j5\/seg-0\.ts$/, { network: true, times: 99 }); });
  assert.deepEqual([flaky.job.state, flaky.job.reason], ['waiting', 'network']);
  assert.deepEqual(w.delays, [500, 1000, 2000, 4000, 8000], 'five waits, then it stops and says so');

  w.net.put('https://site.example/j6/clip.mp4', pattern(5000, 1));
  w.net.fail(/\/j6\/clip\.mp4$/, { ignoreRange: true, when: (entry) => entry.range !== 'bytes=0-0', times: 99 });
  const file = (await w.engine.enqueue(request('j6', 'https://site.example/j6/clip.mp4', { candidate: { kind: 'file' } }))).job.id;
  await w.engine.settled();
  assert.deepEqual([w.job(file).state, w.job(file).reason, w.job(file).detail], ['failed', 'invalid-response', 'range-ignored']);

  // Retrying after the cause is gone finishes the job without fetching the kept parts again.
  w.net.put(`${missing.media.base}seg-3.ts`, pattern(2503, 4));
  w.net.clear();
  await w.engine.command(missing.id, 'retry');
  await w.engine.settled();
  assert.equal(w.job(missing.id).state, 'completed');
  assert.deepEqual(w.net.log.filter((entry) => /seg-\d/.test(entry.url)).map((entry) => /seg-(\d)/.exec(entry.url)[1]).sort(), ['0', '2', '3'], 'the missing part, and the earliest and latest kept part as proof');
});

test('a part cut off mid-body is fetched again, and a body still arriving when the job is paused cannot land in the next run', async () => {
  const w = await world();
  const media = hls(w.net, 'j1', 3, { size: 9000 });
  w.net.fail(/\/j1\/seg-1\.ts$/, { cutAfter: 4000 });
  const held = w.net.gate(/\/j1\/seg-2\.ts$/, { body: true, after: 3000 });
  await w.engine.start();
  const id = (await w.engine.enqueue(request('j1', media.url))).job.id;
  await until(() => held.waiting() === 1 && w.net.count(/seg-1\.ts$/) === 2, 'the last part to be mid-body and the cut part retried');
  await w.engine.command(id, 'pause');
  await w.engine.command(id, 'resume');
  held.release();
  await w.engine.settled();
  assert.equal(w.job(id).receipt.sha, media.expected);
  assert.equal(w.net.count(/seg-2\.ts$/), 2, 'the half-arrived part was fetched afresh for the new run');
});

test('running out of room pauses the job with that reason; with room again it continues', async () => {
  const root = fakeDirectory({ quota: 9000 });
  const w = await world({ root });
  const media = hls(w.net, 'j1', 6);
  await w.engine.start();
  const id = (await w.engine.enqueue(request('j1', media.url))).job.id;
  await w.engine.settled();
  assert.deepEqual([w.job(id).state, w.job(id).reason], ['waiting', 'quota']);
  assert.ok((await (await openStage(root, id)).reconcile()).kept >= 1);
  root.state.quota = Infinity;
  await w.engine.command(id, 'retry');
  await w.engine.settled();
  assert.equal(w.job(id).receipt.sha, media.expected);
});

test('asking twice for the same video gives the same job; two videos with one title get two file names', async () => {
  const w = await world();
  const a = hls(w.net, 'j1', 2);
  const b = hls(w.net, 'j2', 2);
  const gate = w.net.gate(/seg/);
  await w.engine.start();
  const first = await w.engine.enqueue({ ...request('j1', a.url), title: 'Talk: part 1?' });
  const twice = await w.engine.enqueue({ ...request('j1', a.url), title: 'Another title' });
  const other = await w.engine.enqueue({ ...request('j2', b.url), title: 'Talk: part 1?' });
  assert.deepEqual([twice.existing, twice.job.id, first.existing], [true, first.job.id, false]);
  assert.deepEqual([first.job.title, first.job.fileName, other.job.fileName], ['Talk part 1', 'Talk part 1.mp4', 'Talk part 1 (2).mp4']);
  assert.equal(w.jobs.list().length, 2);
  gate.release();
  await w.engine.settled();
  const again = await w.engine.enqueue(request('j1', a.url));
  assert.equal(again.existing, false, 'a finished download can be asked for again');
  await w.engine.settled();
});

test('what cannot be downloaded is refused before any part is fetched: protected streams, and parts on the local network named from the web', async () => {
  const w = await world();
  w.net.put('https://site.example/j1/index.m3u8', '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXTINF:4,\nseg-0.ts\n#EXT-X-ENDLIST\n');
  w.net.put('https://site.example/j2/index.m3u8', '#EXTM3U\n#EXTINF:4,\nhttp://192.168.1.1/admin/seg-0.ts\n#EXT-X-ENDLIST\n');
  w.net.put('http://192.168.1.1/admin/seg-0.ts', pattern(10, 1));
  await w.engine.start();
  const locked = (await w.engine.enqueue(request('j1', 'https://site.example/j1/index.m3u8'))).job.id;
  const local = (await w.engine.enqueue(request('j2', 'https://site.example/j2/index.m3u8'))).job.id;
  const stray = (await w.engine.enqueue(request('j3', 'https://elsewhere.example/v.m3u8', { candidate: { frameUrl: null, evidence: 'element' } }))).job.id;
  await w.engine.settled();
  assert.deepEqual([w.job(locked).state, w.job(locked).reason, w.job(locked).detail], ['failed', 'unsupported', 'encrypted']);
  assert.deepEqual([w.job(local).state, w.job(local).reason, w.job(local).detail], ['failed', 'not-allowed', 'private-network']);
  assert.deepEqual([w.job(stray).state, w.job(stray).reason], ['failed', 'not-allowed']);
  assert.equal(w.net.count(/192\.168|elsewhere|seg-0/), 0);
});

test('parts on another origin are fetched without the session, and when access to that origin is missing the job waits for permission', async () => {
  const w = await world({ canReach: async (url) => !url.startsWith('https://locked.example/') });
  w.net.put('https://site.example/j1/index.m3u8', '#EXTM3U\n#EXTINF:4,\nhttps://cdn.example/j1/seg-0.ts\n#EXTINF:4,\nhttps://locked.example/j1/seg-1.ts\n#EXT-X-ENDLIST\n');
  w.net.put('https://cdn.example/j1/seg-0.ts', pattern(100, 1));
  w.net.put('https://locked.example/j1/seg-1.ts', pattern(100, 2));
  w.net.fail(/locked\.example/, { network: true, times: 99 });
  await w.engine.start();
  const id = (await w.engine.enqueue(request('j1', 'https://site.example/j1/index.m3u8'))).job.id;
  await w.engine.settled();
  assert.deepEqual(w.net.log.filter((entry) => /cdn\.example/.test(entry.url)).map((entry) => entry.credentials), ['omit']);
  assert.deepEqual([w.job(id).state, w.job(id).reason, w.job(id).detail], ['waiting', 'permission', 'https://locked.example']);
  assert.equal(w.net.count(/locked\.example/), 1, 'not retried: more tries would not help');
});

test('a job cut off while its file was being put together finishes from the staged parts alone', async () => {
  const area = fakeStorageArea();
  const root = fakeDirectory();
  const net = fakeNet();
  const media = hls(net, 'j1', 5);
  let entered;
  const inAssembly = new Promise((resolve) => { entered = resolve; });
  const before = await world({ area, root, net, assemble: async () => { entered(); await new Promise(() => {}); } });
  await before.engine.start();
  const id = (await before.engine.enqueue(request('j1', media.url))).job.id;
  await inAssembly;
  before.engine.stop();
  net.clear();
  net.files.clear();
  const after = await world({ area, root, net });
  await after.engine.start();
  await after.engine.settled();
  assert.equal(after.job(id).receipt.sha, media.expected);
  assert.deepEqual(net.log, [], 'no request was needed');
});

test('only one file is put together at a time', async () => {
  let running = 0;
  let most = 0;
  const w = await world({ assemble: async (input) => { running += 1; most = Math.max(most, running); await tick(15); running -= 1; return concatenate(input); } });
  const a = hls(w.net, 'j1', 2);
  const b = hls(w.net, 'j2', 2);
  await w.engine.start();
  await w.engine.enqueue(request('j1', a.url));
  await w.engine.enqueue(request('j2', b.url));
  await w.engine.settled();
  assert.deepEqual([most, w.jobs.list().map((job) => job.state)], [1, ['completed', 'completed']]);
});

test('commands are taken only from the extension\'s own pages', async () => {
  const w = await world();
  const media = hls(w.net, 'j1', 2);
  const gate = w.net.gate(/seg/);
  await w.engine.start();
  const id = (await w.engine.enqueue(request('j1', media.url))).job.id;
  const own = { id: 'ext-id', url: 'chrome-extension://ext-id/panel.html' };
  const accepts = (message, sender) => w.engine.handleMessage(message, sender, { extensionId: 'ext-id', origin: 'chrome-extension://ext-id/' });
  for (const sender of [{ id: 'ext-id', url: 'https://site.example/watch', tab: { id: 3 } }, { id: 'other', url: 'chrome-extension://other/x.html' }, { id: 'ext-id' }, undefined]) {
    assert.equal(await accepts({ type: 'job-command', id, command: 'cancel' }, sender), null, JSON.stringify(sender ?? null));
  }
  assert.equal(w.state(id) === 'canceled', false);
  assert.equal(await accepts({ type: 'job-command', id, command: 'explode' }, own).then((r) => r.ok), false);
  assert.equal(await accepts({ type: 'something-else' }, own), null);
  assert.deepEqual(await accepts({ type: 'job-command', id, command: 'pause' }, own), { ok: true });
  assert.equal(w.state(id), 'paused');
  const queued = await accepts({ type: 'job-enqueue', request: request('j9', media.url) }, own);
  assert.equal(queued.ok, true);
  assert.equal(queued.existing, false);
  gate.release();
  w.engine.stop();
});

test('a job waiting for its source page can be pointed at the page\'s new document, and at nothing else', async () => {
  const seen = [];
  const net = fakeNet();
  const w = await world({ net, contexts: (job) => { seen.push([job.candidate.tabId, job.candidate.documentId]); return [{ name: 'extension', fetch: net.fetch }]; } });
  const media = hls(w.net, 'j1', 3);
  w.net.fail(/\/j1\/seg-1\.ts$/, { status: 403 });
  await w.engine.start();
  const id = (await w.engine.enqueue(request('j1', media.url, { candidate: { tabId: 4, documentId: 'OLD' } }))).job.id;
  await w.engine.settled();
  assert.equal(w.state(id), 'waiting');
  await assert.rejects(() => w.engine.resupply(id, { tabId: 9, documentId: 'NEW', url: 'https://evil.example/x.m3u8', frameUrl: 'https://evil.example/' }), /Invalid/);
  await assert.rejects(() => w.engine.resupply(id, { tabId: 'x', documentId: 'NEW' }), /Invalid/);
  await w.engine.resupply(id, { tabId: 9, documentId: 'NEW' });
  assert.deepEqual([w.job(id).candidate.url, w.job(id).candidate.frameUrl, w.job(id).candidate.tabId], [media.url, PAGE, 9]);
  await w.engine.command(id, 'retry');
  await w.engine.settled();
  assert.equal(w.job(id).receipt.sha, media.expected);
  assert.deepEqual(seen, [[4, 'OLD'], [9, 'NEW']]);
  const gate = w.net.gate(/seg/);
  const busy = (await w.engine.enqueue(request('j2', hls(w.net, 'j2', 2).url))).job.id;
  await until(() => w.state(busy) === 'downloading', 'the second to run');
  await assert.rejects(() => w.engine.resupply(busy, { tabId: 1, documentId: 'D' }), /running/);
  gate.release();
  await w.engine.settled();
});

test('a file that cannot be put together fails with the assembler\'s reason; no room for it waits; the parts are kept either way', async () => {
  const failure = (kind, detail = null) => Object.assign(new Error(kind), { assembly: true, kind, detail });
  let mode = 'unsupported-codec';
  const w = await world({ assemble: async (input) => { if (mode) throw failure(mode, mode === 'unsupported-codec' ? 'video: not readable' : null); return concatenate(input); } });
  const media = hls(w.net, 'j1', 3);
  await w.engine.start();
  const id = (await w.engine.enqueue(request('j1', media.url))).job.id;
  await w.engine.settled();
  assert.deepEqual([w.job(id).state, w.job(id).reason, w.job(id).detail], ['failed', 'assembly', 'unsupported-codec']);
  assert.equal((await (await openStage(w.root, id)).reconcile()).kept, 3);
  mode = 'quota';
  w.net.clear();
  await w.engine.command(id, 'retry');
  await w.engine.settled();
  assert.deepEqual([w.job(id).state, w.job(id).reason, w.job(id).detail], ['waiting', 'quota', 'convert'], 'out of room while converting, said as such');
  mode = null;
  await w.engine.command(id, 'retry');
  await w.engine.settled();
  assert.equal(w.job(id).receipt.sha, media.expected);
  assert.equal(w.net.count(/seg-\d/), 0, 'trying again to put the file together fetched nothing');
});

test('a download asked for as sound only is named as an audio file', async () => {
  const w = await world();
  const media = hls(w.net, 'j1', 2);
  const gate = w.net.gate(/seg/);
  await w.engine.start();
  const { job } = await w.engine.enqueue(request('j1', media.url, { candidate: { audioOnly: true } }));
  assert.equal(job.fileName, 'Video j1.m4a');
  gate.release();
  await w.engine.settled();
});

test('a save that fails makes the job wait for what is missing — permission, room, or the place itself — and trying again fetches nothing', async () => {
  const failure = (kind, detail) => Object.assign(new Error(kind), { destination: true, kind, detail });
  const steps = [failure('permission', 'folder'), failure('quota', 'disk'), failure('target', 'unavailable'), null];
  const seen = [];
  const area = fakeStorageArea();
  const root = fakeDirectory();
  const net = fakeNet();
  const jobs = await openJobStore(area);
  const engine = createEngine({ jobs, root, contextsFor: () => [{ name: 'extension', fetch: net.fetch }], assemble: concatenate, now: () => Date.now(), newId: () => 'job1', backends: ['test'],
    deliver: async ({ job, artifact, stage }) => { seen.push(typeof stage?.getNote); const next = steps.shift(); if (next) throw next; return { backend: 'test', name: job.fileName, bytes: artifact.bytes, sha: artifact.sha }; } });
  const media = hls(net, 'j1', 3);
  await engine.start();
  await engine.enqueue(request('j1', media.url));
  const outcomes = [];
  for (let round = 0; round < 4; round += 1) {
    await engine.settled();
    const job = jobs.get('job1');
    outcomes.push([job.state, job.reason, job.detail]);
    if (job.state === 'waiting') await engine.command('job1', 'retry');
  }
  assert.deepEqual(outcomes, [['waiting', 'permission', 'folder'], ['waiting', 'quota', 'disk'], ['waiting', 'target', 'unavailable'], ['completed', null, null]]);
  assert.deepEqual(seen, ['function', 'function', 'function', 'function'], 'the save is given the stage, to note its attempt');
  assert.equal(net.count(/seg-\d/), 3, 'each part was fetched once in all');
  assert.equal(jobs.get('job1').receipt.sha, media.expected);
});

test('a download request names one of the two destinations, cleaned; a path or an unknown kind is refused', async () => {
  const area = fakeStorageArea();
  const jobs = await openJobStore(area);
  const net = fakeNet();
  const engine = createEngine({ jobs, root: fakeDirectory(), contextsFor: () => [{ name: 'extension', fetch: net.fetch }], assemble: concatenate, deliver: async () => { throw new Error('unused'); } });
  const media = hls(net, 'j1', 1);
  const gate = net.gate(/./);
  await engine.start();
  const asked = (destination) => engine.enqueue({ ...request('j1', media.url), destination });
  await assert.rejects(() => asked({ backend: 'downloads', folder: '../../etc' }), /Invalid/);
  await assert.rejects(() => asked({ backend: 'opfs' }), /Invalid/);
  await assert.rejects(() => asked({ backend: 'directory' }), /Invalid/);
  const { job } = await asked({ backend: 'downloads', folder: ' Videos\\Talks ', path: '/Users/someone' });
  assert.deepEqual(job.destination, { backend: 'downloads', folder: 'Videos/Talks' });
  gate.release();
  engine.stop();
});

test('queued downloads can be moved up and down; the order decides which starts next, and nothing else can be moved', async () => {
  const w = await world({ limits: { maxActiveJobs: 1 } });
  const media = ['j1', 'j2', 'j3', 'j4'].map((tag) => hls(w.net, tag, 2));
  const gate = w.net.gate(/j1\/seg-0/);
  await w.engine.start();
  for (const [index, tag] of ['j1', 'j2', 'j3', 'j4'].entries()) await w.engine.enqueue(request(tag, media[index].url));
  await until(() => w.state('job1') === 'downloading', 'the first to run');
  const queued = () => w.jobs.list().filter((job) => job.state === 'queued').map((job) => job.id);
  assert.deepEqual(queued(), ['job2', 'job3', 'job4']);
  await w.engine.command('job4', 'move-up');
  assert.deepEqual(queued(), ['job2', 'job4', 'job3']);
  await w.engine.command('job4', 'move-up');
  assert.deepEqual(queued(), ['job4', 'job2', 'job3']);
  await w.engine.command('job4', 'move-up'); // already first among the queued: stays
  assert.deepEqual(queued(), ['job4', 'job2', 'job3']);
  await w.engine.command('job4', 'move-down');
  await w.engine.command('job3', 'move-down'); // already last: stays
  assert.deepEqual(queued(), ['job2', 'job4', 'job3']);
  await assert.rejects(() => w.engine.command('job1', 'move-up'), /Cannot move/, 'a running download has no place in the queue to change');
  await assert.rejects(() => w.engine.command('nope', 'move-up'), /No such job/);
  gate.release();
  await w.engine.settled();
  const finished = w.jobs.list().sort((a, b) => a.finishedAt - b.finishedAt).map((job) => job.id);
  assert.deepEqual(finished, ['job1', 'job2', 'job4', 'job3'], 'they ran in the order they were left in');
});

test('progress names the parts that are on disk, counts those kept from an earlier run, and follows the conversion', async () => {
  const seen = [];
  const converting = async (args) => { args.onProgress(0.25); args.onProgress(0.75); return concatenate(args); };
  const w = await world({ onProgress: (id, report) => seen.push(structuredClone(report)), assemble: converting });
  const media = hls(w.net, 'j1', 8);
  const gate = w.net.gate(/\/j1\/seg-[3-7]\.ts$/);
  await w.engine.start();
  const id = (await w.engine.enqueue(request('j1', media.url))).job.id;
  await until(() => gate.waiting() === 3 && seen.at(-1)?.units.done === 3, 'three parts to be done and three held');
  assert.deepEqual(seen.at(-1).parts, [0, 1, 2]);
  assert.equal(seen.at(-1).kept, 0, 'nothing was there before the first run');
  assert.equal(seen.at(-1).phase, 'downloading');
  assert.deepEqual(w.engine.progress(id).parts, [0, 1, 2], 'a page that opens later can ask');
  await w.engine.command(id, 'pause');
  gate.release();
  seen.length = 0;
  await w.engine.command(id, 'resume');
  await w.engine.settled();
  assert.deepEqual([seen[0].parts, seen[0].kept, seen[0].units], [[0, 1, 2], 3, { done: 3, total: 8 }], 'the second run starts from what was kept');
  const last = seen.filter((report) => report.phase === 'downloading').at(-1);
  assert.deepEqual([last.parts, last.kept], [[0, 1, 2, 3, 4, 5, 6, 7], 3]);
  assert.ok(last.bytes === media.bytes, 'every byte is counted once');
  assert.deepEqual(seen.filter((report) => report.phase === 'assembly').map((report) => report.convert), [null, 0.25, 0.75]);
  assert.equal(seen.at(-1).phase, 'delivery');
  assert.equal(w.engine.progress(id), null, 'nothing is reported for a job that is not running');
});

test('a stream with separate picture and sound numbers its parts in one row, picture first', async () => {
  const seen = [];
  const w = await world({ onProgress: (id, report) => seen.push(structuredClone(report)) });
  const base = 'https://site.example/av/';
  const list = (name, count) => `#EXTM3U\n#EXT-X-TARGETDURATION:4\n${Array.from({ length: count }, (_, i) => `#EXTINF:4,\n${name}-${i}.ts\n`).join('')}#EXT-X-ENDLIST\n`;
  w.net.put(`${base}master.m3u8`, '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="en",DEFAULT=YES,URI="audio.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1.42e01e,mp4a.40.2",AUDIO="a"\nvideo.m3u8\n');
  w.net.put(`${base}video.m3u8`, list('v', 3));
  w.net.put(`${base}audio.m3u8`, list('a', 2));
  for (let i = 0; i < 3; i += 1) w.net.put(`${base}v-${i}.ts`, pattern(900, i));
  for (let i = 0; i < 2; i += 1) w.net.put(`${base}a-${i}.ts`, pattern(300, 9 + i));
  await w.engine.start();
  await w.engine.enqueue(request('av', `${base}master.m3u8`));
  await w.engine.settled();
  const last = seen.filter((report) => report.phase === 'downloading').at(-1);
  assert.deepEqual([last.units, last.parts], [{ done: 5, total: 5 }, [0, 1, 2, 3, 4]]);
});

test('the size estimated before the download was asked for is kept with the job, cleaned', async () => {
  const w = await world();
  const a = hls(w.net, 'j1', 2);
  const b = hls(w.net, 'j2', 2);
  const first = (await w.engine.enqueue(request('j1', a.url, { estimate: { bytes: 5000, low: 4000, high: 6000, note: '<b>' } }))).job;
  const second = (await w.engine.enqueue(request('j2', b.url, { estimate: { bytes: 'huge' } }))).job;
  assert.deepEqual([first.estimate, second.estimate], [{ bytes: 5000, low: 4000, high: 6000 }, null]);
  assert.deepEqual(w.job(first.id).estimate, { bytes: 5000, low: 4000, high: 6000 });
});

// --- a fresh source for a waiting download (RESUME-02, IDENTITY-01, LEASE-01..03; E13, E14, E15, E23) ---

const why = (w, id) => [w.job(id).state, w.job(id).reason, w.job(id).detail];
const fresh = (url, extra = {}) => ({ url, kind: 'hls', frameUrl: PAGE, evidence: 'observed', tabId: 9, documentId: 'NEW', ...extra });

for (const [where, oldTag, newTag, newHost] of [
  ['in the directory directly above the parts', 'j1/sigAAA', 'j1/sigBBB', undefined],
  ['at the head of the path', 'sigAAA/j1', 'sigBBB/j1', undefined],
  ['in the host name', 'j1', 'j1', 'https://e2.site.example'],
]) {
  test(`a download waiting for its source continues from a fresh address of the same video, signature ${where}: only what is missing is fetched`, async () => {
    const w = await world();
    const old = hls(w.net, oldTag, 8);
    const now = hls(w.net, newTag, 8, newHost ? { host: newHost } : {});
    for (let n = 0; n < 12; n += 1) w.net.fail(new RegExp(`^${old.base.replace(/[.]/g, '\\.')}seg-[3-7]\\.ts$`), { status: 403 });
    await w.engine.start();
    const id = (await w.engine.enqueue(request('j1', old.url, { candidate: { tabId: 4, documentId: 'OLD' } }))).job.id;
    await w.engine.settled();
    assert.deepEqual(why(w, id), ['waiting', 'source', 'access-denied']);
    const kept = (await (await openStage(w.root, id)).reconcile()).kept;
    assert.ok(kept >= 3 && kept < 8, `some parts are on disk: ${kept}`);
    w.net.clear();
    await w.engine.offer(id, fresh(now.url));
    await w.engine.settled();
    assert.deepEqual(why(w, id), ['completed', null, null]);
    assert.equal(w.job(id).receipt.sha, old.expected, 'the file is whole and in order');
    assert.deepEqual([w.job(id).candidate.url, w.job(id).candidate.tabId, w.job(id).candidate.documentId], [now.url, 9, 'NEW'], 'the job now names the fresh source and the page that showed it');
    const from = (base, i) => w.net.count(new RegExp(`^${base.replace(/[.]/g, '\\.')}seg-${i}\\.ts$`));
    assert.equal(w.net.log.filter((entry) => entry.url.startsWith(old.base)).length, 0, 'the dead address is not asked again');
    let again = 0;
    for (let i = 0; i < 8; i += 1) again += from(now.base, i);
    assert.equal(again, 8 - kept + 2, 'the missing parts, and the latest and the earliest kept part fetched once more to prove it is the same video');
  });
}

test('a fresh address that is another video, or the same video cut differently, is not attached: the job goes on waiting and nothing staged is touched', async () => {
  const w = await world();
  const old = hls(w.net, 'j1/sigA', 6);
  const other = hls(w.net, 'j1/sigB', 6, { seed: 40 });
  const shorter = hls(w.net, 'j1/sigC', 5);
  const right = hls(w.net, 'j1/sigD', 6);
  for (let n = 0; n < 12; n += 1) w.net.fail(/\/j1\/sigA\/seg-[2-5]\.ts$/, { status: 403 });
  await w.engine.start();
  const id = (await w.engine.enqueue(request('j1', old.url))).job.id;
  await w.engine.settled();
  const staged = async () => { const stage = await openStage(w.root, id); await stage.reconcile(); return JSON.stringify([stage.committed(), stage.bytes(), stage.meta().planKey]); };
  const before = await staged();
  await w.engine.offer(id, fresh(other.url));
  await w.engine.settled();
  assert.deepEqual(why(w, id), ['waiting', 'source', 'not-same-video'], 'same layout, other bytes');
  assert.equal(w.job(id).candidate.url, old.url, 'the job still names its own source');
  assert.equal(w.job(id).offer ?? null, null);
  assert.equal(await staged(), before);
  await w.engine.offer(id, fresh(shorter.url));
  await w.engine.settled();
  assert.deepEqual(why(w, id), ['waiting', 'source', 'not-same-video'], 'another layout');
  assert.equal(await staged(), before);
  // What may be offered at all: the same kind of source, a web address, to a job that is waiting for one.
  await assert.rejects(() => w.engine.offer(id, fresh(right.url, { kind: 'dash' })), /Invalid/);
  await assert.rejects(() => w.engine.offer(id, fresh('file:///etc/passwd')), /Invalid/);
  await assert.rejects(() => w.engine.offer(id, { ...fresh(right.url), tabId: 'x' }), /Invalid/);
  await assert.rejects(() => w.engine.offer('nope', fresh(right.url)), /No such job/);
  await w.engine.offer(id, fresh(right.url));
  await w.engine.settled();
  assert.deepEqual([w.job(id).state, w.job(id).receipt.sha], ['completed', old.expected], 'the right one is still accepted afterwards');
  const done = (await w.engine.enqueue(request('j2', hls(w.net, 'j2', 2).url))).job.id;
  await w.engine.settled();
  await assert.rejects(() => w.engine.offer(done, fresh(right.url)), /not waiting/);
});

test('a stated deadline is checked when the download starts: past it no request is sent on the dead source; a page is asked only by a download that has saved parts to prove the answer with', async () => {
  const asked = [];
  const net = fakeNet();
  const renewed = hls(net, 'half/sigNEW', 6);
  const w = await world({ net, limits: { maxActiveJobs: 1 }, refresh: async (job) => { asked.push(job.id); return fresh(renewed.url); } });
  const blocker = hls(w.net, 'first', 3);
  const gate = w.net.gate(/\/first\/seg-/);
  const dead = hls(w.net, 'late/sigOLD', 4);
  const open = hls(w.net, 'open', 3);
  await w.engine.start();
  const first = (await w.engine.enqueue(request('first', blocker.url))).job.id;
  await until(() => w.state(first) === 'downloading', 'the first to start');
  const deadline = w.time() + 600000;
  const alone = (await w.engine.enqueue(request('alone', dead.url, { candidate: { expiresAt: deadline, expiryAuthority: 'adapter' } }))).job.id;
  const paged = (await w.engine.enqueue(request('with-page', dead.url, { videoKey: 'v2', candidate: { expiresAt: deadline, expiryAuthority: 'adapter', tabId: 4, documentId: 'DOC' } }))).job.id;
  const guessed = (await w.engine.enqueue(request('guessed', open.url, { candidate: { expiresAt: deadline, expiryAuthority: 'url' } }))).job.id;
  assert.deepEqual([w.job(alone).candidate.lease.expiresAt, w.job(alone).candidate.lease.provider, w.job(paged).candidate.lease.provider, w.job(guessed).candidate.lease.expiresAt], [deadline, null, 'page', null]);
  // The queue holds them past the deadline.
  w.advance(3600000);
  w.net.clear();
  gate.release();
  await w.engine.settled();
  assert.deepEqual(why(w, alone), ['waiting', 'source', 'expired']);
  assert.deepEqual(why(w, paged), ['waiting', 'source', 'expired'], 'nothing saved yet: whatever the page showed could not be told from another video');
  assert.equal(w.net.log.filter((entry) => entry.url.startsWith(dead.base)).length, 0, 'nothing was asked of the dead address');
  assert.deepEqual(asked, [], 'and the page was not asked');
  assert.equal(w.state(guessed), 'completed', 'a deadline nobody with standing stated is not a deadline');

  // A download with saved parts, paused across its deadline: the page is asked first, the answer is proved, and it goes on.
  const half = hls(w.net, 'half/sigOLD', 6);
  const hold = w.net.gate(/\/half\/sigOLD\/seg-[3-5]\.ts$/);
  const soon = w.time() + 600000;
  const id = (await w.engine.enqueue(request('half', half.url, { videoKey: 'v3', candidate: { expiresAt: soon, expiryAuthority: 'manifest', tabId: 4, documentId: 'DOC' } }))).job.id;
  await until(async () => w.state(id) === 'downloading' && (w.engine.progress(id)?.units.done ?? 0) >= 3, 'three parts');
  await w.engine.command(id, 'pause');
  hold.release();
  await w.engine.settled();
  w.advance(3600000);
  w.net.clear();
  await w.engine.command(id, 'resume');
  await w.engine.settled();
  assert.deepEqual([w.job(id).state, w.job(id).receipt.sha, w.job(id).candidate.url], ['completed', half.expected, renewed.url]);
  assert.deepEqual(asked, [id], 'asked once, before any request');
  assert.equal(w.net.log.filter((entry) => entry.url.startsWith(half.base)).length, 0, 'the expired address was not tried first');
  assert.equal(w.job(id).candidate.lease.expiresAt, null, 'the fresh source came without a stated deadline, so none is kept');
});

test('refused in the middle with a page to ask: a fresh source is fetched and the download goes on by itself; asking is bounded, and a page with nothing new leaves the job waiting', async () => {
  const asked = [];
  let answer = null;
  const w = await world({ refresh: async (job) => { asked.push(job.id); return typeof answer === 'function' ? answer() : answer; } });
  const old = hls(w.net, 'm/sig1', 8);
  const next = hls(w.net, 'm/sig2', 8);
  for (let n = 0; n < 12; n += 1) w.net.fail(/\/m\/sig1\/seg-[4-7]\.ts$/, { status: 403 });
  answer = fresh(next.url);
  await w.engine.start();
  const id = (await w.engine.enqueue(request('m', old.url, { candidate: { tabId: 4, documentId: 'DOC' } }))).job.id;
  await w.engine.settled();
  assert.deepEqual([w.job(id).state, w.job(id).receipt.sha], ['completed', old.expected]);
  assert.ok(w.history[id].includes('waiting'), 'it did stop for its source in between');
  assert.equal(asked.length, 1);

  // A page that keeps handing out an address that is refused too: asked a bounded number of times, then left to the user.
  asked.length = 0;
  const deadA = hls(w.net, 'n/sig1', 6);
  const deadB = hls(w.net, 'n/sig2', 6);
  for (let n = 0; n < 60; n += 1) { w.net.fail(/\/n\/sig1\/seg-[3-5]\.ts$/, { status: 403 }); w.net.fail(/\/n\/sig2\/seg-[3-5]\.ts$/, { status: 403 }); }
  let turn = 0;
  answer = () => fresh((turn += 1) % 2 ? deadB.url : deadA.url);
  const stuck = (await w.engine.enqueue(request('n', deadA.url, { candidate: { tabId: 4, documentId: 'DOC' } }))).job.id;
  await w.engine.settled();
  assert.deepEqual(why(w, stuck), ['waiting', 'source', 'access-denied']);
  assert.equal(asked.length, 2, 'asked twice by itself, not for ever');

  // A page that has nothing, or fails: waiting, with the work kept. Trying by hand asks again.
  asked.length = 0;
  answer = () => { throw new Error('tab closed'); };
  const none = hls(w.net, 'o/sig1', 4);
  for (let n = 0; n < 12; n += 1) w.net.fail(/\/o\/sig1\/seg-[2-3]\.ts$/, { status: 403 });
  const quiet = (await w.engine.enqueue(request('o', none.url, { candidate: { tabId: 4, documentId: 'DOC' } }))).job.id;
  await w.engine.settled();
  assert.deepEqual(why(w, quiet), ['waiting', 'source', 'access-denied']);
  assert.equal(asked.length, 1);
  assert.ok((await (await openStage(w.root, quiet)).reconcile()).kept >= 2);
  // No page behind the job: nobody is asked.
  asked.length = 0;
  const bare = hls(w.net, 'p/sig1', 4);
  for (let n = 0; n < 12; n += 1) w.net.fail(/\/p\/sig1\/seg-[2-3]\.ts$/, { status: 403 });
  const lonely = (await w.engine.enqueue(request('p', bare.url))).job.id;
  await w.engine.settled();
  assert.deepEqual([why(w, lonely), asked.length], [['waiting', 'source', 'access-denied'], 0]);
});

test('with nothing saved there is nothing to compare: no source is attached, nothing is asked of it, and the row says to add the video again', async () => {
  const asked = [];
  const w = await world({ refresh: async (job) => { asked.push(job.id); return fresh('https://site.example/u/sig2/index.m3u8'); } });
  const old = hls(w.net, 'u/sig1', 5);
  const same = hls(w.net, 'u/sig2', 5);
  // Refused from the first part on: the job has its layout but not one saved part.
  for (let n = 0; n < 20; n += 1) w.net.fail(/\/u\/sig1\/seg-\d\.ts$/, { status: 403 });
  await w.engine.start();
  const id = (await w.engine.enqueue(request('u', old.url, { candidate: { tabId: 4, documentId: 'DOC' } }))).job.id;
  await w.engine.settled();
  assert.deepEqual([why(w, id), w.job(id).phase], [['waiting', 'source', 'access-denied'], 'downloading']);
  assert.equal((await (await openStage(w.root, id)).reconcile()).kept, 0);
  assert.deepEqual(asked, [], 'the page is not asked by itself for a job that could not check the answer');
  // The same layout proves nothing: another video cut the same way has it too. Not one or several, however they are described.
  for (const offer of [fresh(same.url), fresh(same.url, { place: true }), [fresh(same.url), fresh(old.url)]]) {
    w.net.clear();
    await w.engine.offer(id, offer);
    await w.engine.settled();
    assert.deepEqual(why(w, id), ['waiting', 'source', 'nothing-saved']);
    assert.equal(w.net.log.length, 0, 'the offered address is not even read');
    assert.equal(w.job(id).candidate.url, old.url);
  }

  // The same holds for a job that never got as far as reading its playlist.
  const gone = hls(w.net, 'v/sig1', 3);
  const back = hls(w.net, 'v/sig2', 3);
  w.net.fail(/\/v\/sig1\/index\.m3u8$/, { status: 403 });
  const early = (await w.engine.enqueue(request('v', gone.url))).job.id;
  await w.engine.settled();
  assert.deepEqual([why(w, early), w.job(early).phase], [['waiting', 'source', 'access-denied'], 'resolving']);
  await w.engine.offer(early, fresh(back.url));
  await w.engine.settled();
  assert.deepEqual([why(w, early), w.job(early).candidate.url], [['waiting', 'source', 'nothing-saved'], gone.url]);
});

// A stream with an init segment: unit 0 is the init, shared by every video encoded the same way.
function fmp4(net, tag, count, { seed = 1, initSeed = 500 } = {}) {
  const base = `https://site.example/${tag}/`;
  const init = pattern(700, initSeed);
  const parts = Array.from({ length: count }, (_, i) => pattern(2500 + i, seed + i));
  net.put(`${base}index.m3u8`, `#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-TARGETDURATION:4\n#EXT-X-MAP:URI="init.mp4"\n${parts.map((_, i) => `#EXTINF:4,\nseg-${i}.m4s\n`).join('')}#EXT-X-ENDLIST\n`);
  net.put(`${base}init.mp4`, init);
  parts.forEach((bytes, i) => net.put(`${base}seg-${i}.m4s`, bytes));
  return { url: `${base}index.m3u8`, base, expected: sha(Buffer.concat([init, ...parts])) };
}

test('an init segment shared by two videos proves nothing: with only the init saved no source is attached, and with media saved the media decides', async () => {
  const w = await world();
  const old = fmp4(w.net, 'f/sig1', 6);
  const twin = fmp4(w.net, 'f/sig2', 6, { seed: 90 }); // the same init and layout, other pictures
  const same = fmp4(w.net, 'f/sig3', 6);
  for (let n = 0; n < 20; n += 1) w.net.fail(/\/f\/sig1\/seg-\d\.m4s$/, { status: 403 });
  await w.engine.start();
  const id = (await w.engine.enqueue(request('f', old.url))).job.id;
  await w.engine.settled();
  assert.deepEqual(why(w, id), ['waiting', 'source', 'access-denied']);
  const stage = await openStage(w.root, id);
  await stage.reconcile();
  assert.deepEqual(stage.committed(), { 0: [0] }, 'only the init segment is on disk');
  w.net.clear();
  await w.engine.offer(id, fresh(twin.url));
  await w.engine.settled();
  assert.deepEqual([why(w, id), w.net.log.length, w.job(id).candidate.url], [['waiting', 'source', 'nothing-saved'], 0, old.url]);

  // The same pair with some media saved: the twin is refused on its media, the real one continues.
  const half = fmp4(w.net, 'g/sig1', 6);
  const other = fmp4(w.net, 'g/sig2', 6, { seed: 90 });
  const right = fmp4(w.net, 'g/sig3', 6);
  for (let n = 0; n < 20; n += 1) w.net.fail(/\/g\/sig1\/seg-[3-5]\.m4s$/, { status: 403 });
  const second = (await w.engine.enqueue(request('g', half.url))).job.id;
  await w.engine.settled();
  assert.deepEqual(why(w, second), ['waiting', 'source', 'access-denied']);
  await w.engine.offer(second, fresh(other.url));
  await w.engine.settled();
  assert.deepEqual([why(w, second), w.job(second).candidate.url], [['waiting', 'source', 'not-same-video'], half.url]);
  w.net.clear();
  await w.engine.offer(second, fresh(right.url));
  await w.engine.settled();
  assert.deepEqual([w.job(second).state, w.job(second).receipt.sha], ['completed', half.expected]);
  assert.equal(w.net.count(/\/g\/sig3\/init\.mp4$/), 0, 'the init is neither proof nor missing, so it is not fetched again');
  assert.ok(same.url);
});

test('two videos that open with the same parts are told apart by the latest saved part', async () => {
  const w = await world();
  const old = hls(w.net, 'i/sig1', 8);
  // Another video with the same first two parts (a shared opening) and other parts after it.
  const series = hls(w.net, 'i/sig2', 8, { seed: 200 });
  for (const n of [0, 1]) w.net.put(`${series.base}seg-${n}.ts`, pattern(2500 + n, 1 + n));
  const right = hls(w.net, 'i/sig3', 8);
  for (let n = 0; n < 20; n += 1) w.net.fail(/\/i\/sig1\/seg-[4-7]\.ts$/, { status: 403 });
  await w.engine.start();
  const id = (await w.engine.enqueue(request('i', old.url))).job.id;
  await w.engine.settled();
  assert.deepEqual(why(w, id), ['waiting', 'source', 'access-denied']);
  assert.ok((await (await openStage(w.root, id)).reconcile()).kept >= 3);
  await w.engine.offer(id, fresh(series.url));
  await w.engine.settled();
  assert.deepEqual([why(w, id), w.job(id).candidate.url], [['waiting', 'source', 'not-same-video'], old.url]);
  await w.engine.offer(id, fresh(right.url));
  await w.engine.settled();
  assert.deepEqual([w.job(id).state, w.job(id).receipt.sha], ['completed', old.expected]);
});

// --- room for the download (task 5.2; E17's "disk full" before it happens) ---

test('a file known to be larger than the free room is not started: no part is fetched, and it goes on once there is room', async () => {
  let free = 4000;
  const w = await world({ limits: { rangeBytes: 1000 }, space: async () => free });
  const data = pattern(10500, 3);
  w.net.put('https://site.example/big/clip.mp4', data);
  await w.engine.start();
  const id = (await w.engine.enqueue(request('big', 'https://site.example/big/clip.mp4', { candidate: { kind: 'file' } }))).job.id;
  await w.engine.settled();
  assert.deepEqual(why(w, id), ['waiting', 'quota', 'space']);
  assert.deepEqual(w.net.log.map((entry) => entry.range), ['bytes=0-0'], 'only the question of how large it is was asked');
  assert.equal((await (await openStage(w.root, id)).reconcile()).kept, 0);
  free = 50000;
  await w.engine.command(id, 'retry');
  await w.engine.settled();
  assert.deepEqual([w.job(id).state, w.job(id).receipt.sha], ['completed', sha(data)]);
});

test('room is judged on what is still missing, and only when the size is known: a stream of unknown size, an unknown amount of room, or a failing answer do not hold a download back', async () => {
  let free = 20000;
  let fails = false;
  const w = await world({ limits: { rangeBytes: 1000 }, space: async () => { if (fails) throw new Error('no estimate'); return free; } });
  const data = pattern(10500, 3);
  w.net.put('https://site.example/part/clip.mp4', data);
  let blocked = true;
  w.net.fail(/\/part\/clip\.mp4$/, { status: 404, times: 9999, when: (entry) => blocked && Number(/bytes=(\d+)/.exec(entry.range ?? '')?.[1] ?? 0) >= 6000 });
  await w.engine.start();
  const id = (await w.engine.enqueue(request('part', 'https://site.example/part/clip.mp4', { candidate: { kind: 'file' } }))).job.id;
  await w.engine.settled();
  assert.deepEqual([w.job(id).state, w.job(id).reason], ['waiting', 'source']);
  blocked = false;
  const kept = (await (await openStage(w.root, id)).reconcile()).kept;
  assert.ok(kept >= 5, `six thousand bytes are saved: ${kept} parts`);
  // 4,500 bytes are missing. 3,000 free is not enough; 5,000 is, although the whole file is 10,500.
  free = 3000;
  await w.engine.command(id, 'retry');
  await w.engine.settled();
  assert.deepEqual(why(w, id), ['waiting', 'quota', 'space']);
  free = 5000;
  await w.engine.command(id, 'retry');
  await w.engine.settled();
  assert.deepEqual([w.job(id).state, w.job(id).receipt.sha], ['completed', sha(data)]);

  free = 10;
  const stream = hls(w.net, 'unknown-size', 3);
  const live = (await w.engine.enqueue(request('unknown-size', stream.url))).job.id;
  await w.engine.settled();
  assert.equal(w.state(live), 'completed', 'a size nobody stated is not compared with anything');
  free = null;
  w.net.put('https://site.example/n1/clip.mp4', data);
  const unknown = (await w.engine.enqueue(request('n1', 'https://site.example/n1/clip.mp4', { candidate: { kind: 'file' } }))).job.id;
  await w.engine.settled();
  assert.equal(w.state(unknown), 'completed');
  fails = true;
  w.net.put('https://site.example/n2/clip.mp4', data);
  const failing = (await w.engine.enqueue(request('n2', 'https://site.example/n2/clip.mp4', { candidate: { kind: 'file' } }))).job.id;
  await w.engine.settled();
  assert.equal(w.state(failing), 'completed');
});

test('a refusal for want of room that reaches the engine unnamed still makes the job wait for room, not fail', async () => {
  // Whatever part of the browser refused, the name of the refusal is enough: the parts stay and trying again is offered.
  let full = true;
  const w = await world({ assemble: async (input) => { if (full) throw new DOMException('The operation failed because it would cause the application to exceed its storage quota.', 'QuotaExceededError'); return concatenate(input); } });
  const media = hls(w.net, 'j1', 3);
  await w.engine.start();
  const id = (await w.engine.enqueue(request('j1', media.url))).job.id;
  await w.engine.settled();
  assert.deepEqual([w.job(id).state, w.job(id).reason, w.job(id).detail], ['waiting', 'quota', null]);
  full = false;
  w.net.clear();
  await w.engine.command(id, 'retry');
  await w.engine.settled();
  assert.equal(w.job(id).state, 'completed');
  assert.equal(w.net.log.filter((entry) => /seg/.test(entry.url)).length <= 2, true, 'the saved parts were used');
});

test('a part the server redirects is asked for once: the job stops saying so, and the other address is never asked', async () => {
  // With the rule that keeps redirects visible (own-requests.mjs) the browser hands the answer over as it came: a 3xx status.
  const w = await world();
  await w.engine.start();
  const media = hls(w.net, 'j1', 4);
  w.net.fail(/\/j1\/seg-2\.ts$/, { status: 302, times: 99 });
  const id = (await w.engine.enqueue(request('j1', media.url))).job.id;
  await w.engine.settled();
  assert.deepEqual([w.job(id).state, w.job(id).reason, w.job(id).detail], ['failed', 'not-allowed', 'redirect']);
  assert.equal(w.net.count(/\/j1\/seg-2\.ts$/), 1, 'not asked again');
  assert.deepEqual(w.delays, []);
});

test('how many downloads run together can be changed while they run: fewer lets the running ones finish, more starts the next at once', async () => {
  const w = await world();
  const media = ['j1', 'j2', 'j3'].map((tag) => hls(w.net, tag, 4));
  const gate = w.net.gate(/seg-\d+\.ts$/);
  w.engine.configure({ maxActiveJobs: 1 });
  await w.engine.start();
  const ids = [];
  for (const [i, item] of media.entries()) ids.push((await w.engine.enqueue(request(`j${i + 1}`, item.url))).job.id);
  await until(() => gate.waiting() === 3, 'the first job to be asking for its parts');
  await tick(20);
  assert.deepEqual(ids.map(w.state), ['downloading', 'queued', 'queued']);
  w.engine.configure({ maxActiveJobs: 3 });
  await until(() => ids.map(w.state).join() === 'downloading,downloading,downloading', 'all three to run');
  w.engine.configure({ maxActiveJobs: 1 });
  await tick(20);
  assert.deepEqual(ids.map(w.state), ['downloading', 'downloading', 'downloading'], 'nothing running is stopped');
  for (const bad of [0, 4, 2.5, '2', null]) assert.throws(() => w.engine.configure({ maxActiveJobs: bad }), /maxActiveJobs/);
  gate.release();
  await w.engine.settled();
  assert.deepEqual(ids.map(w.state), ['completed', 'completed', 'completed']);
});
