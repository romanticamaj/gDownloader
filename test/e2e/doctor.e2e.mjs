// The Doctor on the real downloads page (task 4.4): every check runs against this browser —
// the conversion self-test through the real worker — and what is wrong is shown as wrong.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { MOCK_HOSTS, eventually, launchExtension, patched } from './helpers/extension.mjs';

async function world(options = {}) {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'gdl-doctor-'));
  const copy = patched(options);
  const ext = await launchExtension({ profile: path.join(work, 'profile'), dir: copy });
  const app = await ext.open('app.html');
  await app.getByRole('button', { name: 'English' }).click();
  await app.goto(ext.url('app.html#doctor'));
  await app.locator('#app[data-ready="true"]').waitFor();
  const self = { ext, app,
    checks: () => app.locator('.checks li').evaluateAll((items) => Object.fromEntries(items.map((item) => [item.dataset.check, { result: item.dataset.result, name: item.querySelector('strong').textContent, word: item.querySelector('.status').textContent.trim(),
      detail: item.querySelector('p')?.textContent ?? null, buttons: [...item.querySelectorAll('button')].map((button) => button.textContent) }]))),
    async run() {
      await app.getByRole('button', { name: 'Run the checks' }).click();
      return eventually(() => self.checks(), (list) => Object.values(list).every((check) => !['pending', 'running'].includes(check.result)), 60000);
    },
    async close() { await ext.close(); fs.rmSync(copy, { recursive: true, force: true }); fs.rmSync(work, { recursive: true, force: true }); } };
  return self;
}

test('a fresh install: the checks have not run until asked; then each says what it found, and the conversion self-test really converts', async () => {
  const w = await world();
  try {
    const before = await w.checks();
    assert.deepEqual(Object.keys(before), ['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7']);
    assert.ok(Object.values(before).every((check) => check.result === 'pending' && check.word === 'Not run' && check.detail === null), JSON.stringify(before));
    const after = await w.run();
    const brief = Object.fromEntries(Object.entries(after).map(([id, check]) => [id, check.result]));
    assert.equal(brief.d1, 'ok', JSON.stringify(after.d1));
    assert.ok(['ok', 'warn'].includes(brief.d2) && /\d+(\.\d+)? (MB|GB|TB)/.test(after.d2.detail), `free space is stated as measured: ${JSON.stringify(after.d2)}`);
    assert.deepEqual([brief.d3, after.d3.detail], ['warn', 'Files will go to Downloads. The browser will ask once for leave to save there.']);
    assert.equal(brief.d4, 'ok', JSON.stringify(after.d4));
    assert.match(after.d4.detail, /^A test clip was converted to MP4 in \d+ ms\.$/);
    assert.deepEqual([brief.d5, after.d5.detail], ['warn', 'No site is watched. Videos are found when you click the toolbar button on a page.']);
    assert.deepEqual([brief.d6, after.d6.detail], ['ok', 'Nothing is left on disk.']);
    assert.equal(brief.d7, 'ok');
    assert.match(after.d7.detail, /^Chromium \d{3}$/);
    assert.ok(Object.values(after).every((check) => check.word !== 'Not run'));
    // What the run found is said for a screen reader, and the self-test left nothing behind.
    assert.equal(await w.app.locator('#announce').textContent(), '2 checks need attention.');
    assert.deepEqual(await w.app.evaluate(async () => { const names = []; for await (const [name] of (await navigator.storage.getDirectory()).entries()) names.push(name); const stage = await (await navigator.storage.getDirectory()).getDirectoryHandle('stage').catch(() => null);
      if (stage) for await (const [name] of stage.entries()) names.push(`stage/${name}`); return names.filter((name) => name !== 'stage'); }), []);
    assert.deepEqual(w.ext.problems, []);
  } finally { await w.close(); }
});

test('what is wrong is shown as wrong: a forgotten folder, parts that belong to no download (which can be removed), and sites that are watched', async () => {
  const w = await world({ hosts: MOCK_HOSTS, add: ['downloads'] });
  try {
    await w.app.evaluate(async () => {
      await chrome.storage.local.set({ 'destination.default': { backend: 'directory', ref: 'folder-that-was-forgotten' } });
      const stage = await (await navigator.storage.getDirectory()).getDirectoryHandle('stage', { create: true });
      for (const name of ['leftover-1', 'leftover-2']) {
        const dir = await stage.getDirectoryHandle(name, { create: true });
        const file = await (await dir.getFileHandle('index.json', { create: true })).createWritable();
        await file.write('{}'); await file.close();
      }
    });
    const first = await w.run();
    assert.deepEqual([first.d3.result, first.d3.detail], ['fail', 'The chosen folder is no longer known. Choose it again in Settings.']);
    assert.equal(first.d5.result, 'ok', JSON.stringify(first.d5));
    assert.match(first.d5.detail, /^Videos are noticed on (every site|\d+ sites?)\.$/);
    assert.deepEqual([first.d6.result, first.d6.detail, first.d6.buttons], ['warn', '2 sets of parts belong to no download.', ['Remove them']]);
    assert.equal(first.d4.result, 'ok');
    assert.equal(await w.app.locator('#announce').textContent(), '2 checks need attention.');

    // Removing the leftovers runs that check again, and it then passes.
    await w.app.locator('.checks li[data-check="d6"] button').click();
    const cleaned = await eventually(() => w.checks(), (list) => list.d6.result === 'ok', 15000);
    assert.deepEqual([cleaned.d6.result, cleaned.d6.detail, cleaned.d6.buttons], ['ok', 'Nothing is left on disk.', []]);
    assert.deepEqual(await w.app.evaluate(async () => { const names = []; for await (const [name] of (await (await navigator.storage.getDirectory()).getDirectoryHandle('stage')).entries()) names.push(name); return names; }), []);

    // Back to Downloads, with leave to save there: the check passes.
    await w.app.evaluate(() => chrome.storage.local.set({ 'destination.default': { backend: 'downloads', folder: 'Videos' } }));
    const again = await w.run();
    assert.deepEqual([again.d3.result, again.d3.detail], ['ok', 'Files go to Downloads/Videos.']);
    assert.equal(await w.app.locator('#announce').textContent(), 'All checks passed.');
    assert.deepEqual(w.ext.problems, []);
  } finally { await w.close(); }
});
