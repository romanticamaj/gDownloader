import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createAssembler } from '../../extension/src/app/assemble.mjs';
import { openStage } from '../../extension/src/app/stage-store.mjs';
import { fakeDirectory } from '../helpers/fake-opfs.mjs';

const bytes = (n, fill) => new Uint8Array(n).fill(fill);
async function* one(part) { yield part; }
const TS = { type: 'hls', duration: 12, tracks: [{ kind: 'muxed', container: 'ts', units: 3, init: false, whole: false, info: {} }] };
const FMP4 = { type: 'hls', duration: 12, tracks: [{ kind: 'muxed', container: 'fmp4', units: 3, init: true, whole: false, info: {} }] };
const FILE = { type: 'file', duration: null, tracks: [{ kind: 'muxed', container: 'webm', units: 3, init: false, whole: false, info: {} }] };
const JOB = { id: 'job-1', candidate: { kind: 'hls' }, details: { height: { value: 720 } } };

async function staged(root, tracks = 1) {
  const stage = await openStage(root, 'job-1');
  await stage.begin({ epoch: 1, planKey: 'p' });
  for (let track = 0; track < tracks; track += 1) for (const [unit, size] of [[0, 100], [1, 250], [2, 40]]) await stage.write({ track, unit, epoch: 1 }, one(bytes(size, unit + 1 + track * 10)));
  return stage;
}
// A worker that behaves as told. `script(worker, message)` runs when the job is posted.
function workers(root, script) {
  const made = [];
  const spawn = () => {
    const worker = { terminated: false, messages: [], onmessage: null, onerror: null,
      postMessage(message) { worker.messages.push(message); queueMicrotask(() => script(worker, message)); },
      terminate() { worker.terminated = true; } };
    made.push(worker);
    return worker;
  };
  const writeOut = async (name, data) => {
    const dir = await (await root.getDirectoryHandle('stage')).getDirectoryHandle('job-1');
    const writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
    await writable.write(data);
    await writable.close();
  };
  return { spawn, made, writeOut };
}
const REPORT = { layout: 'reserve', bytes: 77, tracks: [{ type: 'video', codec: 'avc', duration: 12, packets: 360, dropped: 0, largestBack: 0 }], summary: { duration: 12, corrections: { count: 0, largestSeconds: 0 }, durationMatches: true, tracksAgree: true } };

test('a plain file is handed over as its parts in order, without a worker and without copying', async () => {
  const root = fakeDirectory();
  const stage = await staged(root);
  const w = workers(root, () => { throw new Error('no worker is needed'); });
  const artifact = await createAssembler({ spawn: w.spawn })({ job: { ...JOB, candidate: { kind: 'file' } }, layout: FILE, stage });
  assert.deepEqual([artifact.bytes, artifact.container, artifact.blob.type, w.made.length], [390, 'webm', 'video/webm', 0]);
  const data = new Uint8Array(await artifact.blob.arrayBuffer());
  assert.deepEqual([data[0], data[99], data[100], data[349], data[350], data[389]], [1, 1, 2, 2, 3, 3]);
  assert.deepEqual(artifact.report, { action: 'join', fallbackFrom: null });
});

test('a stream is given to the worker with the sizes of its parts, and the file the worker wrote is the result', async () => {
  const root = fakeDirectory();
  const stage = await staged(root, 2);
  const progress = [];
  const w = workers(root, async (worker) => { worker.onmessage({ data: { progress: 0.5 } }); await w.writeOut('out.mp4', bytes(77, 5)); worker.onmessage({ data: { ok: REPORT } }); });
  const layout = { type: 'dash', duration: 12, tracks: [{ kind: 'video', container: 'fmp4', units: 3 }, { kind: 'audio', container: 'fmp4', units: 3 }] };
  const artifact = await createAssembler({ spawn: w.spawn, onProgress: (id, value) => progress.push([id, value]) })({ job: JOB, layout, stage });
  assert.deepEqual(w.made[0].messages, [{ path: ['stage', 'job-1'], inputs: [{ track: 0, sizes: [100, 250, 40] }, { track: 1, sizes: [100, 250, 40] }], out: 'out.mp4', audioOnly: false, expectVideo: true, expectedDuration: 12 }]);
  assert.deepEqual([artifact.bytes, artifact.container, artifact.blob.type, artifact.blob.size], [77, 'mp4', 'video/mp4', 77]);
  assert.deepEqual(artifact.report, { action: 'remux', fallbackFrom: null, ...REPORT });
  assert.deepEqual(progress, [['job-1', 0.5]]);
  assert.equal(w.made[0].terminated, true, 'the worker is let go when it is done');
});

