// G-stage: the stage store and job store against Chromium's real private file system
// and extension storage. Fakes prove the logic; this proves what the browser does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BENCH, launchExtension } from './helpers/extension.mjs';

const MIB = 1024 * 1024;
const unitBytes = (unit, size) => { const bytes = Buffer.alloc(size); for (let i = 0; i < size; i += 1) bytes[i] = (unit * 131 + i * 7) & 255; return bytes; };
const sha = (buffer) => crypto.createHash('sha256').update(buffer).digest('hex');

// Runs inside an extension page. Everything it needs is passed in or defined here.
const pageTools = () => {
  window.gd = {
    async stage(id) {
      const { openStage } = await import('/src/app/stage-store.mjs');
      return openStage(await navigator.storage.getDirectory(), id);
    },
    async *unit(unit, size, chunk = 65536) {
      for (let at = 0; at < size; at += chunk) {
        const bytes = new Uint8Array(Math.min(chunk, size - at));
        for (let i = 0; i < bytes.length; i += 1) bytes[i] = (unit * 131 + (at + i) * 7) & 255;
        yield bytes;
      }
    },
    async sha(file) {
      const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
      return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    },
    async names(id, track = 0) {
      const dir = await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle('stage')).getDirectoryHandle(id)).getDirectoryHandle(`t${track}`);
      const names = [];
      for await (const name of dir.keys()) names.push(name);
      return names.sort((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10) || (a < b ? -1 : 1));
    },
  };
};
const openApp = async (ext) => { const app = await ext.open(BENCH); await app.evaluate(pageTools); return app; };

test('G-stage: parts written and checkpointed survive closing the page; what was unfinished, cut or lost is found and removed', async (t) => {
  const ext = await launchExtension();
  try {
    let app = await openApp(ext);
    const written = await app.evaluate(async (size) => {
      const stage = await window.gd.stage('g-stage');
      await stage.begin({ epoch: 1, planKey: 'plan' });
      const started = performance.now();
      for (let unit = 0; unit < 40; unit += 1) await stage.write({ track: 0, unit, epoch: 1 }, window.gd.unit(unit, size), { expectedBytes: size });
      const ms = performance.now() - started;
      await stage.checkpoint();
      // Complete on disk, but the page goes away before the next checkpoint.
      await stage.write({ track: 0, unit: 40, epoch: 1 }, window.gd.unit(40, size), { checkpoint: false });
      // Still arriving when the page goes away.
      let arrived;
      const midway = new Promise((resolve) => { arrived = resolve; });
      window.hanging = stage.write({ track: 0, unit: 41, epoch: 1 }, (async function* slow() { yield new Uint8Array(300000); arrived(); await new Promise(() => {}); }()));
      await midway;
      // Damage from outside the store: one part cut short, one gone.
      const dir = await (await (await (await navigator.storage.getDirectory()).getDirectoryHandle('stage')).getDirectoryHandle('g-stage')).getDirectoryHandle('t0');
      const cut = await (await dir.getFileHandle('3')).createWritable({ keepExistingData: true });
      await cut.truncate(1000);
      await cut.close();
      await dir.removeEntry('5');
      return { ms, bytes: stage.bytes(), committed: stage.committed()[0].length, onDisk: await window.gd.names('g-stage') };
    }, MIB);
    assert.equal(written.committed, 41);
    t.diagnostic(`wrote 40 MiB in ${Math.round(written.ms)} ms (${(40 / (written.ms / 1000)).toFixed(0)} MiB/s); on disk while one write is open: ${written.onDisk.filter((name) => !/^\d+$/.test(name)).join(', ') || 'no extra names'}`);
    assert.ok(written.onDisk.includes('41'), 'asking for the file creates it empty before anything is committed');

    await app.close();
    app = await openApp(ext);
    const after = await app.evaluate(async () => {
      const before = await window.gd.names('g-stage');
      const stage = await window.gd.stage('g-stage');
      const report = await stage.reconcile();
      return { before, report, meta: stage.meta(), committed: stage.committed()[0], bytes: stage.bytes(), names: await window.gd.names('g-stage'),
        seven: await window.gd.sha(await stage.read(0, 7)), last: await window.gd.sha(await stage.read(0, 39)) };
    });
    t.diagnostic(`left behind by the closed page: ${after.before.filter((name) => !/^\d+$/.test(name) || Number(name) > 39).join(', ')}`);
    const expected = Array.from({ length: 40 }, (_, unit) => unit).filter((unit) => unit !== 3 && unit !== 5);
    assert.deepEqual(after.report.dropped, [[0, 3], [0, 5]], 'the cut part and the missing part are no longer counted');
    assert.equal(after.report.kept, 38);
    assert.deepEqual(after.committed, expected);
    assert.deepEqual(after.names, expected.map(String), 'the unfinished file, the uncheckpointed one, the cut one and any leftovers are gone');
    assert.deepEqual(after.meta, { epoch: 1, planKey: 'plan' });
    assert.equal(after.bytes, 38 * MIB);
    assert.equal(after.seven, sha(unitBytes(7, MIB)), 'a kept part reads back byte for byte');
    assert.equal(after.last, sha(unitBytes(39, MIB)));

    // The job continues: a new start refills the holes, and a writer of the old start is refused.
    const resumed = await app.evaluate(async (size) => {
      const stage = await window.gd.stage('g-stage');
      await stage.begin({ epoch: 2, planKey: 'plan' });
      const stale = await stage.write({ track: 0, unit: 3, epoch: 1 }, window.gd.unit(3, size)).then(() => 'written', (error) => error.kind);
      for (const unit of [3, 5]) await stage.write({ track: 0, unit, epoch: 2 }, window.gd.unit(unit, size));
      await stage.checkpoint();
      return { stale, committed: stage.committed()[0].length, three: await window.gd.sha(await stage.read(0, 3)) };
    }, MIB);
    assert.deepEqual(resumed, { stale: 'stale', committed: 40, three: sha(unitBytes(3, MIB)) });
    assert.deepEqual(ext.problems, []);
  } finally { await ext.close(); }
});

