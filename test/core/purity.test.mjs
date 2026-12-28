import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CORE_FORBIDDEN, coreViolations } from '../../scripts/lib/core-purity.mjs';

const core = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../extension/src/core');

test('core modules contain no browser, network or Node API, even in comments', () => {
  const files = fs.readdirSync(core).filter((name) => name.endsWith('.mjs'));
  assert.ok(files.length >= 4, 'core modules exist');
  for (const name of files) assert.deepEqual(coreViolations(fs.readFileSync(path.join(core, name), 'utf8')), [], name);
});

test('the purity check catches each forbidden family', () => {
  for (const sample of ['chrome.storage.local', 'window.x', 'document.body', 'await fetch(url)', "from 'node:fs'", 'require("x")',
    'process.env', 'navigator.storage', 'new Worker(x)', 'indexedDB.open', 'localStorage.x', 'globalThis.x']) {
    assert.equal(coreViolations(`const a = 1;\n// ${sample}\n`).length, 1, sample);
  }
  assert.deepEqual(coreViolations('const windowSize = documentation + prefetched;'), []);
  assert.ok(CORE_FORBIDDEN.length >= 10);
});
