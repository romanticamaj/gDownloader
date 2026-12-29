// The extension's own requests never follow a redirect (core/request-policy.mjs). In an extension, a request the
// browser refuses for redirecting keeps its connection: six of them and the host cannot be reached at all (measured,
// test/e2e/boundary.e2e.mjs). One rule makes such an answer arrive as what it is, a 3xx status, with nothing held.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REDIRECT_RULE_ID, followingFetch, keepRedirectsVisible, watchRedirects } from '../../extension/src/app/own-requests.mjs';

function fakeChrome({ fail = false } = {}) {
  const calls = [];
  return { calls, runtime: { id: 'abcdefghijklmnopabcdefghijklmnop' },
    declarativeNetRequest: { updateSessionRules: async (change) => { calls.push(change); if (fail) throw new Error('rules are not available'); } } };
}

test('one session rule: answers to the extension\'s own requests lose their Location header, and nothing else is touched', async () => {
  const chrome = fakeChrome();
  assert.equal(await keepRedirectsVisible(chrome), true);
  assert.deepEqual(chrome.calls, [{ removeRuleIds: [REDIRECT_RULE_ID], addRules: [{ id: REDIRECT_RULE_ID, priority: 1,
    action: { type: 'modifyHeaders', responseHeaders: [{ header: 'location', operation: 'remove' }] },
    condition: { initiatorDomains: ['abcdefghijklmnopabcdefghijklmnop'], resourceTypes: ['xmlhttprequest'] } }] }]);
  // Asked again (the worker starts many times in a session): the same one rule, replaced.
  await keepRedirectsVisible(chrome);
  assert.deepEqual(chrome.calls[1], chrome.calls[0]);
});

test('where the rule cannot be set the answer is false, not an exception: downloads still work, redirects are refused the old way', async () => {
  assert.equal(await keepRedirectsVisible(fakeChrome({ fail: true })), false);
  assert.equal(await keepRedirectsVisible({ runtime: { id: 'x' } }), false);
});

