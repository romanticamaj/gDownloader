import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadPrefs, resolveMode, savePref } from '../../extension/src/app/prefs.mjs';

const fakeStorage = (data = {}) => ({ data, async get(keys) { return Object.fromEntries(keys.filter((key) => key in data).map((key) => [key, data[key]])); }, async set(items) { Object.assign(data, items); } });

test('first run follows the browser language and the system theme', async () => {
  assert.deepEqual(await loadPrefs(fakeStorage(), { uiLanguage: 'zh-TW' }), { locale: 'zh-TW', modePreference: 'system' });
  assert.deepEqual(await loadPrefs(fakeStorage(), { uiLanguage: 'zh-HK' }), { locale: 'zh-TW', modePreference: 'system' });
  assert.deepEqual(await loadPrefs(fakeStorage(), { uiLanguage: 'de' }), { locale: 'en', modePreference: 'system' });
});

test('saved choices win, and stored junk is ignored instead of trusted', async () => {
  const storage = fakeStorage();
  await savePref(storage, 'locale', 'en');
  await savePref(storage, 'modePreference', 'light');
  assert.deepEqual(await loadPrefs(storage, { uiLanguage: 'zh-TW' }), { locale: 'en', modePreference: 'light' });
  assert.deepEqual(await loadPrefs(fakeStorage({ 'ui.locale': 'xx', 'ui.mode': '<b>' }), { uiLanguage: 'zh-TW' }), { locale: 'zh-TW', modePreference: 'system' });
  await assert.rejects(savePref(storage, 'modePreference', 'neon'), /neon/);
  await assert.rejects(savePref(storage, 'volume', 3), /volume/);
});

test('the system preference resolves to a concrete theme', () => {
  assert.deepEqual([resolveMode('system', true), resolveMode('system', false), resolveMode('light', true), resolveMode('dark', false)], ['dark', 'light', 'light', 'dark']);
});
