import { test } from 'node:test';
import assert from 'node:assert/strict';
import { installBadge } from '../../extension/src/app/badge.mjs';
import { openPanel } from '../../extension/src/app/open-panel.mjs';
import { syncSiteScripts } from '../../extension/src/app/site-scripts.mjs';

const ID = 'ext-id';
function event() { const listeners = []; return { addListener: (fn) => listeners.push(fn), fire: (...args) => listeners.map((fn) => fn(...args)) }; }
function fakeChrome() {
  const data = {};
  const badge = {};
  const slow = () => new Promise((resolve) => setTimeout(resolve, 1));
  return { data, badge, runtime: { id: ID, getURL: (path) => `chrome-extension://${ID}/${path}`, sendMessage: async () => { throw new Error('no receiver'); } },
    storage: { session: {
      get: async (key) => { await slow(); return key in data ? { [key]: structuredClone(data[key]) } : {}; },
      set: async (items) => { await slow(); Object.assign(data, structuredClone(items)); },
      remove: async (key) => { delete data[key]; } } },
    action: { setBadgeText: async ({ tabId, text }) => { badge[tabId] = text; }, setBadgeBackgroundColor: async () => {} },
    tabs: { onRemoved: event() }, webRequest: { onHeadersReceived: event() } };
}
const from = (tabId, frameId, id = ID) => ({ id, frameId, tab: tabId === null ? undefined : { id: tabId } });
const count = (n) => ({ type: 'frame-videos', count: n });

test('the badge shows how many videos the frames of a tab report, and nothing when there are none', async () => {
  const chrome = fakeChrome();
  const badge = installBadge(chrome);
  assert.equal(badge.handle(count(2), from(5, 0)), true);
  badge.handle(count(1), from(5, 7));
  badge.handle(count(4), from(6, 0));
  await badge.idle();
  assert.deepEqual(chrome.badge, { 5: '3', 6: '4' });
  badge.handle(count(0), from(5, 7));
  badge.handle(count(0), from(5, 0));
  await badge.idle();
  assert.equal(chrome.badge[5], '');
});

test('reports arriving together are all counted', async () => {
  const chrome = fakeChrome();
  const badge = installBadge(chrome);
  for (let frame = 0; frame < 6; frame += 1) badge.handle(count(1), from(5, frame));
  await badge.idle();
  assert.equal(chrome.badge[5], '6');
});

test('a new page starts from zero, and a closed tab leaves nothing behind', async () => {
  const chrome = fakeChrome();
  const badge = installBadge(chrome);
  badge.handle(count(2), from(5, 0));
  badge.handle(count(1), from(5, 3));
  await badge.idle();
  chrome.webRequest.onHeadersReceived.fire({ tabId: 5, type: 'main_frame', frameId: 0 });
  await badge.idle();
  assert.equal(chrome.badge[5], '');
  badge.handle(count(1), from(5, 0));
  await badge.idle();
  assert.equal(chrome.badge[5], '1', 'the old frame is gone from the sum');
  chrome.tabs.onRemoved.fire(5);
  await badge.idle();
  assert.deepEqual(Object.keys(chrome.data), []);
});

test('only this extension\'s page scripts are believed, and only sensible numbers', async () => {
  const chrome = fakeChrome();
  const badge = installBadge(chrome);
  assert.equal(badge.handle(count(2), from(5, 0, 'other-extension')), false);
  assert.equal(badge.handle(count(2), from(null, 0)), false, 'not from a tab');
  assert.equal(badge.handle({ type: 'something-else', count: 2 }, from(5, 0)), false);
  for (const bad of [-1, 1.5, '3', null, NaN]) badge.handle(count(bad), from(5, 1));
  badge.handle(count(999), from(5, 2));
  await badge.idle();
  assert.equal(chrome.badge[5], '32', 'one frame cannot claim more than the sensor reports');
});

test('the on-video button opens the toolbar panel on that video, or a window when the panel cannot open', async () => {
  const calls = [];
  const chrome = fakeChrome();
  chrome.action.openPopup = async (options) => { calls.push(['popup', options]); };
  chrome.windows = { create: async (options) => { calls.push(['window', options]); return { id: 9 }; } };
  assert.deepEqual(await openPanel(chrome, { tabId: 5, windowId: 2, focus: '0:DOC:v1:1' }), { how: 'popup' });
  assert.deepEqual(chrome.data['focus:5'].key, '0:DOC:v1:1');
  assert.deepEqual(calls, [['popup', { windowId: 2 }]]);
  chrome.action.openPopup = async () => { throw new Error('Browser window has no toolbar'); };
  assert.deepEqual(await openPanel(chrome, { tabId: 5, windowId: 2, focus: 'k&x=1' }), { how: 'window' });
  assert.equal(calls[1][1].type, 'popup');
  assert.equal(calls[1][1].url, `chrome-extension://${ID}/panel.html?tab=5&focus=k%26x%3D1`);
});

test('page scripts are registered for exactly the sites the user allowed', async () => {
  const log = [];
  let registered = [];
  const chrome = { permissions: { getAll: async () => ({ origins: ['https://learn.example/*', 'chrome://favicon/*', 'http://*.video.example/*'] }) },
    scripting: { getRegisteredContentScripts: async () => registered, registerContentScripts: async (scripts) => { log.push(['register', scripts]); registered = scripts; },
      updateContentScripts: async (scripts) => { log.push(['update', scripts]); }, unregisterContentScripts: async (filter) => { log.push(['unregister', filter]); registered = []; } } };
  await syncSiteScripts(chrome);
  assert.equal(log[0][0], 'register');
  const [script] = log[0][1];
  assert.deepEqual([script.matches, script.allFrames, script.runAt, script.js], [['https://learn.example/*', 'http://*.video.example/*'], true, 'document_idle', ['src/content/detect.js', 'src/content/overlay.js', 'src/content/page.js']]);
  await syncSiteScripts(chrome);
  assert.equal(log[1][0], 'update');
  chrome.permissions.getAll = async () => ({ origins: [] });
  await syncSiteScripts(chrome);
  assert.deepEqual(log[2], ['unregister', { ids: [script.id] }]);
  await syncSiteScripts(chrome);
  assert.equal(log.length, 3, 'nothing to remove twice');
});
