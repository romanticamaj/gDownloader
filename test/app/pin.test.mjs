import { test } from 'node:test';
import assert from 'node:assert/strict';
import { canPin, pinningFetch } from '../../extension/src/app/pin.mjs';

// A browser that knows the option checks its value; one that does not ignores it.
class Knows { constructor(url, init = {}) { if ('targetAddressSpace' in init && !['public', 'local', 'loopback', 'unknown'].includes(init.targetAddressSpace)) throw new TypeError('bad enum'); } }
class Ignores { constructor() {} }
class Broken { constructor() { throw new Error('no requests here'); } }

test('whether the browser enforces the pin is found out by asking it, not by its version', () => {
  assert.deepEqual([canPin(Knows), canPin(Ignores), canPin(Broken), canPin(undefined)], [true, false, false, false]);
});

test('where the browser cannot enforce the pin, a pinned request is not made at all', async () => {
  const made = [];
  const inner = async (url, init) => { made.push([url, init?.targetAddressSpace ?? null]); return 'answer'; };
  const old = pinningFetch(inner, Ignores);
  await assert.rejects(() => old('https://rebind.example/x', { targetAddressSpace: 'public' }), TypeError);
  assert.equal(await old('http://nas.local/x', {}), 'answer', 'an unpinned request is unaffected');
  assert.equal(await pinningFetch(inner, Knows)('https://site.example/x', { targetAddressSpace: 'public' }), 'answer');
  assert.deepEqual(made, [['http://nas.local/x', null], ['https://site.example/x', 'public']]);
});
