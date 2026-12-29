import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDeliver, directoryBackend, downloadsBackend } from '../../extension/src/app/destinations.mjs';
import { openStage } from '../../extension/src/app/stage-store.mjs';
import { fakeDirectory } from '../helpers/fake-opfs.mjs';

const bytes = (n, fill = 7) => new Uint8Array(n).fill(fill);
const artifact = (n = 5000) => ({ blob: new Blob([bytes(n)], { type: 'video/mp4' }), bytes: n, container: 'mp4', report: { action: 'remux', summary: { corrections: { count: 0 } } } });
const job = (destination, extra = {}) => ({ id: 'job-1', fileName: 'Talk.mp4', destination, ...extra });
const DOWNLOADS = { backend: 'downloads', folder: 'Videos' };
async function stageFor(root = fakeDirectory()) { const stage = await openStage(root, 'job-1'); await stage.begin({ epoch: 1, planKey: 'p' }); return stage; }

// chrome.downloads, scripted: `script(item)` decides how each download ends.
function fakeChrome({ granted = true, script = (item) => ({ state: 'complete', fileSize: item.size, filename: `/home/u/Downloads/${item.filename}` }) } = {}) {
  const items = new Map();
  const listeners = new Set();
  const urls = { made: [], revoked: [] };
  let next = 1;
  const emit = (delta) => { for (const listener of [...listeners]) listener(delta); };
  const chrome = {
    items, urls, calls: [], granted,
    permissions: { contains: async ({ permissions }) => chrome.granted && permissions.every((name) => name === 'downloads') },
    downloads: {
      async download(options) {
        const id = next; next += 1;
        const item = { id, state: 'in_progress', filename: options.filename, exists: true, size: chrome.sizeOf?.(options.url) ?? 5000, options };
        items.set(id, item);
        chrome.calls.push(options);
        const end = script(item, id);
        if (end) setTimeout(() => { Object.assign(item, end); emit({ id, state: { current: item.state }, ...(item.error ? { error: { current: item.error } } : {}) }); }, 2);
        return id;
      },
      async search({ id }) { const item = items.get(id); return item ? [{ id, state: item.state, filename: item.filename, fileSize: item.fileSize ?? 0, exists: item.exists, error: item.error }] : []; },
      async cancel(id) { const item = items.get(id); if (item?.state === 'in_progress') { item.state = 'interrupted'; item.error = 'USER_CANCELED'; item.cancelled = true; emit({ id, state: { current: 'interrupted' }, error: { current: 'USER_CANCELED' } }); } },
      async removeFile(id) { items.get(id).exists = false; items.get(id).removed = true; },
      async erase({ id }) { items.delete(id); },
      onChanged: { addListener: (fn) => listeners.add(fn), removeListener: (fn) => listeners.delete(fn) },
      listeners,
    },
  };
  return chrome;
}
const backendFor = (chrome) => downloadsBackend({ chrome, createUrl: (blob) => { chrome.urls.made.push(blob); return `blob:test/${chrome.urls.made.length}`; }, revokeUrl: (url) => chrome.urls.revoked.push(url), now: () => 1234 });

test('Downloads: the receipt is Chrome\'s completed download, with the name Chrome actually used and the size it wrote', async () => {
  const chrome = fakeChrome({ script: (item) => ({ state: 'complete', fileSize: 5000, filename: '/home/u/Downloads/Videos/Talk (1).mp4' }) });
  const receipt = await backendFor(chrome).deliver({ job: job(DOWNLOADS), artifact: artifact(), stage: await stageFor() });
  assert.deepEqual(receipt, { backend: 'downloads', downloadId: 1, name: 'Talk (1).mp4', folder: 'Videos', bytes: 5000, savedAt: 1234 });
  assert.deepEqual(chrome.calls, [{ url: 'blob:test/1', filename: 'Videos/Talk.mp4', conflictAction: 'uniquify', saveAs: false }], 'an existing file is never overwritten');
  assert.deepEqual(chrome.urls.revoked, ['blob:test/1']);
  assert.equal(chrome.downloads.listeners.size, 0, 'nothing is left listening');
});

test('Downloads: without the permission nothing is attempted and the job is told which permission is missing', async () => {
  const chrome = fakeChrome({ granted: false });
  const error = await backendFor(chrome).deliver({ job: job(DOWNLOADS), artifact: artifact(), stage: await stageFor() }).catch((caught) => caught);
  assert.deepEqual([error.destination, error.kind, error.detail, chrome.calls.length], [true, 'permission', 'downloads', 0]);
});

