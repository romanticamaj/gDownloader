import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sitePattern, summarizeAccess } from '../../extension/src/core/site-access.mjs';
import { installSiteAccess, senderAllowed, siteAccess, unwatchAllSites, unwatchSite, watchAllSites, watchSite } from '../../extension/src/app/site-access.mjs';

const ID = 'ext-id';
function event() { const listeners = []; return { addListener: (fn) => listeners.push(fn), fire: (...args) => Promise.all(listeners.map((fn) => fn(...args))) }; }
function fakeChrome({ origins = [], grant = true } = {}) {
  const log = [];
  const granted = new Set(origins);
  const data = {};
  const chrome = { log, granted, data, runtime: { id: ID },
    permissions: {
      request: async ({ origins: asked }) => { log.push(['request', asked]); if (grant) asked.forEach((item) => granted.add(item)); return grant; },
      remove: async ({ origins: gone }) => { log.push(['remove', gone]); gone.forEach((item) => granted.delete(item)); return true; },
      getAll: async () => ({ origins: [...granted] }),
      contains: async ({ origins: asked }) => asked.every((pattern) => granted.has(pattern) || granted.has(`${pattern.split('://')[0]}://*/*`)),
      onAdded: event(), onRemoved: event() },
    scripting: { registered: [],
      getRegisteredContentScripts: async () => chrome.scripting.registered, registerContentScripts: async (scripts) => { chrome.scripting.registered = scripts; log.push(['register', scripts[0].matches]); },
      updateContentScripts: async (scripts) => { chrome.scripting.registered = scripts; log.push(['update', scripts[0].matches]); }, unregisterContentScripts: async () => { chrome.scripting.registered = []; log.push(['unregister']); },
      executeScript: async (options) => { log.push(['inject', options.target.tabId, options.target.allFrames, options.files]); return []; } },
    tabs: { all: [], query: async ({ url }) => { log.push(['query', url]); return chrome.tabs.all.filter((tab) => tab.url); }, get: async (id) => chrome.tabs.all.find((tab) => tab.id === id) ?? Promise.reject(new Error('No tab')),
      sendMessage: async (id, message) => { log.push(['tell', id, message.type]); } },
    storage: { session: { get: async (key) => (key === null ? structuredClone(data) : key in data ? { [key]: data[key] } : {}), remove: async (keys) => { for (const key of [].concat(keys)) delete data[key]; } } },
    action: { setBadgeText: async ({ tabId, text }) => { log.push(['badge', tabId, text]); } } };
  return chrome;
}

test('a site is its scheme and host; ports, paths and anything that is not a web page are left out', () => {
  assert.equal(sitePattern('https://learn.example:8443/watch?v=1#t'), 'https://learn.example/*');
  assert.equal(sitePattern('http://[::1]:8080/'), 'http://[::1]/*');
  assert.equal(sitePattern('https://xn--fsq.example/'), 'https://xn--fsq.example/*');
  for (const url of ['chrome://extensions', 'file:///tmp/a.html', 'about:blank', 'chrome-extension://abc/panel.html', 'not a url', '', null]) assert.equal(sitePattern(url), null, String(url));
});

test('granted access is summarised as "all sites" or a list of hosts', () => {
  assert.deepEqual(summarizeAccess(['https://learn.example/*', 'http://learn.example/*', 'https://video.example/*', 'chrome://favicon/*']), { all: false, sites: ['learn.example', 'video.example'] });
  assert.deepEqual(summarizeAccess(['http://*/*', 'https://*/*', 'https://learn.example/*']), { all: true, sites: ['learn.example'] });
  assert.equal(summarizeAccess(['<all_urls>']).all, true);
  assert.equal(summarizeAccess(['*://*/*']).all, true);
  assert.equal(summarizeAccess(['https://*/*']).all, false, 'half of the web is not all of it');
  assert.deepEqual(summarizeAccess(['https://*.example.org/*']), { all: false, sites: ['*.example.org'] });
  assert.deepEqual(summarizeAccess(undefined), { all: false, sites: [] });
});

test('watching a site asks for that site only, and says whether the user agreed', async () => {
  const chrome = fakeChrome();
  assert.deepEqual(await watchSite(chrome, 'https://learn.example:8443/watch'), { granted: true });
  assert.deepEqual(chrome.log, [['request', ['https://learn.example/*']]]);
  assert.deepEqual(await watchSite(fakeChrome({ grant: false }), 'https://learn.example/'), { granted: false, reason: 'declined' });
  const none = fakeChrome();
  assert.deepEqual(await watchSite(none, 'chrome://settings'), { granted: false, reason: 'not-a-site' });
  assert.deepEqual(none.log, [], 'nothing is asked for a page that cannot be watched');
  const all = fakeChrome();
  assert.deepEqual(await watchAllSites(all), { granted: true });
  assert.deepEqual(all.log, [['request', ['http://*/*', 'https://*/*']]]);
});

