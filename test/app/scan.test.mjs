import { test } from 'node:test';
import assert from 'node:assert/strict';
import { scanTab } from '../../extension/src/app/scan.mjs';

const snapshot = { documentId: 'd', url: 'https://site.example/', top: true, hints: {}, videos: [{ id: 'v1', epoch: 1, currentSrc: 'https://cdn.example/a.mp4', rect: { x: 0, y: 0, width: 10, height: 10 }, visible: true }] };

test('scanning installs the sensor in every frame, then reads and classifies what it reports', async () => {
  const calls = [];
  const chrome = { scripting: { async executeScript(options) { calls.push(options); return options.files ? [] : [{ frameId: 0, result: snapshot }, { frameId: 4, result: null }]; } } };
  const scan = await scanTab(chrome, 12);
  assert.deepEqual(calls.map((call) => [call.target, call.files ?? typeof call.func]), [[{ tabId: 12, allFrames: true }, ['src/content/detect.js']], [{ tabId: 12, allFrames: true }, 'function']]);
  assert.equal(scan.ok, true);
  assert.deepEqual(scan.candidates.map((item) => [item.key, item.source.state]), [['0:d:v1:1', 'ready']]);
});

test('a page the extension may not read is reported as such, not as "no videos"', async () => {
  const chrome = { scripting: { async executeScript() { throw new Error('Cannot access contents of the page. Extension manifest must request permission to access the respective host.'); } } };
  assert.deepEqual(await scanTab(chrome, 3), { ok: false, reason: 'no-access', candidates: [], resources: [] });
});
