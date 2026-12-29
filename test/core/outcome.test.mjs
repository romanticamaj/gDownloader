// Why a download stopped and what can be done about it, for every outcome the engine,
// the converter and the save backends can produce (task 5.2; LEASE-03, E14, E17).
// The words themselves are checked in test/app/outcome-words.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OUTCOMES, explain } from '../../extension/src/core/outcome.mjs';

const of = (state, reason, detail = null) => explain({ state, reason, detail });

test('a waiting download names exactly what is missing and the one thing that resolves it', () => {
  const rows = [
    // reason, detail, text, action, does
    ['source', 'access-denied', 'wait.source', 'wait.source.action', 'reopen'],
    ['source', 'not-found', 'wait.source.not-found', 'wait.source.action', 'reopen'],
    ['source', 'expired', 'wait.source.expired', 'wait.source.action', 'reopen'],
    ['source', 'source-gone', 'wait.source.source-gone', 'wait.source.action', 'reopen'],
    ['source', 'not-same-video', 'wait.source.not-same-video', 'wait.source.action', 'reopen'],
    ['source', 'content-changed', 'wait.source.content-changed', 'wait.source.action', 'reopen'],
    ['source', 'layout-changed', 'wait.source.layout-changed', 'wait.source.action', 'reopen'],
    ['source', 'no-proof', 'wait.source.no-proof', 'wait.source.action', 'reopen'],
    ['source', 'nothing-saved', 'wait.source.nothing-saved', 'wait.source.action', 'reopen'],
    ['permission', 'https://cdn.example', 'wait.permission', 'wait.permission.action', 'allow-site'],
    ['permission', 'downloads', 'wait.permission.downloads', 'wait.permission.downloads.action', 'allow-downloads'],
    ['permission', 'folder', 'wait.permission.folder', 'wait.permission.folder.action', 'allow-folder'],
    ['target', 'unavailable', 'wait.target', 'wait.target.action', 'settings'],
    ['target', 'folder-forgotten', 'wait.target.folder-forgotten', 'wait.target.folder-forgotten.action', 'settings'],
    ['target', 'locked', 'wait.target.locked', 'wait.retry.action', 'retry'],
    ['target', 'canceled', 'wait.target.canceled', 'wait.target.canceled.action', 'retry'],
    ['target', 'interrupted', 'wait.target.interrupted', 'wait.target.interrupted.action', 'retry'],
    ['target', 'blocked', 'wait.target.blocked', 'wait.retry.action', 'retry'],
    ['target', 'failed', 'wait.target.failed', 'wait.target.interrupted.action', 'retry'],
    ['target', 'no-receipt', 'wait.target.failed', 'wait.target.interrupted.action', 'retry'],
    ['target', 'size-mismatch', 'wait.target.failed', 'wait.target.interrupted.action', 'retry'],
    ['target', 'unknown-destination', 'wait.target', 'wait.target.action', 'settings'],
    ['quota', null, 'wait.quota', 'wait.retry.action', 'retry'],
    ['quota', 'disk', 'wait.quota.disk', 'wait.retry.action', 'retry'],
    ['quota', 'space', 'wait.quota.space', 'wait.retry.action', 'retry'],
    ['quota', 'convert', 'wait.quota.convert', 'wait.retry.action', 'retry'],
    ['network', null, 'wait.network', 'wait.retry.action', 'retry'],
    ['network', 'network', 'wait.network', 'wait.retry.action', 'retry'],
    ['network', 'rate-limit', 'wait.network.rate-limit', 'wait.retry.action', 'retry'],
  ];
  for (const [reason, detail, text, action, does] of rows) {
    const found = of('waiting', reason, detail);
    assert.deepEqual([found.text, found.action, found.does], [text, action, does], `${reason}/${detail}`);
    assert.equal(found.tone, 'attention');
  }
  // Only a source gets the note about reopening; only an identity doubt offers starting over beside it.
  assert.equal(of('waiting', 'source', 'access-denied').help, 'wait.source.help');
  assert.equal(of('waiting', 'network').help, null);
  assert.equal(of('waiting', 'source', 'nothing-saved').help, null, 'nothing will continue by itself there');
  for (const detail of ['not-same-video', 'content-changed', 'layout-changed', 'no-proof']) assert.equal(of('waiting', 'source', detail).restart, true, detail);
  for (const detail of ['access-denied', 'not-found', 'expired', 'source-gone', 'nothing-saved']) assert.equal(of('waiting', 'source', detail).restart, false, detail);
});

