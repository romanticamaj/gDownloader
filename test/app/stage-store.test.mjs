import { test } from 'node:test';
import assert from 'node:assert/strict';
import { listStages, openStage, removeStage, stagedProgress } from '../../extension/src/app/stage-store.mjs';
import { fakeDirectory } from '../helpers/fake-opfs.mjs';

const bytes = (n, fill = 1) => new Uint8Array(n).fill(fill);
async function* chunks(...parts) { for (const part of parts) yield part; }
const begin = async (root, id = 'job-1', epoch = 1) => { const stage = await openStage(root, id); await stage.begin({ epoch, planKey: 'plan-a' }); return stage; };
const text = async (file) => new TextDecoder().decode(await file.arrayBuffer());

test('a unit is committed only once it is completely written, and can be read back', async () => {
  const root = fakeDirectory();
  const stage = await begin(root);
  assert.deepEqual(await stage.write({ track: 0, unit: 3, epoch: 1 }, chunks(bytes(1000), bytes(500, 2))), { bytes: 1500 });
  await stage.write({ track: 1, unit: 0, epoch: 1 }, chunks(bytes(10)));
  assert.deepEqual(stage.committed(), { 0: [3], 1: [0] });
  assert.equal(stage.bytes(), 1510);
  const file = await stage.read(0, 3);
  assert.equal(file.size, 1500);
  assert.deepEqual([...new Uint8Array(await file.arrayBuffer()).subarray(998, 1002)], [1, 1, 2, 2]);
  await assert.rejects(() => stage.read(0, 4), /not staged/);
});

test('a write that fails or is cut off leaves nothing behind, and says what kind of failure it was', async () => {
  const root = fakeDirectory({ quota: 1200 });
  const stage = await begin(root);
  async function* broken() { yield bytes(100); throw new Error('connection reset'); }
  await assert.rejects(() => stage.write({ track: 0, unit: 0, epoch: 1 }, broken()), /connection reset/);
  await assert.rejects(() => stage.write({ track: 0, unit: 1, epoch: 1 }, chunks(bytes(100)), { expectedBytes: 150 }), (error) => error.kind === 'truncated');
  await assert.rejects(() => stage.write({ track: 0, unit: 2, epoch: 1 }, chunks(bytes(900), bytes(900))), (error) => error.kind === 'quota');
  assert.deepEqual(stage.committed(), {});
  assert.equal(root.state.openWriters, 0, 'no writer is left open');
  await stage.write({ track: 0, unit: 2, epoch: 1 }, chunks(bytes(900)));
  assert.deepEqual(stage.committed(), { 0: [2] }, 'the store is usable after a failure');
});

test('a writer from an earlier start of the job cannot commit', async () => {
  const root = fakeDirectory();
  const stage = await begin(root);
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  async function* slow() { yield bytes(10); await gate; yield bytes(10); }
  const old = stage.write({ track: 0, unit: 0, epoch: 1 }, slow());
  await stage.begin({ epoch: 2, planKey: 'plan-a' });
  release();
  await assert.rejects(old, (error) => error.kind === 'stale');
  await assert.rejects(() => stage.write({ track: 0, unit: 1, epoch: 1 }, chunks(bytes(10))), (error) => error.kind === 'stale');
  assert.deepEqual(stage.committed(), {});
  await stage.write({ track: 0, unit: 0, epoch: 2 }, chunks(bytes(5)));
  assert.deepEqual(stage.committed(), { 0: [0] });
});

