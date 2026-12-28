import { test } from 'node:test';
import assert from 'node:assert/strict';
import { LOCALES, STRINGS, translator } from '../../extension/src/app/strings.mjs';

test('every locale defines the same keys with the same placeholders', () => {
  assert.deepEqual(LOCALES, ['en', 'zh-TW']);
  const keys = Object.keys(STRINGS.en).sort();
  assert.ok(keys.length > 60);
  for (const locale of LOCALES) {
    assert.deepEqual(Object.keys(STRINGS[locale]).sort(), keys, locale);
    for (const key of keys) {
      const holes = (text) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
      assert.deepEqual(holes(STRINGS[locale][key]), holes(STRINGS.en[key]), `${locale}:${key}`);
      assert.ok(STRINGS[locale][key].trim(), `${locale}:${key} is empty`);
    }
  }
});

test('translation fills placeholders, falls back to English, and never returns a bare key silently', () => {
  const zh = translator('zh-TW');
  assert.equal(zh('panel.count', { n: 3 }), '這個頁面有 3 支影片');
  assert.equal(translator('en')('panel.count', { n: 3 }), '3 videos on this page');
  assert.equal(translator('fr')('nav.queue'), 'Queue');
  assert.equal(translator('zh-HK')('nav.queue'), '佇列');
  assert.throws(() => zh('no.such.key'), /no\.such\.key/);
});

test('every refusal reason and every job state has words in both languages', () => {
  for (const reason of ['encrypted', 'protected', 'live', 'discontinuity', 'multi-period', 'multiple-init', 'segment-list', 'no-addressing',
    'template', 'too-many-segments', 'url-too-long', 'scheme', 'media-stream', 'no-source', 'platform']) {
    for (const locale of LOCALES) assert.ok(STRINGS[locale][`reason.${reason}`], `${locale} reason.${reason}`);
  }
  for (const state of ['queued', 'resolving', 'downloading', 'assembling', 'exporting', 'completed', 'paused', 'waiting', 'failed', 'canceled']) {
    for (const locale of LOCALES) assert.ok(STRINGS[locale][`state.${state}`], `${locale} state.${state}`);
  }
  for (const wait of ['source', 'permission', 'target', 'quota', 'network']) {
    for (const locale of LOCALES) assert.ok(STRINGS[locale][`wait.${wait}`] && STRINGS[locale][`wait.${wait}.action`], `${locale} wait.${wait}`);
  }
});

test('every reason the parsers can give has words, so no video is refused without saying why', async () => {
  const fs = await import('node:fs');
  const dir = new URL('../../extension/src/', import.meta.url);
  const sources = ['core', 'app'].flatMap((part) => fs.readdirSync(new URL(`${part}/`, dir)).filter((name) => name.endsWith('.mjs')).map((name) => fs.readFileSync(new URL(`${part}/${name}`, dir), 'utf8')));
  const reasons = new Set(sources.flatMap((text) => [...text.matchAll(/unsupported\('([a-z-]+)'|refused\('([a-z-]+)'\)/g)].map((match) => match[1] ?? match[2])));
  assert.ok(reasons.size >= 15, `found ${reasons.size} reasons`);
  for (const reason of reasons) for (const locale of LOCALES) assert.ok(STRINGS[locale][`reason.${reason}`], `${locale} reason.${reason}`);
});