test('Downloads: a save Chrome stops is classified, a short file is removed and not counted, and stopping cancels the save', async () => {
  const full = fakeChrome({ script: () => ({ state: 'interrupted', error: 'FILE_NO_SPACE' }) });
  assert.deepEqual(await backendFor(full).deliver({ job: job(DOWNLOADS), artifact: artifact(), stage: await stageFor() }).catch((error) => [error.kind, error.detail]), ['quota', 'disk']);
  assert.deepEqual(full.urls.revoked, ['blob:test/1']);

  const short = fakeChrome({ script: () => ({ state: 'complete', fileSize: 4000, filename: '/d/Talk.mp4' }) });
  assert.deepEqual(await backendFor(short).deliver({ job: job(DOWNLOADS), artifact: artifact(), stage: await stageFor() }).catch((error) => [error.kind, error.detail]), ['target', 'size-mismatch']);
  assert.equal(short.items.get(1).removed, true);

  const slow = fakeChrome({ script: () => null });
  const control = new AbortController();
  const pending = backendFor(slow).deliver({ job: job(DOWNLOADS), artifact: artifact(), stage: await stageFor(), signal: control.signal }).catch((error) => error.kind);
  await new Promise((resolve) => setTimeout(resolve, 10));
  control.abort();
  assert.equal(await pending, 'aborted');
  assert.equal(slow.items.get(1).cancelled, true);
  assert.equal(slow.downloads.listeners.size, 0);
});

test('Downloads: a save that finished just before the page went away is recognised on the next try instead of being saved twice', async () => {
  const root = fakeDirectory();
  const stage = await stageFor(root);
  const chrome = fakeChrome({ script: () => null });
  const control = new AbortController();
  const first = backendFor(chrome).deliver({ job: job(DOWNLOADS), artifact: artifact(), stage, signal: control.signal }).catch(() => {});
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.deepEqual(await stage.getNote('export'), { backend: 'downloads', downloadId: 1 });
  // The download completes on its own; the page that started it never hears of it.
  Object.assign(chrome.items.get(1), { state: 'complete', fileSize: 5000, filename: '/d/Videos/Talk.mp4' });
  const receipt = await backendFor(chrome).deliver({ job: job(DOWNLOADS), artifact: artifact(), stage });
  assert.deepEqual([receipt.downloadId, receipt.name, chrome.calls.length], [1, 'Talk.mp4', 1]);
  control.abort();
  await first;

  // An earlier attempt that is still running, or ended badly, is cleared away and the save starts afresh.
  const again = fakeChrome();
  again.items.set(9, { id: 9, state: 'in_progress', filename: 'Videos/Talk.mp4', exists: true });
  await stage.putNote('export', { backend: 'downloads', downloadId: 9 });
  const fresh = await backendFor(again).deliver({ job: job(DOWNLOADS), artifact: artifact(), stage });
  assert.deepEqual([fresh.downloadId, again.items.get(9)?.cancelled ?? 'erased'], [1, 'erased']);
});

// A chosen folder: the fake directory with a permission state.
function folder({ permission = 'granted', quota = Infinity } = {}) {
  const dir = fakeDirectory({ quota });
  const self = Object.assign(dir, { name: 'Movies', permission, queryPermission: async ({ mode }) => (mode === 'readwrite' ? self.permission : 'granted') });
  return self;
}
const handlesOf = (map) => ({ get: async (ref) => map[ref] ?? null });

test('chosen folder: the file is streamed in, its size checked, and the receipt names the folder by reference', async () => {
  const dir = folder();
  const backend = directoryBackend({ handles: handlesOf({ 'dir-1': dir }), now: () => 99, pieceBytes: 65536 });
  const receipt = await backend.deliver({ job: job({ backend: 'directory', ref: 'dir-1' }), artifact: artifact(300000), stage: await stageFor() });
  assert.deepEqual(receipt, { backend: 'directory', ref: 'dir-1', folderName: 'Movies', name: 'Talk.mp4', bytes: 300000, savedAt: 99 });
  assert.equal((await (await dir.getFileHandle('Talk.mp4')).getFile()).size, 300000);
  assert.equal(dir.state.writes, 5, 'written piece by piece, not as one block in memory');
  assert.equal(dir.state.openWriters, 0);
});