test('a failed download says what failed; trying again is offered only where it can help, starting over where the saved parts cannot be continued', () => {
  const rows = [
    // reason, detail, text, again
    ['unsupported', 'protected', 'fail.unsupported', null],
    ['not-allowed', 'private-network', 'fail.not-allowed', null],
    ['assembly', 'failed', 'fail.assembly', 'retry'],
    ['assembly', 'unsupported-codec', 'fail.assembly.unsupported-codec', null],
    ['invalid-response', 'range-ignored', 'fail.invalid-response.range', 'restart'],
    ['invalid-response', 'range-mismatch', 'fail.invalid-response.range', 'restart'],
    ['invalid-response', 'range-unsatisfiable', 'fail.invalid-response.range', 'restart'],
    ['invalid-response', 'too-large', 'fail.invalid-response.too-large', null],
    ['invalid-response', 'invalid', 'fail.invalid-response', 'retry'],
    ['invalid-response', 'status-400', 'fail.invalid-response.status', 'retry'],
    ['stage-lost', null, 'fail.stage-lost', 'restart'],
    ['internal', 'x is not a function', 'fail.internal', 'retry'],
    ['content-changed', null, 'fail.content-changed', 'restart'],
    ['layout-changed', null, 'fail.layout-changed', 'restart'],
    ['no-range', null, 'fail.no-range', 'restart'],
  ];
  for (const [reason, detail, text, again] of rows) {
    const found = of('failed', reason, detail);
    assert.deepEqual([found.text, found.again], [text, again], `${reason}/${detail}`);
    assert.equal(found.tone, 'bad');
  }
  assert.deepEqual(of('failed', 'unsupported', 'protected').values, { reason: { key: 'reason.protected' } }, 'the reason is words of its own');
  assert.deepEqual(of('failed', 'unsupported', 'something-new').values, { reason: { key: 'reason.unknown' } });
  assert.deepEqual(of('failed', 'invalid-response', 'status-400').values, { status: '400' });
  assert.deepEqual(of('failed', 'internal', 'x is not a function').values, { detail: 'x is not a function' });
});

test('what was not foreseen still gets a sentence of its kind, and text from outside never becomes a key', () => {
  assert.deepEqual([of('failed', 'brand-new').text, of('failed', 'brand-new').again], ['fail.unknown', 'retry']);
  assert.deepEqual([of('failed', null).text], ['fail.unknown']);
  assert.equal(of('waiting', 'source', 'never-heard-of').text, 'wait.source');
  assert.equal(of('waiting', 'source', '__proto__').text, 'wait.source');
  assert.equal(of('waiting', 'quota', 'constructor').text, 'wait.quota');
  assert.equal(of('failed', 'invalid-response', 'status-<b>').text, 'fail.invalid-response');
  assert.equal(of('failed', 'assembly', 'toString').text, 'fail.assembly');
  assert.equal(of('waiting', 'made-up').text, 'wait.unknown');
  assert.equal(of('completed', null), null);
  assert.equal(of('downloading', null), null);
});

test('the catalogue lists every outcome once, each with the keys it uses', () => {
  assert.ok(OUTCOMES.length >= 40);
  assert.equal(new Set(OUTCOMES.map((row) => `${row.state}/${row.reason}/${row.detail}`)).size, OUTCOMES.length);
  for (const row of OUTCOMES) {
    const found = explain(row);
    assert.ok(found && typeof found.text === 'string', `${row.state}/${row.reason}/${row.detail}`);
    assert.deepEqual(row.keys, [found.text, found.action, found.help].filter(Boolean));
  }
});

test('a part the server sends elsewhere stops the download with that said, and offers nothing that would end the same way', () => {
  const found = explain({ state: 'failed', reason: 'not-allowed', detail: 'redirect' });
  assert.deepEqual([found.text, found.values, found.again, found.restart], ['fail.not-allowed', { reason: { key: 'block.redirect' } }, null, false]);
});
