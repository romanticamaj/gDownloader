import { test } from 'node:test';
import assert from 'node:assert/strict';
import { HEIGHTS, loadPrefs, resolveMode, savePref } from '../../extension/src/app/prefs.mjs';

// How downloads behave until the user says otherwise: two at a time, the best quality, no notices.
const DEFAULTS = { parallel: 2, maxHeight: null, notify: false };
const fakeStorage = (data = {}) => ({ data, async get(keys) { return Object.fromEntries(keys.filter((key) => key in data).map((key) => [key, data[key]])); }, async set(items) { Object.assign(data, items); } });

test('first run follows the browser language and the system theme', async () => {
  assert.deepEqual(await loadPrefs(fakeStorage(), { uiLanguage: 'zh-TW' }), { locale: 'zh-TW', modePreference: 'system', ...DEFAULTS });
  assert.deepEqual(await loadPrefs(fakeStorage(), { uiLanguage: 'zh-HK' }), { locale: 'zh-TW', modePreference: 'system', ...DEFAULTS });
  assert.deepEqual(await loadPrefs(fakeStorage(), { uiLanguage: 'de' }), { locale: 'en', modePreference: 'system', ...DEFAULTS });
});

test('saved choices win, and stored junk is ignored instead of trusted', async () => {
  const storage = fakeStorage();
  await savePref(storage, 'locale', 'en');
  await savePref(storage, 'modePreference', 'light');
  assert.deepEqual(await loadPrefs(storage, { uiLanguage: 'zh-TW' }), { locale: 'en', modePreference: 'light', ...DEFAULTS });
  assert.deepEqual(await loadPrefs(fakeStorage({ 'ui.locale': 'xx', 'ui.mode': '<b>' }), { uiLanguage: 'zh-TW' }), { locale: 'zh-TW', modePreference: 'system', ...DEFAULTS });
  await assert.rejects(savePref(storage, 'modePreference', 'neon'), /neon/);
  await assert.rejects(savePref(storage, 'volume', 3), /volume/);
});

test('the system preference resolves to a concrete theme', () => {
  assert.deepEqual([resolveMode('system', true), resolveMode('system', false), resolveMode('light', true), resolveMode('dark', false)], ['dark', 'light', 'light', 'dark']);
});

test('how many downloads run together, the preferred quality and notices are kept; anything else stored or asked for is refused', async () => {
  const storage = fakeStorage();
  await savePref(storage, 'parallel', 3);
  await savePref(storage, 'maxHeight', 720);
  await savePref(storage, 'notify', true);
  assert.deepEqual(await loadPrefs(storage, { uiLanguage: 'en' }), { locale: 'en', modePreference: 'system', parallel: 3, maxHeight: 720, notify: true });
  await savePref(storage, 'maxHeight', null);
  assert.equal((await loadPrefs(storage, { uiLanguage: 'en' })).maxHeight, null, 'back to the best available');
  assert.deepEqual(HEIGHTS, [2160, 1440, 1080, 720, 480, 360]);
  for (const [name, value] of [['parallel', 0], ['parallel', 4], ['parallel', '2'], ['maxHeight', 719], ['maxHeight', '720'], ['notify', 'yes'], ['notify', 1]]) await assert.rejects(savePref(storage, name, value), new RegExp(name));
  const junk = fakeStorage({ 'engine.parallel': 99, 'quality.maxHeight': '4k', 'notify.enabled': 'true' });
  assert.deepEqual(await loadPrefs(junk, { uiLanguage: 'en' }), { locale: 'en', modePreference: 'system', ...DEFAULTS });
});