test('chosen folder: a file already there is left alone; the new one gets the next free name', async () => {
  const dir = folder();
  dir.plant('Talk.mp4', bytes(10, 1));
  dir.plant('talk (2).MP4', bytes(10, 1));
  const receipt = await directoryBackend({ handles: handlesOf({ 'dir-1': dir }) }).deliver({ job: job({ backend: 'directory', ref: 'dir-1' }), artifact: artifact(), stage: await stageFor() });
  assert.equal(receipt.name, 'Talk (3).mp4');
  assert.equal((await (await dir.getFileHandle('Talk.mp4')).getFile()).size, 10, 'the existing file was not touched');
});

test('chosen folder: without permission, with the folder forgotten or gone, the job is told why — and nothing is saved anywhere else', async () => {
  const asked = folder({ permission: 'prompt' });
  const deliverTo = (handles, ref = 'dir-1') => directoryBackend({ handles: handlesOf(handles) }).deliver({ job: job({ backend: 'directory', ref }), artifact: artifact(), stage: null }).catch((error) => [error.destination, error.kind, error.detail]);
  assert.deepEqual(await deliverTo({ 'dir-1': asked }), [true, 'permission', 'folder']);
  assert.deepEqual(asked.names(), []);
  assert.deepEqual(await deliverTo({}), [true, 'target', 'folder-forgotten']);
  const gone = folder();
  gone.getFileHandle = async () => { throw new DOMException('gone', 'NotFoundError'); };
  assert.deepEqual(await deliverTo({ 'dir-1': gone }), [true, 'target', 'unavailable']);
  const revoked = folder();
  revoked.getFileHandle = async (name, options) => { if (options?.create) throw new DOMException('no', 'NotAllowedError'); throw new DOMException('not found', 'NotFoundError'); };
  assert.deepEqual(await deliverTo({ 'dir-1': revoked }), [true, 'permission', 'folder']);
});

test('chosen folder: a full disk, a failed close and a stop each leave no file under the final name', async () => {
  const full = folder({ quota: 100000 });
  const to = (dir, signal) => directoryBackend({ handles: handlesOf({ 'dir-1': dir }), pieceBytes: 65536 }).deliver({ job: job({ backend: 'directory', ref: 'dir-1' }), artifact: artifact(300000), stage: null, signal }).catch((error) => [error.kind, error.detail]);
  assert.deepEqual(await to(full), ['quota', 'disk']);
  assert.deepEqual(full.names(), []);
  const failing = folder();
  failing.state.failNextClose = true;
  assert.deepEqual(await to(failing), ['target', 'failed']);
  assert.deepEqual(failing.names(), []);
  const slow = folder();
  const control = new AbortController();
  slow.state.onWrite = async () => { control.abort(); };
  assert.deepEqual(await to(slow, control.signal), ['aborted', null]);
  assert.deepEqual([slow.names(), slow.state.openWriters], [[], 0]);
});

test('chosen folder: what an interrupted attempt left under the reserved name is not mistaken for the finished file', async () => {
  const root = fakeDirectory();
  const stage = await stageFor(root);
  const dir = folder();
  const backend = directoryBackend({ handles: handlesOf({ 'dir-1': dir }) });
  const request = { job: job({ backend: 'directory', ref: 'dir-1' }), artifact: artifact(), stage };
  // The page died after creating the file and before closing it: an empty file under the final name.
  await stage.putNote('export', { backend: 'directory', ref: 'dir-1', name: 'Talk.mp4' });
  dir.plant('Talk.mp4', []);
  assert.equal((await backend.deliver(request)).name, 'Talk.mp4', 'the leftover was replaced, not stepped around');
  assert.equal((await (await dir.getFileHandle('Talk.mp4')).getFile()).size, 5000);
  // The page died after the file was complete and before the receipt was recorded: it is recognised, not written twice.
  const writes = dir.state.writes;
  assert.equal((await backend.deliver(request)).name, 'Talk.mp4');
  assert.equal(dir.state.writes, writes);
  assert.deepEqual(dir.names(), ['Talk.mp4']);
});

