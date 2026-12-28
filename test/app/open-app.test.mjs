import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openApp } from '../../extension/src/app/open-app.mjs';

function fakeChrome(tabs) {
  const calls = [];
  return { calls, runtime: { getURL: (path) => `chrome-extension://abc/${path}` },
    tabs: {
      query: async () => tabs,
      create: async (options) => { calls.push(['create', options.url, options.active]); return { id: 9, windowId: 1 }; },
      update: async (id, options) => { calls.push(['update', id, options]); return { id, windowId: 3 }; },
    },
    windows: { update: async (id, options) => { calls.push(['focus', id, options.focused]); } } };
}

test('opens the downloads page when none exists', async () => {
  const chrome = fakeChrome([]);
  assert.equal((await openApp(chrome)).created, true);
  assert.deepEqual(chrome.calls, [['create', 'chrome-extension://abc/app.html', true]]);
});

test('focuses the existing downloads page instead of opening a second engine', async () => {
  const chrome = fakeChrome([{ id: 4, windowId: 3, url: 'chrome-extension://abc/app.html#history' }]);
  assert.equal((await openApp(chrome)).created, false);
  assert.deepEqual(chrome.calls, [['update', 4, { active: true }], ['focus', 3, true]]);
});

test('a route is applied to the existing page, and background opening does not steal focus', async () => {
  const chrome = fakeChrome([{ id: 4, windowId: 3, url: 'chrome-extension://abc/app.html' }]);
  await openApp(chrome, { route: 'settings' });
  assert.deepEqual(chrome.calls[0], ['update', 4, { active: true, url: 'chrome-extension://abc/app.html#settings' }]);
  const quiet = fakeChrome([{ id: 4, windowId: 3, url: 'chrome-extension://abc/app.html' }]);
  await openApp(quiet, { focus: false });
  assert.deepEqual(quiet.calls, []);
  const none = fakeChrome([]);
  await openApp(none, { focus: false });
  assert.deepEqual(none.calls, [['create', 'chrome-extension://abc/app.html', false]]);
});