test('sound only: the worker is asked for an M4A and no picture is expected', async () => {
  const root = fakeDirectory();
  const stage = await staged(root);
  const w = workers(root, async (worker) => { await w.writeOut('out.m4a', bytes(9, 1)); worker.onmessage({ data: { ok: REPORT } }); });
  const artifact = await createAssembler({ spawn: w.spawn })({ job: { ...JOB, candidate: { kind: 'hls', audioOnly: true } }, layout: TS, stage });
  const [message] = w.made[0].messages;
  assert.deepEqual([message.out, message.audioOnly, message.expectVideo, artifact.container, artifact.blob.type], ['out.m4a', true, false, 'm4a', 'audio/mp4']);
});

test('when rewrapping fails: fragmented MP4 parts are handed over as they are and that is said; a transport stream fails with the reason', async () => {
  const root = fakeDirectory();
  const stage = await staged(root);
  const w = workers(root, (worker) => worker.onmessage({ data: { error: { kind: 'unsupported-codec', detail: 'video: not readable' } } }));
  const assemble = createAssembler({ spawn: w.spawn });
  const kept = await assemble({ job: JOB, layout: FMP4, stage });
  assert.deepEqual([kept.bytes, kept.container, kept.report], [390, 'mp4', { action: 'join', fallbackFrom: 'unsupported-codec' }]);
  const error = await assemble({ job: JOB, layout: TS, stage }).catch((caught) => caught);
  assert.deepEqual([error.assembly, error.kind, error.detail], [true, 'unsupported-codec', 'video: not readable']);
  assert.ok(w.made.every((worker) => worker.terminated));
});

test('stopping lets the worker go at once; a worker that dies, or parts that are missing, are failures with a name', async () => {
  const root = fakeDirectory();
  const stage = await staged(root);
  const control = new AbortController();
  const hung = workers(root, () => {});
  const stopped = createAssembler({ spawn: hung.spawn })({ job: JOB, layout: TS, stage, signal: control.signal }).catch((caught) => caught);
  await new Promise((resolve) => setTimeout(resolve, 5));
  control.abort();
  assert.equal((await stopped).kind, 'aborted');
  assert.equal(hung.made[0].terminated, true);

  const dying = workers(root, (worker) => worker.onerror({ message: 'out of memory' }));
  const died = await createAssembler({ spawn: dying.spawn })({ job: JOB, layout: TS, stage }).catch((caught) => caught);
  assert.deepEqual([died.assembly, died.kind], [true, 'failed']);

  const full = workers(root, (worker) => worker.onmessage({ data: { error: { kind: 'quota' } } }));
  assert.equal((await createAssembler({ spawn: full.spawn })({ job: JOB, layout: TS, stage }).catch((caught) => caught)).kind, 'quota');

  const holed = await openStage(root, 'job-2');
  await holed.begin({ epoch: 1, planKey: 'p' });
  await holed.write({ track: 0, unit: 1, epoch: 1 }, one(bytes(5, 1)));
  const lost = await createAssembler({ spawn: hung.spawn })({ job: { ...JOB, id: 'job-2' }, layout: TS, stage: holed }).catch((caught) => caught);
  assert.equal(lost.kind, 'stage-lost');
});