test('chosen folder: a file under the reserved name that this download did not finish writing is never removed; the save takes another name', async () => {
  const stage = await stageFor();
  const dir = folder();
  const backend = directoryBackend({ handles: handlesOf({ 'dir-1': dir }) });
  // The name was reserved, the page died before anything was written, and meanwhile something else put a file there.
  await stage.putNote('export', { backend: 'directory', ref: 'dir-1', name: 'Talk.mp4' });
  dir.plant('Talk.mp4', bytes(123, 9));
  const receipt = await backend.deliver({ job: job({ backend: 'directory', ref: 'dir-1' }), artifact: artifact(), stage });
  assert.equal(receipt.name, 'Talk (2).mp4');
  assert.deepEqual([...new Uint8Array(await (await (await dir.getFileHandle('Talk.mp4')).getFile()).arrayBuffer())].slice(0, 3), [9, 9, 9], 'the other file is untouched');
  assert.equal((await (await dir.getFileHandle('Talk.mp4')).getFile()).size, 123);
});

test('Downloads: the file is handed to Chrome under a type that makes it keep the name it was given, whatever type the file carried', async () => {
  for (const type of ['audio/mp4', 'video/mp4', '', 'application/octet-stream']) {
    const chrome = fakeChrome();
    await backendFor(chrome).deliver({ job: job(DOWNLOADS), artifact: { ...artifact(), blob: new Blob([bytes(5000)], { type }) }, stage: null });
    assert.deepEqual([chrome.urls.made[0].type, chrome.urls.made[0].size], ['application/octet-stream', 5000], type);
  }
});

test('the save goes to the destination the job names, the receipt carries how the file was put together, and a receipt that proves nothing is refused', async () => {
  const dir = folder();
  const chrome = fakeChrome();
  const deliver = createDeliver({ downloads: backendFor(chrome), directory: directoryBackend({ handles: handlesOf({ 'dir-1': dir }) }) });
  const viaChrome = await deliver({ job: job(DOWNLOADS), artifact: artifact(), stage: await stageFor() });
  assert.deepEqual([viaChrome.backend, viaChrome.container, viaChrome.assembly.action], ['downloads', 'mp4', 'remux']);
  assert.equal((await deliver({ job: job({ backend: 'directory', ref: 'dir-1' }), artifact: artifact(), stage: null })).backend, 'directory');
  assert.deepEqual(await deliver({ job: job({ backend: 'somewhere' }), artifact: artifact(), stage: null }).catch((error) => [error.kind, error.detail]), ['target', 'unknown-destination']);
  const lying = createDeliver({ downloads: { deliver: async () => ({ backend: 'downloads', name: 'Talk.mp4', bytes: 5000 }) }, directory: null });
  assert.deepEqual(await lying({ job: job(DOWNLOADS), artifact: artifact(), stage: null }).catch((error) => [error.kind, error.detail]), ['target', 'no-receipt']);
});

test('chosen folder: when the browser still holds the stopped file for a moment, removing it is tried again; a file that cannot be removed is said, not hidden', async () => {
  // Measured in Chromium (one run in several dozen): right after a write is abandoned, removing the file can be
  // refused because the abandoned writer has not let go yet. The refusal was swallowed and an empty file stayed.
  const held = (refusals) => {
    const dir = folder();
    const remove = dir.removeEntry.bind(dir);
    let left = refusals;
    dir.attempts = 0;
    dir.removeEntry = async (...args) => { dir.attempts += 1; if (left > 0) { left -= 1; throw new DOMException('still in use', 'NoModificationAllowedError'); } return remove(...args); };
    return dir;
  };
  const waits = [];
  const stop = async (dir) => {
    const control = new AbortController();
    dir.state.onWrite = async () => { control.abort(); };
    return directoryBackend({ handles: handlesOf({ 'dir-1': dir }), pieceBytes: 65536, sleep: async (ms) => { waits.push(ms); } })
      .deliver({ job: job({ backend: 'directory', ref: 'dir-1' }), artifact: artifact(300000), stage: null, signal: control.signal }).catch((error) => [error.kind, error.detail ?? null]);
  };
  const brief = held(2);
  assert.deepEqual(await stop(brief), ['aborted', null]);
  assert.deepEqual([brief.names(), brief.attempts, waits.length], [[], 3, 2], 'removed on the third try, with a pause before each new try');
  const stuck = held(Infinity);
  assert.deepEqual(await stop(stuck), ['aborted', null], 'the reason the save stopped is still the one reported');
  assert.ok(stuck.attempts >= 3 && stuck.attempts <= 8, `tried a bounded number of times: ${stuck.attempts}`);
  // Another kind of refusal is not waited on.
  const gone = folder();
  gone.attempts = 0;
  gone.removeEntry = async () => { gone.attempts += 1; throw new DOMException('gone', 'NotFoundError'); };
  await stop(gone);
  assert.equal(gone.attempts, 1);
});