test('G-stage: staged parts and job records survive a browser restart, and jobs cut off by it return to the queue', async () => {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'gdl-stage-'));
  let ext = null;
  try {
    ext = await launchExtension({ profile });
    const firstId = ext.id;
    let app = await openApp(ext);
    await app.evaluate(async () => {
      const { openJobStore } = await import('/src/app/job-store.mjs');
      const { createJob, transition } = await import('/src/core/job.mjs');
      const store = await openJobStore(chrome.storage.local);
      // A destination the product does not have: since 5.3 a browser that starts with unfinished downloads opens the downloads page
      // by itself, and its engine would take this record up before the test has looked at what survived.
      const job = createJob({ id: 'restart', title: 'Restart', pageUrl: 'https://a.example/', key: 'k', destination: { backend: 'test' }, createdAt: 1 });
      await store.put(transition(transition(job, { type: 'start' }, 2), { type: 'resolved', planKey: 'plan' }, 3));
      const stage = await window.gd.stage('restart');
      await stage.begin({ epoch: 1, planKey: 'plan' });
      for (let unit = 0; unit < 20; unit += 1) await stage.write({ track: 0, unit, epoch: 1 }, window.gd.unit(unit, 200000));
    });
    await ext.close();

    ext = await launchExtension({ profile });
    assert.equal(ext.id, firstId, 'same extension, so the same private storage');
    app = await openApp(ext);
    const after = await app.evaluate(async () => {
      const { openJobStore } = await import('/src/app/job-store.mjs');
      const store = await openJobStore(chrome.storage.local);
      const stored = store.get('restart');
      const recovered = await store.recover(10);
      const stage = await window.gd.stage('restart');
      const report = await stage.reconcile();
      return { stored: [stored.state, stored.epoch], recovered, now: [store.get('restart').state, store.get('restart').phase], report, twelve: await window.gd.sha(await stage.read(0, 12)) };
    });
    // Twenty units: sixteen were checkpointed by the store on its own, four were written after it.
    assert.deepEqual(after, { stored: ['downloading', 1], recovered: ['restart'], now: ['queued', 'downloading'], report: { kept: 16, dropped: [], orphans: 4 }, twelve: sha(unitBytes(12, 200000)) });
    assert.deepEqual(ext.problems, []);
  } finally { await ext?.close().catch(() => {}); fs.rmSync(profile, { recursive: true, force: true }); }
});