test('after a restart only checkpointed units of the right size are kept; orphans and cut files are removed', async () => {
  const root = fakeDirectory();
  const first = await begin(root);
  for (let unit = 0; unit < 5; unit += 1) await first.write({ track: 0, unit, epoch: 1 }, chunks(bytes(100 + unit)));
  await first.checkpoint();
  // Written and closed, but the page went away before the next checkpoint.
  await first.write({ track: 0, unit: 5, epoch: 1 }, chunks(bytes(100)), { checkpoint: false });
  const dir = await (await (await root.getDirectoryHandle('stage')).getDirectoryHandle('job-1')).getDirectoryHandle('t0');
  await dir.removeEntry('2');           // a part that went missing
  dir.plant('3', bytes(40));            // a part cut short
  dir.plant('9.crswap', bytes(7));      // what an interrupted writer can leave
  const again = await openStage(root, 'job-1');
  const report = await again.reconcile();
  assert.deepEqual(report, { kept: 3, dropped: [[0, 2], [0, 3]], orphans: 3 });
  assert.deepEqual(again.committed(), { 0: [0, 1, 4] });
  assert.deepEqual(dir.names(), ['0', '1', '4'], 'unit 5 (no checkpoint), the cut part and the leftover are gone');
  assert.deepEqual(again.meta(), { epoch: 1, planKey: 'plan-a' });
  const fresh = await openStage(root, 'job-1');
  assert.deepEqual((await fresh.reconcile()).dropped, [], 'reconciling is stable');
});

test('a damaged or foreign checkpoint means nothing is trusted', async () => {
  const root = fakeDirectory();
  const stage = await begin(root);
  await stage.write({ track: 0, unit: 0, epoch: 1 }, chunks(bytes(10)));
  const job = await (await root.getDirectoryHandle('stage')).getDirectoryHandle('job-1');
  job.plant('index.json', new TextEncoder().encode('{"version":1,"units":{"0":{"0":"big"}}'));
  const again = await openStage(root, 'job-1');
  assert.deepEqual(await again.reconcile(), { kept: 0, dropped: [], orphans: 1 });
  assert.deepEqual(again.committed(), {});
  assert.deepEqual(again.meta(), { epoch: 0, planKey: null });
});

test('starting over with a different plan clears what was staged; the same plan keeps it', async () => {
  const root = fakeDirectory();
  const stage = await begin(root);
  await stage.write({ track: 0, unit: 0, epoch: 1 }, chunks(bytes(10)));
  await stage.begin({ epoch: 2, planKey: 'plan-a' });
  assert.deepEqual(stage.committed(), { 0: [0] });
  await stage.begin({ epoch: 3, planKey: 'plan-b' });
  assert.deepEqual(stage.committed(), {});
  assert.equal(stage.bytes(), 0);
  await assert.rejects(() => stage.begin({ epoch: 2, planKey: 'plan-b' }), /epoch/);
});

test('stages are listed and removed by job, and odd names cannot escape the stage folder', async () => {
  const root = fakeDirectory();
  await (await begin(root, 'a')).write({ track: 0, unit: 0, epoch: 1 }, chunks(bytes(10)));
  await begin(root, 'b');
  assert.deepEqual(await listStages(root), ['a', 'b']);
  await removeStage(root, 'a');
  await removeStage(root, 'never-there');
  assert.deepEqual(await listStages(root), ['b']);
  for (const id of ['../x', 'a/b', '', '.', 'x'.repeat(200), 7]) await assert.rejects(() => openStage(root, id), /job id/);
  const stage = await openStage(root, 'b');
  for (const where of [{ track: -1, unit: 0 }, { track: 0, unit: 1.5 }, { track: '0', unit: 0 }, { track: 0, unit: 1e9 }]) {
    await assert.rejects(() => stage.write({ ...where, epoch: 1 }, chunks(bytes(1))), /unit/);
  }
});

test('the checkpoint is written every few units, not after each one', async () => {
  const root = fakeDirectory();
  const stage = await begin(root);
  const job = await (await root.getDirectoryHandle('stage')).getDirectoryHandle('job-1');
  const saved = async () => Object.keys(JSON.parse(await text(await (await job.getFileHandle('index.json')).getFile())).units[0] ?? {}).length;
  for (let unit = 0; unit < 20; unit += 1) await stage.write({ track: 0, unit, epoch: 1 }, chunks(bytes(10)));
  assert.equal(await saved(), 16, 'one checkpoint for the first sixteen');
  await stage.checkpoint();
  assert.equal(await saved(), 20);
});