// Following a redirect: the browser is kept from acting on it (the rule above), the extension's own listener still
// sees where it points (measured in Chromium 161), and the extension asks there itself if the address passes the checks.
function watched({ own = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop', origins = ['https://*/*', 'http://*/*'] } = {}) {
  const listeners = [];
  const granted = { origins, added: [] };
  const chrome = { runtime: { id: 'abcdefghijklmnopabcdefghijklmnop' }, webRequest: { onHeadersReceived: { addListener: (fn, filter, extra) => listeners.push({ fn, filter, extra }) } },
    permissions: { getAll: async () => ({ origins: granted.origins }), onAdded: { addListener: (fn) => granted.added.push(fn) } } };
  const answer = (url, statusCode, location, initiator = own) => listeners.forEach(({ fn }) => fn({ url, statusCode, initiator, type: 'xmlhttprequest', responseHeaders: location === null ? [] : [{ name: 'Location', value: location }] }));
  return { chrome, listeners, answer, granted };
}
const PINNED = { credentials: 'include', redirect: 'error', cache: 'no-store', targetAddressSpace: 'public' };
const reply = (status) => ({ status, ok: status >= 200 && status < 300, cancelled: false, body: { cancel() { this.owner.cancelled = true; return Promise.resolve(); } } });
function origin(table) {
  const calls = [];
  const fetch = async (url, init) => { calls.push([url, init.credentials]); const response = reply(table[url] ?? 404); response.body.owner = response; response.at = url; return response; };
  return { fetch, calls };
}

test('the listener notes where the extension\'s own redirected requests point, and nothing about anyone else\'s', async () => {
  const w = watched();
  const redirects = watchRedirects(w.chrome, { waitMs: 0 });
  await redirects.ready;
  assert.deepEqual([w.listeners[0].filter, w.listeners[0].extra], [{ urls: ['http://*/*', 'https://*/*'], types: ['xmlhttprequest'] }, ['responseHeaders']]);
  w.answer('https://a.example/v/1.mp4', 302, '/store/1.mp4?sig=1');
  w.answer('https://a.example/v/2.mp4', 200, 'https://ignored.example/');
  w.answer('https://a.example/v/3.mp4', 302, 'https://elsewhere.example/3.mp4', 'https://a.example');
  w.answer('https://a.example/v/4.mp4', 307, null);
  assert.equal(await redirects.targetOf('https://a.example/v/1.mp4'), 'https://a.example/store/1.mp4?sig=1', 'a relative address is read against the one that answered');
  for (const url of ['https://a.example/v/2.mp4', 'https://a.example/v/3.mp4', 'https://a.example/v/4.mp4', 'https://a.example/never']) assert.equal(await redirects.targetOf(url), null, url);
  // Bounded: old entries make room.
  for (let i = 0; i < 300; i += 1) w.answer(`https://a.example/n/${i}`, 302, `/m/${i}`);
  assert.equal(await redirects.targetOf('https://a.example/v/1.mp4'), null);
  assert.equal(await redirects.targetOf('https://a.example/n/299'), 'https://a.example/m/299');
});

test('a redirect is followed step by step, each step checked, at most three, and the refused answer is cancelled before the next is asked', async () => {
  const w = watched();
  const redirects = watchRedirects(w.chrome, { waitMs: 0 });
  await redirects.ready;
  const site = origin({ 'http://a.example/v.mp4': 301, 'https://a.example/v.mp4': 302, 'https://node.cdn.example/v.mp4': 206 });
  w.answer('http://a.example/v.mp4', 301, 'https://a.example/v.mp4');
  w.answer('https://a.example/v.mp4', 302, 'https://node.cdn.example/v.mp4');
  const fetch = followingFetch(site.fetch, redirects);
  const response = await fetch('http://a.example/v.mp4', PINNED);
  assert.deepEqual([response.status, response.at], [206, 'https://node.cdn.example/v.mp4']);
  assert.deepEqual(site.calls, [['http://a.example/v.mp4', 'include'], ['https://a.example/v.mp4', 'include'], ['https://node.cdn.example/v.mp4', 'omit']], 'the session does not travel to the other origin');

  // Nowhere known to go, or somewhere not allowed: the 3xx answer is returned as it came.
  const lost = origin({ 'https://a.example/x': 302, 'https://a.example/down': 302 });
  w.answer('https://a.example/down', 302, 'http://a.example/down');
  const refusing = followingFetch(lost.fetch, redirects);
  assert.equal((await refusing('https://a.example/x', PINNED)).status, 302);
  const down = await refusing('https://a.example/down', PINNED);
  assert.deepEqual([down.status, down.cancelled, lost.calls.length], [302, false, 2], 'not followed down to http, and its answer is left for the caller');

  // A circle ends after three steps with the last 3xx.
  const round = origin({ 'https://a.example/1': 302, 'https://a.example/2': 302 });
  w.answer('https://a.example/1', 302, '/2');
  w.answer('https://a.example/2', 302, '/1');
  const circled = await followingFetch(round.fetch, redirects)('https://a.example/1', PINNED);
  assert.deepEqual([circled.status, round.calls.length], [302, 4]);
});

test('without the listener (no permission, another browser) requests go out as they always did', async () => {
  const redirects = watchRedirects({ runtime: { id: 'x' } });
  assert.equal(await redirects.targetOf('https://a.example/x'), null);
  const site = origin({ 'https://a.example/x': 302 });
  assert.equal((await followingFetch(site.fetch, redirects)('https://a.example/x', PINNED)).status, 302);
});

test('the listener is only set once the extension may see some site: before that the browser would only complain, and there is nothing to follow', async () => {
  const w = watched({ origins: [] });
  const redirects = watchRedirects(w.chrome, { waitMs: 0 });
  await redirects.ready;
  assert.equal(w.listeners.length, 0);
  w.granted.origins = ['https://a.example/*'];
  await Promise.all(w.granted.added.map((fn) => fn({ origins: ['https://a.example/*'] })));
  assert.equal(w.listeners.length, 1);
  await Promise.all(w.granted.added.map((fn) => fn({ origins: ['https://b.example/*'] })));
  assert.equal(w.listeners.length, 1, 'set once');
  w.answer('https://a.example/v/1.mp4', 302, '/store/1.mp4');
  assert.equal(await redirects.targetOf('https://a.example/v/1.mp4'), 'https://a.example/store/1.mp4');
});

// Security review of 2026-12-29: text read after a redirect to another origin would have its relative
// addresses resolved, and its standing judged, as if it had come from the address first asked.
test('an answer reached through another origin says so; one that stayed on its origin does not', async () => {
  const w = watched();
  const redirects = watchRedirects(w.chrome, { waitMs: 0 });
  await redirects.ready;
  const site = origin({ 'https://a.example/v.m3u8': 302, 'https://other.example/v.m3u8': 200, 'https://a.example/w.m3u8': 302, 'https://a.example/store/w.m3u8': 200 });
  w.answer('https://a.example/v.m3u8', 302, 'https://other.example/v.m3u8');
  w.answer('https://a.example/w.m3u8', 302, '/store/w.m3u8');
  const fetch = followingFetch(site.fetch, redirects);
  assert.equal((await fetch('https://a.example/v.m3u8', PINNED)).crossedOrigin, true);
  assert.notEqual((await fetch('https://a.example/w.m3u8', PINNED)).crossedOrigin, true);
});
