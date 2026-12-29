// Every way a download can stop has a sentence of its own in both languages, and every
// such sentence in the catalogue of words is one the product can actually show (task 5.2).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { OUTCOMES, VALUE_KEYS, explain, sentence } from '../../extension/src/core/outcome.mjs';
import { LOCALES, STRINGS, translator } from '../../extension/src/app/strings.mjs';

test('every outcome, and every reason that can stand inside one, has words in both languages', () => {
  for (const locale of LOCALES) {
    for (const row of OUTCOMES) for (const key of row.keys) assert.ok(STRINGS[locale][key]?.trim(), `${locale}: ${key} (${row.state}/${row.reason}/${row.detail})`);
    for (const key of VALUE_KEYS) assert.ok(STRINGS[locale][key]?.trim(), `${locale}: ${key}`);
  }
});

test('each sentence comes out whole: no unfilled gap, no bare key, no "undefined", and never the bare word for the state', () => {
  for (const locale of LOCALES) {
    const t = translator(locale);
    for (const row of OUTCOMES) {
      const details = row.reason === 'unsupported' ? ['protected', 'never-heard-of'] : row.reason === 'not-allowed' ? ['private-network', 'never-heard-of'] : row.reason === 'internal' ? ['x is not a function', null] : [row.detail];
      for (const detail of details) {
        const said = sentence(explain({ ...row, detail }), t);
        assert.ok(said.length > 6 && !/[{}]|undefined|null|\b(wait|fail|reason|block)\.[a-z]/.test(said), `${locale} ${row.state}/${row.reason}/${detail}: ${said}`);
        assert.notEqual(said, t('state.failed'));
        assert.notEqual(said, t('state.waiting'));
      }
    }
  }
  const en = translator('en');
  assert.equal(sentence(explain({ state: 'failed', reason: 'unsupported', detail: 'protected' }), en), 'This video cannot be downloaded: it is protected by DRM');
  assert.match(sentence(explain({ state: 'failed', reason: 'invalid-response', detail: 'status-418' }), en), /418/);
  assert.match(sentence(explain({ state: 'failed', reason: 'internal', detail: '<b>boom</b>' }), en), /<b>boom<\/b>/, 'kept as text; the page shows it as text');
  assert.equal(sentence(null, en), null);
});

test('different causes are not given the same sentence, except where the user could not tell them apart or act differently', () => {
  const same = new Map();
  for (const row of OUTCOMES) { const { text } = explain(row); same.set(text, [...(same.get(text) ?? []), `${row.reason}/${row.detail}`]); }
  const shared = [...same].filter(([, rows]) => rows.length > 1).map(([text, rows]) => [text, rows.sort()]).sort();
  assert.deepEqual(shared, [
    ['fail.invalid-response.range', ['invalid-response/range-ignored', 'invalid-response/range-mismatch', 'invalid-response/range-unsatisfiable']],
    ['wait.network', ['network/network', 'network/null']],
    ['wait.source', ['source/access-denied', 'source/null']],
    ['wait.target', ['target/null', 'target/unavailable', 'target/unknown-destination']],
    ['wait.target.failed', ['target/failed', 'target/no-receipt', 'target/size-mismatch']],
  ]);
});

test('the catalogue of words has no sentence about stopping that nothing can show', () => {
  const used = new Set([...OUTCOMES.flatMap((row) => row.keys), ...VALUE_KEYS]);
  const stray = Object.keys(STRINGS.en).filter((key) => /^(wait|fail|reason|block)\./.test(key) && !used.has(key));
  assert.deepEqual(stray, []);
});