test('a checkpoint that cannot be written is reported, and the earlier checkpoint stays in force', async () => {
  const root = fakeDirectory();
  const stage = await begin(root);
  await stage.write({ track: 0, unit: 0, epoch: 1 }, chunks(bytes(10)));
  await stage.checkpoint();
  await stage.write({ track: 0, unit: 1, epoch: 1 }, chunks(bytes(10)), { checkpoint: false });
  root.state.failNextClose = true;
  await assert.rejects(() => stage.checkpoint());
  const again = await openStage(root, 'job-1');
  assert.deepEqual((await again.reconcile()), { kept: 1, dropped: [], orphans: 1 });
  await stage.checkpoint();
  assert.equal(root.state.openWriters, 0);
});

test('starting over on request clears the parts even when the plan looks the same', async () => {
  const root = fakeDirectory();
  const stage = await begin(root);
  await stage.write({ track: 0, unit: 0, epoch: 1 }, chunks(bytes(10)));
  await stage.begin({ epoch: 2, planKey: 'plan-a', reset: true });
  assert.deepEqual(stage.committed(), {});
  assert.deepEqual((await (await openStage(root, 'job-1')).reconcile()), { kept: 0, dropped: [], orphans: 0 });
});

test('a small note kept beside the parts survives reopening and reconciling, and goes when the stage is cleared for another plan', async () => {
  const root = fakeDirectory();
  const stage = await begin(root);
  assert.equal(await stage.getNote('layout'), null);
  await stage.putNote('layout', { type: 'hls', tracks: [{ kind: 'muxed', units: 3 }] });
  await stage.write({ track: 0, unit: 0, epoch: 1 }, chunks(bytes(10)));
  await stage.checkpoint();
  const again = await openStage(root, 'job-1');
  assert.deepEqual(await again.reconcile(), { kept: 1, dropped: [], orphans: 0 }, 'the note is not mistaken for a leftover');
  assert.deepEqual(await again.getNote('layout'), { type: 'hls', tracks: [{ kind: 'muxed', units: 3 }] });
  await assert.rejects(() => again.putNote('../x', {}), /note/);
  await assert.rejects(() => again.putNote('big', { text: 'x'.repeat(2 * 1024 * 1024) }), /note/);
  await again.begin({ epoch: 2, planKey: 'plan-b' });
  assert.equal(await again.getNote('layout'), null);
});

test('the sizes of the staged parts are listed in order, for reading them as one file, and a file kept beside them can be read back', async () => {
  const root = fakeDirectory();
  const stage = await begin(root);
  for (const [unit, size] of [[2, 30], [0, 10], [1, 20]]) await stage.write({ track: 0, unit, epoch: 1 }, chunks(bytes(size)));
  await stage.write({ track: 1, unit: 0, epoch: 1 }, chunks(bytes(7)));
  assert.deepEqual(stage.sizes(), { 0: [10, 20, 30], 1: [7] });
  assert.deepEqual(stage.path(), ['stage', 'job-1']);
  await assert.rejects(() => stage.file('out.mp4'), /NotFound|gone/);
  const writable = await (await (await (await root.getDirectoryHandle('stage')).getDirectoryHandle('job-1')).getFileHandle('out.mp4', { create: true })).createWritable();
  await writable.write(bytes(5, 9));
  await writable.close();
  assert.equal((await stage.file('out.mp4')).size, 5);
  await assert.rejects(() => stage.file('../x'), /name/);
  await assert.rejects(() => stage.file('index.json'), /name/);
  // A hole in the middle means the parts are not one file.
  const holed = await begin(root, 'job-2');
  await holed.write({ track: 0, unit: 0, epoch: 1 }, chunks(bytes(4)));
  await holed.write({ track: 0, unit: 2, epoch: 1 }, chunks(bytes(4)));
  assert.throws(() => holed.sizes(), /missing/);
});

