// Saving in Chromium (task 3.5; E16, E17; gate G-dir as far as automation reaches).
// Chrome's Downloads is exercised for real: the file Chrome wrote is read from disk.
// A chosen folder is exercised up to the point where the browser asks the user for
// write access — a prompt no automation can press — so its successful save is on the
// owner's manual list and is not claimed here.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decodeErrors, hasFfmpeg, mediaFixtures, probe } from '../helpers/media-fixtures.mjs';
import { startSite } from '../helpers/mock-site.mjs';
import { BENCH, MOCK_HOSTS, eventually, launchExtension, patched } from './helpers/extension.mjs';

const skip = hasFfmpeg() ? false : 'needs ffmpeg and ffprobe';
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const ENDED = (job) => ['completed', 'failed', 'waiting'].includes(job.state);
const tree = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true }).map(String).filter((name) => fs.statSync(path.join(dir, name)).isFile()).sort() : []);

async function world({ downloads = true } = {}) {
  const fx = mediaFixtures();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'gdl-dest-'));
  const saved = path.join(work, 'Downloads');
  const chosen = path.join(work, 'Chosen');
  const profile = path.join(work, 'profile');
  for (const dir of [saved, chosen, profile]) fs.mkdirSync(dir);
  const site = await startSite();
  site.page('watch', '<h1>Watch</h1>');
  const mounts = Object.fromEntries(['file', 'hls-ts', 'other'].map((name) => [name, site.mount(name, path.join(fx.root, name))]));
  const copy = patched({ hosts: MOCK_HOSTS, add: downloads ? ['downloads'] : [] });
  let ext;
  let app;
  const self = {
    fx, work, saved, chosen, site, mounts, get ext() { return ext; }, get app() { return app; },
    async launch() {
      ext = await launchExtension({ profile, dir: copy, saveTo: saved });
      app = await ext.open(BENCH);
      await app.evaluate(async () => {
        const { createEngine } = await import('/src/app/engine.mjs');
        const { createAssembler } = await import('/src/app/assemble.mjs');
        const { createDeliver, directoryBackend, downloadsBackend } = await import('/src/app/destinations.mjs');
        const { openHandleStore } = await import('/src/app/handle-store.mjs');
        const { openJobStore } = await import('/src/app/job-store.mjs');
        const jobs = await openJobStore(chrome.storage.local);
        const root = await navigator.storage.getDirectory();
        const handles = openHandleStore(indexedDB);
        const deliver = createDeliver({ downloads: downloadsBackend({ chrome }), directory: directoryBackend({ handles }) });
        const assemble = createAssembler({ spawn: () => new Worker('/src/app/assemble-worker.mjs', { type: 'module' }) });
        const engine = createEngine({ jobs, root, assemble, deliver, limits: { baseRetryDelayMs: 20 }, contextsFor: () => [{ name: 'extension', fetch: (url, init) => fetch(url, init) }] });
        window.gd = { jobs, engine, root, handles, deliver };
        await engine.start();
      });
    },
    async enqueue(tag, url, destination, candidate = {}) {
      return app.evaluate(async ([t, u, d, c, page]) => (await window.gd.engine.enqueue({ title: t, pageUrl: page, videoKey: `${t}:${u}`, destination: d, details: { height: { value: 180 } },
        candidate: { url: u, kind: 'hls', evidence: 'observed', frameUrl: page, ...c } })).job.id, [tag, url, destination, candidate, site.url('/p/watch')]);
    },
    job: (id) => app.evaluate((i) => window.gd.jobs.get(i), id),
    ended: (id, ms = 60000) => eventually(() => self.job(id), (job) => job && ENDED(job), ms),
    command: (id, type) => app.evaluate(([i, t]) => window.gd.engine.command(i, t), [id, type]),
    staged: (id) => app.evaluate(async (i) => { const { openStage } = await import('/src/app/stage-store.mjs'); return (await (await openStage(window.gd.root, i)).reconcile()).kept; }, id),
    /** Hand the page a real folder of this machine, as a user's drop does. Resolves to its name as the page sees it. */
    async drop(dir) {
      await app.evaluate(() => { window.dropped = new Promise((resolve) => { document.addEventListener('dragover', (event) => event.preventDefault());
        document.addEventListener('drop', async (event) => { event.preventDefault(); resolve(await event.dataTransfer.items[0].getAsFileSystemHandle()); }, { once: true }); }); });
      const cdp = await ext.context.newCDPSession(app);
      for (const type of ['dragEnter', 'dragOver', 'drop']) await cdp.send('Input.dispatchDragEvent', { type, x: 300, y: 300, data: { items: [], files: [dir], dragOperationsMask: 1 } });
      return app.evaluate(async () => { window.folder = await window.dropped; return { kind: window.folder.kind, name: window.folder.name }; });
    },
    async close() { await ext?.close(); await site.close(); fs.rmSync(copy, { recursive: true, force: true }); fs.rmSync(work, { recursive: true, force: true }); },
  };
  await self.launch();
  return self;
}