test('watching stops per site, or for all sites at once; a single site cannot be carved out of "all sites"', async () => {
  const chrome = fakeChrome({ origins: ['https://learn.example/*', 'http://learn.example/*', 'https://video.example/*'] });
  assert.deepEqual(await siteAccess(chrome), { all: false, sites: ['learn.example', 'video.example'] });
  assert.deepEqual(await unwatchSite(chrome, 'learn.example'), { removed: true });
  assert.deepEqual(chrome.log.at(-1), ['remove', ['https://learn.example/*', 'http://learn.example/*']]);
  assert.deepEqual(await siteAccess(chrome), { all: false, sites: ['video.example'] });
  assert.deepEqual(await unwatchSite(chrome, 'never.example'), { removed: false, reason: 'not-watched' });

  const everything = fakeChrome({ origins: ['http://*/*', 'https://*/*', 'https://video.example/*'] });
  assert.deepEqual(await unwatchSite(everything, 'other.example'), { removed: false, reason: 'all-sites' });
  assert.deepEqual(await unwatchAllSites(everything), { removed: true });
  assert.deepEqual(await siteAccess(everything), { all: false, sites: ['video.example'] }, 'a site allowed by name stays');
});

test('when access is given, the page scripts start on that site\'s open tabs without a reload', async () => {
  const chrome = fakeChrome({ origins: ['https://learn.example/*'] });
  chrome.tabs.all = [{ id: 3, url: 'https://learn.example/a' }, { id: 4, url: 'https://learn.example/b' }];
  const access = installSiteAccess(chrome);
  await chrome.permissions.onAdded.fire({ origins: ['https://learn.example/*'] });
  await access.idle();
  assert.deepEqual(chrome.log, [['register', ['https://learn.example/*']], ['query', ['https://learn.example/*']],
    ['inject', 3, true, ['src/content/detect.js', 'src/content/overlay.js', 'src/content/page.js']], ['inject', 4, true, ['src/content/detect.js', 'src/content/overlay.js', 'src/content/page.js']]]);
  chrome.log.length = 0;
  await chrome.permissions.onAdded.fire({ permissions: ['downloads'] });
  await access.idle();
  assert.deepEqual(chrome.log.filter((entry) => entry[0] === 'inject'), [], 'another kind of permission starts nothing');
});

test('when access is taken away, the site\'s tabs are forgotten and their page scripts told to stop', async () => {
  const chrome = fakeChrome({ origins: ['https://video.example/*'] });
  // Tab 3 was on the site that is no longer allowed: the browser no longer tells its address. Tab 4 is still allowed.
  chrome.tabs.all = [{ id: 3 }, { id: 4, url: 'https://video.example/b' }];
  Object.assign(chrome.data, { 'badge:3': { 0: 2 }, 'observed:3': [{ url: 'https://learn.example/a.m3u8' }], 'focus:3': { key: 'k' }, 'badge:4': { 0: 1 }, 'observed:4': [], 'badge:9': { 0: 1 }, 'ui.other': 1 });
  chrome.scripting.registered = [{ id: 'gdl-page', matches: ['https://learn.example/*', 'https://video.example/*'] }];
  const access = installSiteAccess(chrome);
  await chrome.permissions.onRemoved.fire({ origins: ['https://learn.example/*'] });
  await access.idle();
  assert.deepEqual(Object.keys(chrome.data).sort(), ['badge:4', 'observed:4', 'ui.other'], 'tab 3 and the closed tab 9 are forgotten; tab 4 is untouched');
  assert.deepEqual(chrome.log.filter((entry) => ['update', 'tell', 'badge'].includes(entry[0])), [['update', ['https://video.example/*']], ['badge', 3, ''], ['tell', 3, 'stand-down']]);
});

test('a message from a page script counts only while its site is allowed', async () => {
  const chrome = fakeChrome({ origins: ['https://learn.example/*'] });
  const sender = (extra) => ({ id: ID, tab: { id: 3 }, frameId: 0, origin: 'https://learn.example', url: 'https://learn.example/watch', ...extra });
  assert.equal(await senderAllowed(chrome, sender()), true);
  assert.equal(await senderAllowed(chrome, sender({ origin: 'https://other.example', url: 'https://other.example/' })), false, 'access was revoked, or never given');
  assert.equal(await senderAllowed(chrome, sender({ id: 'someone-else' })), false);
  assert.equal(await senderAllowed(chrome, sender({ tab: undefined })), false);
  assert.equal(await senderAllowed(chrome, sender({ origin: undefined, url: 'about:srcdoc' })), false, 'no origin to check');
  assert.equal(await senderAllowed(chrome, sender({ origin: undefined })), true, 'older browsers give only the address');
  assert.equal(await senderAllowed(chrome, sender({ origin: 'null', url: 'data:text/html,x' })), false);
});