// The shipped extension asks for unlimitedStorage, and with it Chromium does not apply a quota
// override (measured below), so a full store cannot be staged for it. The failure path is therefore
// exercised on a copy without that permission: same code, same file system API, a real refusal.
test('G-stage: with unlimitedStorage a quota override is not applied to the extension', async (t) => {
  const ext = await launchExtension();
  try {
    const app = await openApp(ext);
    const cdp = await ext.context.newCDPSession(app);
    const free = await app.evaluate(async () => ({ ...(await navigator.storage.estimate()), persisted: await navigator.storage.persisted() }));
    t.diagnostic(`quota reported to the extension: ${(free.quota / 2 ** 30).toFixed(1)} GiB, persisted: ${free.persisted}`);
    assert.ok(free.quota > 2 ** 31, 'room for a file larger than 2 GB is reported');
    await cdp.send('Storage.overrideQuotaForOrigin', { origin: `chrome-extension://${ext.id}`, quotaSize: 6 * MIB });
    const result = await app.evaluate(async () => {
      const stage = await window.gd.stage('big');
      await stage.begin({ epoch: 1, planKey: 'p' });
      for (let unit = 0; unit < 12; unit += 1) await stage.write({ track: 0, unit, epoch: 1 }, window.gd.unit(unit, 1048576));
      return { bytes: stage.bytes(), quota: (await navigator.storage.estimate()).quota };
    });
    assert.deepEqual(result, { bytes: 12 * MIB, quota: 6 * MIB }, 'twice the stated limit was stored');
  } finally { await ext.close(); }
});

test('G-stage: when the browser has no room left, the write fails as "quota", earlier parts stay readable, and work continues once there is room', async (t) => {
  const ext = await launchExtension({ without: ['unlimitedStorage'] });
  try {
    const app = await openApp(ext);
    const cdp = await ext.context.newCDPSession(app);
    const origin = `chrome-extension://${ext.id}`;
    await app.evaluate(async () => { const stage = await window.gd.stage('q'); await stage.begin({ epoch: 1, planKey: 'p' }); for (let unit = 0; unit < 3; unit += 1) await stage.write({ track: 0, unit, epoch: 1 }, window.gd.unit(unit, 1048576)); await stage.checkpoint(); });
    await cdp.send('Storage.overrideQuotaForOrigin', { origin, quotaSize: 6 * MIB });
    const limited = await app.evaluate(async () => {
      const stage = await window.gd.stage('q');
      await stage.reconcile();
      await stage.begin({ epoch: 2, planKey: 'p' });
      let failure = null;
      let unit = 3;
      for (; unit < 40 && !failure; unit += 1) failure = await stage.write({ track: 0, unit, epoch: 2 }, window.gd.unit(unit, 1048576)).then(() => null, (error) => ({ kind: error.kind ?? null, name: error.name, message: error.message }));
      return { failure, failedAt: failure ? unit - 1 : null, committed: stage.committed()[0], names: await window.gd.names('q'), first: await window.gd.sha(await stage.read(0, 0)), quota: (await navigator.storage.estimate()).quota };
    });
    t.diagnostic(`with a 6 MiB limit: failed at unit ${limited.failedAt} as ${JSON.stringify(limited.failure)}; estimate().quota = ${limited.quota}`);
    assert.equal(limited.failure?.kind, 'quota');
    assert.deepEqual(limited.names, limited.committed.map(String), 'the part that did not fit left no file');
    assert.equal(limited.first, sha(unitBytes(0, MIB)));
    await cdp.send('Storage.overrideQuotaForOrigin', { origin });
    const resumed = await app.evaluate(async (from) => {
      const stage = await window.gd.stage('q');
      await stage.reconcile();
      await stage.begin({ epoch: 3, planKey: 'p' });
      await stage.write({ track: 0, unit: from, epoch: 3 }, window.gd.unit(from, 1048576));
      return stage.committed()[0].includes(from);
    }, limited.failedAt);
    assert.equal(resumed, true);
    assert.deepEqual(ext.problems, []);
  } finally { await ext.close(); }
});

test('G-stage: only one page at a time can hold the engine lock, and closing that page frees it', async () => {
  const ext = await launchExtension();
  try {
    const first = await openApp(ext);
    const second = await openApp(ext);
    await first.evaluate(() => new Promise((held) => { navigator.locks.request('gdl-engine', () => { held(); return new Promise(() => {}); }); }));
    const tryLock = () => second.evaluate(() => navigator.locks.request('gdl-engine', { ifAvailable: true }, (lock) => Boolean(lock)));
    assert.equal(await tryLock(), false, 'a second page cannot take it');
    await first.close();
    let got = false;
    for (let tries = 0; tries < 50 && !got; tries += 1) { got = await tryLock(); if (!got) await new Promise((r) => setTimeout(r, 100)); }
    assert.equal(got, true, 'closing the holder releases it');
  } finally { await ext.close(); }
});