test('Downloads: the finished file is where Chrome put it, whole and playable; the receipt is Chrome\'s; a file already there is not overwritten', { skip }, async () => {
  const w = await world();
  try {
    const first = await w.ended(await w.enqueue('Talk', w.mounts['hls-ts'].url('index.m3u8'), { backend: 'downloads', folder: 'Videos/Talks' }));
    assert.equal(first.state, 'completed', `${first.state} ${first.reason ?? ''} ${first.detail ?? ''}`);
    const file = path.join(w.saved, 'Videos/Talks/Talk.mp4');
    const info = probe(file);
    assert.deepEqual([info.video.packets, info.audio.packets, decodeErrors(file)], [w.fx.reference.video.packets, w.fx.reference.audio.packets, 0]);
    assert.deepEqual([first.receipt.backend, first.receipt.name, first.receipt.folder, first.receipt.bytes, Number.isInteger(first.receipt.downloadId), first.receipt.container, first.receipt.assembly.action],
      ['downloads', 'Talk.mp4', 'Videos/Talks', info.bytes, true, 'mp4', 'remux']);
    assert.equal(await w.app.evaluate(async (id) => (await chrome.downloads.search({ id }))[0].state, first.receipt.downloadId), 'complete');
    const before = sha(file);
    // The same title again, from another source: Chrome picks the next free name and the receipt says which.
    const second = await w.ended(await w.enqueue('Talk', w.mounts['hls-ts'].url('low.m3u8'), { backend: 'downloads', folder: 'Videos/Talks' }));
    assert.equal(second.state, 'completed');
    assert.notEqual(second.receipt.name, 'Talk.mp4');
    assert.deepEqual(tree(w.saved), ['Videos/Talks/Talk.mp4', `Videos/Talks/${second.receipt.name}`].sort());
    assert.equal(sha(file), before, 'the first file was not touched');
    assert.equal(probe(path.join(w.saved, 'Videos/Talks', second.receipt.name)).video.width, 160);
    // A plain file, byte for byte.
    const plain = await w.ended(await w.enqueue('Clip', w.mounts.file.url('clip.mp4'), { backend: 'downloads', folder: '' }, { kind: 'file' }));
    assert.equal(sha(path.join(w.saved, plain.receipt.name)), sha(path.join(w.fx.root, 'file/clip.mp4')));
    // Sound only: Chrome keeps the .m4a name it was given.
    const sound = await w.ended(await w.enqueue('Talk', w.mounts['hls-ts'].url('index.m3u8'), { backend: 'downloads', folder: '' }, { audioOnly: true }));
    assert.deepEqual([sound.state, sound.receipt?.name], ['completed', 'Talk.m4a']);
    assert.deepEqual([probe(path.join(w.saved, 'Talk.m4a')).video, decodeErrors(path.join(w.saved, 'Talk.m4a'))], [null, 0]);
    assert.deepEqual(await w.app.evaluate(async () => { const names = []; try { for await (const name of (await window.gd.root.getDirectoryHandle('stage')).keys()) names.push(name); } catch { /* none */ } return names; }), []);
    assert.deepEqual(w.ext.problems, []);
  } finally { await w.close(); }
});

test('Downloads: a save that cannot be written waits for the destination with the parts kept; once the way is clear, trying again saves without fetching', { skip }, async () => {
  const w = await world();
  try {
    // A file stands where the subfolder would have to be created.
    fs.writeFileSync(path.join(w.saved, 'Blocked'), 'in the way');
    const id = await w.enqueue('Talk', w.mounts['hls-ts'].url('index.m3u8'), { backend: 'downloads', folder: 'Blocked' });
    const stuck = await w.ended(id);
    assert.deepEqual([stuck.state, stuck.reason, stuck.receipt], ['waiting', 'target', null], `${stuck.state} ${stuck.reason} ${stuck.detail}`);
    assert.equal(await w.staged(id), 6, 'the downloaded parts are kept');
    assert.deepEqual(tree(w.saved), ['Blocked']);
    fs.rmSync(path.join(w.saved, 'Blocked'));
    const fetched = w.site.requestsFor(/^\/m\/hls-ts\/seg-/).length;
    await w.command(id, 'retry');
    const done = await w.ended(id);
    assert.equal(done.state, 'completed', `${done.state} ${done.reason ?? ''} ${done.detail ?? ''}`);
    assert.equal(w.site.requestsFor(/^\/m\/hls-ts\/seg-/).length, fetched, 'nothing was downloaded again');
    assert.equal(decodeErrors(path.join(w.saved, 'Blocked', done.receipt.name)), 0);
  } finally { await w.close(); }
});