test('what a job has on disk can be read without opening it for writing, and without creating anything', async () => {
  const root = fakeDirectory();
  assert.equal(await stagedProgress(root, 'job-1'), null, 'nothing staged');
  assert.deepEqual(await listStages(root), [], 'asking created nothing');
  const stage = await begin(root);
  await stage.putNote('layout', { tracks: [{ kind: 'video', units: 4 }, { kind: 'audio', units: 3 }] });
  await stage.write({ track: 0, unit: 0, epoch: 1 }, chunks(bytes(1000)));
  await stage.write({ track: 0, unit: 2, epoch: 1 }, chunks(bytes(500)));
  await stage.write({ track: 1, unit: 1, epoch: 1 }, chunks(bytes(10)));
  // The answer is the last checkpoint; a job that stops makes one.
  await stage.checkpoint();
  // Parts are numbered in one row across tracks, as the engine reports them.
  assert.deepEqual(await stagedProgress(root, 'job-1'), { units: { done: 3, total: 7 }, parts: [0, 2, 5], bytes: 1510 });
  assert.equal(await stagedProgress(root, '../job-1'), null, 'a name that is not a job id is not looked up');
  // Without the note that says how many parts there are, no row can be drawn: nothing is claimed.
  const bare = await begin(root, 'job-2');
  await bare.write({ track: 0, unit: 0, epoch: 1 }, chunks(bytes(10)));
  await bare.checkpoint();
  assert.equal(await stagedProgress(root, 'job-2'), null);
  // A part numbered beyond what the layout says is not counted.
  const odd = await begin(root, 'job-3');
  await odd.putNote('layout', { tracks: [{ kind: 'video', units: 2 }] });
  await odd.write({ track: 0, unit: 1, epoch: 1 }, chunks(bytes(10)));
  await odd.write({ track: 0, unit: 5, epoch: 1 }, chunks(bytes(10)));
  await odd.checkpoint();
  assert.deepEqual(await stagedProgress(root, 'job-3'), { units: { done: 1, total: 2 }, parts: [1], bytes: 10 });
});

test('no room is said as no room wherever the browser refuses: opening a part, the index of what is saved, and a note', async () => {
  // Measured in Chromium (one browser round in several): the refusal came from a write other than a part's own bytes,
  // was not recognised, and the download ended as an internal fault instead of waiting for room.
  const full = () => { throw new DOMException('The operation failed because it would cause the application to exceed its storage quota.', 'QuotaExceededError'); };
  const root = fakeDirectory();
  const stage = await begin(root);
  root.state.onOpen = (name) => { if (name === '0') full(); };
  await assert.rejects(() => stage.write({ track: 0, unit: 0, epoch: 1 }, chunks(bytes(100))), (error) => error.kind === 'quota');
  assert.deepEqual(stage.committed(), {}, 'and the empty file it asked for is not left behind');
  root.state.onOpen = (name) => { if (name === 'note-layout.json') full(); };
  await assert.rejects(() => stage.putNote('layout', { tracks: [] }), (error) => error.kind === 'quota');
  // The sixteenth part brings a checkpoint with it; the part is on disk, the index could not be written.
  root.state.onOpen = null;
  for (let unit = 0; unit < 15; unit += 1) await stage.write({ track: 0, unit, epoch: 1 }, chunks(bytes(10)));
  root.state.onOpen = (name) => { if (name === 'index.json') full(); };
  await assert.rejects(() => stage.write({ track: 0, unit: 15, epoch: 1 }, chunks(bytes(10))), (error) => error.kind === 'quota');
  await assert.rejects(() => stage.checkpoint(), (error) => error.kind === 'quota');
  // Another kind of failure stays what it was.
  root.state.onOpen = () => { throw new DOMException('gone', 'NotFoundError'); };
  await assert.rejects(() => stage.putNote('layout', {}), (error) => error.name === 'NotFoundError' && !error.kind);
  root.state.onOpen = null;
  await stage.checkpoint();
  assert.equal(root.state.openWriters, 0);
});