test('Downloads without the permission: nothing is saved, and the job waits for that permission by name', { skip }, async () => {
  const w = await world({ downloads: false });
  try {
    const id = await w.enqueue('Talk', w.mounts['hls-ts'].url('index.m3u8'), { backend: 'downloads', folder: '' });
    const job = await w.ended(id);
    assert.deepEqual([job.state, job.reason, job.detail], ['waiting', 'permission', 'downloads']);
    assert.deepEqual([tree(w.saved), await w.staged(id)], [[], 6]);
  } finally { await w.close(); }
});

test('G-dir, as far as automation reaches: a real folder is remembered across a restart, and without write access the job waits — it is not saved to Downloads instead', { skip }, async () => {
  const w = await world();
  try {
    assert.equal(await w.app.evaluate(() => typeof showDirectoryPicker), 'function', 'the picker exists on the extension\'s page');
    assert.deepEqual(await w.drop(w.chosen), { kind: 'directory', name: 'Chosen' });
    const state = await w.app.evaluate(async () => {
      await window.gd.handles.put('dir-1', window.folder);
      const stored = await window.gd.handles.get('dir-1');
      return { same: await stored.isSameEntry(window.folder), list: await window.gd.handles.list(), read: await stored.queryPermission({ mode: 'read' }), write: await stored.queryPermission({ mode: 'readwrite' }) };
    });
    assert.deepEqual(state, { same: true, list: [{ ref: 'dir-1', name: 'Chosen' }], read: 'granted', write: 'prompt' });
    const id = await w.enqueue('Talk', w.mounts['hls-ts'].url('index.m3u8'), { backend: 'directory', ref: 'dir-1' });
    const job = await w.ended(id);
    assert.deepEqual([job.state, job.reason, job.detail], ['waiting', 'permission', 'folder']);
    assert.deepEqual([tree(w.chosen), tree(w.saved)], [[], []], 'nothing was written to the folder, and nothing went to Downloads instead');

    await w.ext.close();
    await w.launch();
    const after = await w.app.evaluate(async () => { const stored = await window.gd.handles.get('dir-1'); return { name: stored?.name ?? null, read: await stored.queryPermission({ mode: 'read' }), write: await stored.queryPermission({ mode: 'readwrite' }) }; });
    assert.deepEqual(after, { name: 'Chosen', read: 'prompt', write: 'prompt' }, 'the folder is remembered; access has to be given again');
    await w.command(id, 'retry');
    const again = await w.ended(id);
    assert.deepEqual([again.state, again.reason, again.detail, await w.staged(id)], ['waiting', 'permission', 'folder', 6]);
    assert.deepEqual([tree(w.chosen), tree(w.saved)], [[], []]);
    await w.app.evaluate(() => window.gd.handles.remove('dir-1'));
    await w.command(id, 'retry');
    const forgotten = await w.ended(id);
    assert.deepEqual([forgotten.state, forgotten.reason, forgotten.detail], ['waiting', 'target', 'folder-forgotten']);
  } finally { await w.close(); }
});

test('the folder-writing code runs in Chromium against the browser\'s private file system — which shows the calls work, not that a chosen folder does', { skip }, async () => {
  const w = await world();
  try {
    const result = await w.app.evaluate(async () => {
      const { directoryBackend } = await import('/src/app/destinations.mjs');
      const { openStage } = await import('/src/app/stage-store.mjs');
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('stand-in', { create: true });
      const data = new Uint8Array(9 * 1024 * 1024 + 5).map((_, index) => (index * 31) & 255);
      const artifact = { blob: new Blob([data]), bytes: data.length, container: 'mp4', report: {} };
      const backend = directoryBackend({ handles: { get: async () => dir } });
      const job = { id: 'x1', fileName: 'Talk.mp4', destination: { backend: 'directory', ref: 'dir-1' } };
      const stage = await openStage(window.gd.root, 'x1');
      await stage.begin({ epoch: 1, planKey: 'p' });
      const first = await backend.deliver({ job, artifact, stage });
      const digest = async (blob) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', await blob.arrayBuffer()))].map((byte) => byte.toString(16).padStart(2, '0')).join('');
      const same = (await digest(await (await dir.getFileHandle('Talk.mp4')).getFile())) === (await digest(artifact.blob));
      await stage.putNote('export', {});
      const second = await backend.deliver({ job, artifact, stage });
      const control = new AbortController();
      control.abort();
      const stopped = await backend.deliver({ job: { ...job, fileName: 'Stopped.mp4' }, artifact, stage: null, signal: control.signal }).catch((error) => error.kind);
      const names = [];
      for await (const name of dir.keys()) names.push(name);
      return { first: [first.name, first.bytes, first.folderName], same, second: second.name, stopped, names: names.sort() };
    });
    assert.deepEqual(result, { first: ['Talk.mp4', 9 * 1024 * 1024 + 5, 'stand-in'], same: true, second: 'Talk (2).mp4', stopped: 'aborted', names: ['Talk (2).mp4', 'Talk.mp4'] });
  } finally { await w.close(); }
});
