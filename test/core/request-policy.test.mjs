import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPrivateHost, redirectInit, requestInit, requestPolicy } from '../../extension/src/core/request-policy.mjs';

const page = 'https://site.example/watch';
const SESSION = { allowed: true, credentials: 'include', redirect: 'error', addressSpace: 'public' };
const ANONYMOUS = { allowed: true, credentials: 'omit', redirect: 'error', addressSpace: 'public' };

test('the user\'s session goes only to the origin of the page that holds the video', () => {
  assert.deepEqual(requestPolicy('https://site.example/v/a.m3u8', { namedBy: page }), SESSION);
  assert.deepEqual(requestPolicy('https://site.example/v/a.m3u8', { namedBy: page, observed: true }), SESSION);
  assert.deepEqual(requestPolicy('https://site.example:8443/a', { namedBy: page, observed: true }), ANONYMOUS, 'another port is another origin');
  assert.deepEqual(requestPolicy('http://site.example/a', { namedBy: page, observed: true }), ANONYMOUS, 'another scheme is another origin');
});

test('seeing the browser load an address allows asking again, but not with the session', () => {
  assert.deepEqual(requestPolicy('https://bank.example/transfer?to=x', { namedBy: page, observed: true }), ANONYMOUS,
    'a page can make the browser request anything; that does not make the request the user\'s wish');
});

test('an address on another origin that was only named is not requested at all', () => {
  for (const target of ['https://bank.example/transfer?to=x', 'http://localhost:8080/admin', 'http://192.168.1.1/x', 'http://169.254.169.254/latest/meta-data',
    'https://rebind.attacker.example/x', 'http://[::1]/x']) {
    assert.deepEqual(requestPolicy(target, { namedBy: page }), { allowed: false, reason: 'unobserved' }, target);
  }
  assert.deepEqual(requestPolicy('https://cdn.example/a', {}), { allowed: false, reason: 'unobserved' });
  assert.deepEqual(requestPolicy('https://cdn.example/a', { namedBy: 'about:blank' }), { allowed: false, reason: 'unobserved' });
});

test('no request follows a redirect: where it would land was never checked', () => {
  for (const options of [{ namedBy: page }, { namedBy: page, observed: true }, { namedBy: 'https://other.example/', observed: true }]) {
    assert.equal(requestPolicy('https://site.example/a', options).redirect, 'error');
  }
});

test('what a playlist names inherits the playlist\'s own standing, and only on the playlist\'s origin', () => {
  const playlist = 'https://cdn.example/v/master.m3u8';
  assert.deepEqual(requestPolicy('https://cdn.example/v/seg-1.ts', { namedBy: playlist, parent: ANONYMOUS }), ANONYMOUS);
  assert.deepEqual(requestPolicy('https://cdn.example/v/seg-1.ts', { namedBy: playlist, parent: SESSION }), SESSION);
  assert.deepEqual(requestPolicy('https://elsewhere.example/seg-1.ts', { namedBy: playlist, parent: SESSION }), { allowed: false, reason: 'unobserved' });
  assert.deepEqual(requestPolicy('https://elsewhere.example/seg-1.ts', { namedBy: playlist, parent: SESSION, observed: true }), ANONYMOUS);
  assert.deepEqual(requestPolicy('http://10.0.0.1/seg-1.ts', { namedBy: playlist, parent: SESSION }), { allowed: false, reason: 'unobserved' });
});

test('anything that is not a web address is refused', () => {
  for (const target of ['file:///etc/passwd', 'chrome-extension://abc/x', 'data:text/plain,hi', 'javascript:alert(1)', 'blob:https://site.example/1', 'not a url', '']) {
    assert.deepEqual(requestPolicy(target, { namedBy: page, observed: true }), { allowed: false, reason: 'scheme' }, target);
  }
});

test('private hosts are recognised in their literal forms, including IPv4 carried inside IPv6', () => {
  for (const host of ['localhost', 'a.localhost', '127.0.0.1', '10.0.0.5', '192.168.1.1', '172.20.3.4', '169.254.169.254', '0.0.0.0', '100.64.1.1', '[::1]', '[::]', '[fd00::1]', '[fe80::1]',
    '[::ffff:a00:1]', '[::a00:1]', '[64:ff9b::a00:1]', '[2002:a00:1::]', 'printer.local', 'intranet', 'build.internal', 'nas.lan', 'x.home.arpa']) assert.equal(isPrivateHost(host), true, host);
  for (const host of ['example.com', '8.8.8.8', '172.32.0.1', '11.0.0.1', '[2001:db8::1]', '[2606:4700::1111]']) assert.equal(isPrivateHost(host), false, host);
});

test('what only the page says it loaded is not followed into the local network', () => {
  const page = 'https://site.example/watch';
  const reported = { namedBy: page, observed: true, witness: 'page' };
  assert.deepEqual(requestPolicy('https://cdn.example/far.m3u8', reported), { allowed: true, credentials: 'omit', redirect: 'error', addressSpace: 'public' });
  for (const target of ['http://192.168.1.1/a.m3u8', 'http://localhost:8080/a.m3u8', 'http://[::1]/a.m3u8', 'http://printer.local/a.m3u8', 'http://169.254.169.254/latest/a.m3u8']) {
    assert.deepEqual(requestPolicy(target, reported), { allowed: false, reason: 'private-network' }, target);
  }
  assert.equal(requestPolicy('http://192.168.1.9/a.m3u8', { namedBy: 'http://192.168.1.2/watch', observed: true, witness: 'page' }).allowed, true, 'a page on the local network may point at its neighbours');
  assert.equal(requestPolicy('http://192.168.1.1/a.m3u8', { namedBy: page, observed: true }).allowed, true, 'the browser itself saw this one answered, with access the user gave');
});

test('once the user has asked for a download, what its playlist names may be fetched from other origins, without the session', () => {
  const manifest = 'https://api.example/v/master.m3u8';
  const withSession = { allowed: true, credentials: 'include', redirect: 'error', addressSpace: 'public' };
  const download = { namedBy: manifest, parent: withSession, intent: 'download' };
  assert.deepEqual(requestPolicy('https://cdn.example/v/seg-1.ts', download), { allowed: true, credentials: 'omit', redirect: 'error', addressSpace: 'public' });
  assert.deepEqual(requestPolicy('https://api.example/v/seg-1.ts', download), withSession, 'the playlist\'s own origin keeps what the playlist was read with');
  assert.deepEqual(requestPolicy('https://cdn.example/v/seg-1.ts', { namedBy: manifest, parent: withSession }), { allowed: false, reason: 'unobserved' }, 'merely looking does not get this');
  for (const target of ['http://192.168.1.1/seg-1.ts', 'http://localhost/seg-1.ts', 'http://[::1]/seg-1.ts']) assert.deepEqual(requestPolicy(target, download), { allowed: false, reason: 'private-network' }, target);
  assert.equal(requestPolicy('http://192.168.1.9/seg-1.ts', { namedBy: 'http://192.168.1.2/v.m3u8', parent: withSession, intent: 'download' }).allowed, true, 'a playlist on the local network may name its neighbours');
  assert.deepEqual(requestPolicy('file:///etc/passwd', download), { allowed: false, reason: 'scheme' });
  // The video the user pointed at: its own address may be fetched even if nobody saw it load, never with the session of another origin.
  const page = 'https://site.example/watch';
  assert.deepEqual(requestPolicy('https://cdn.example/v.mp4', { namedBy: page, intent: 'download' }), { allowed: true, credentials: 'omit', redirect: 'error', addressSpace: 'public' });
  assert.deepEqual(requestPolicy('https://site.example/v.mp4', { namedBy: page, intent: 'download' }), { allowed: true, credentials: 'include', redirect: 'error', addressSpace: 'public' });
  assert.deepEqual(requestPolicy('http://10.0.0.8/cam.mp4', { namedBy: page, intent: 'download' }), { allowed: false, reason: 'private-network' });
  assert.deepEqual(requestPolicy('https://cdn.example/v.mp4', { intent: 'download' }), { allowed: false, reason: 'unobserved' }, 'an address that came from nowhere is not fetched');
});

test('a request made on the word of the public web is pinned to public addresses, whatever its host name resolves to', () => {
  const page = 'https://site.example/watch';
  const pinned = (policy) => [policy.allowed, policy.addressSpace ?? null];
  assert.deepEqual(pinned(requestPolicy('https://site.example/v.m3u8', { namedBy: page })), [true, 'public'], 'the same origin too: a name can be pointed elsewhere later');
  assert.deepEqual(pinned(requestPolicy('https://router.rebind.example/cgi', { namedBy: page, intent: 'download' })), [true, 'public']);
  assert.deepEqual(pinned(requestPolicy('https://cdn.example/v.m3u8', { namedBy: page, observed: true })), [true, 'public']);
  assert.deepEqual(pinned(requestPolicy('https://cdn.example/v.m3u8', { observed: true })), [true, 'public'], 'nobody vouches: treated as the public web');
  // A page that is itself on the local network may name local addresses, as before.
  assert.deepEqual(pinned(requestPolicy('http://nas.local/v.m3u8', { namedBy: 'http://nas.local/' })), [true, null]);
  assert.deepEqual(pinned(requestPolicy('http://192.168.1.9/seg.ts', { namedBy: 'http://192.168.1.2/v.m3u8', intent: 'download' })), [true, null]);
  // The browser itself was seen loading a visibly local address for a public page: the user's browser allowed that load.
  assert.deepEqual(pinned(requestPolicy('http://192.168.1.9/v.mp4', { namedBy: page, observed: true })), [true, null]);
  // The pin is inherited down a playlist chain.
  const top = requestPolicy('https://site.example/v.m3u8', { namedBy: page, intent: 'download' });
  assert.equal(requestPolicy('https://site.example/seg.ts', { namedBy: 'https://site.example/v.m3u8', parent: top, intent: 'download' }).addressSpace, 'public');
});

test('a secure playlist cannot send a download to a plain-http address on another origin', () => {
  const secure = 'https://site.example/v.m3u8';
  assert.deepEqual(requestPolicy('http://cdn.example/seg.ts', { namedBy: secure, intent: 'download' }), { allowed: false, reason: 'insecure' });
  assert.equal(requestPolicy('https://cdn.example/seg.ts', { namedBy: secure, intent: 'download' }).allowed, true);
  assert.equal(requestPolicy('http://cdn.example/seg.ts', { namedBy: 'http://site.example/v.m3u8', intent: 'download' }).allowed, true, 'a plain page was never secure to begin with');
});

test('the request options carry the pin, and never follow a redirect or use a cache', () => {
  assert.deepEqual(requestInit({ allowed: true, credentials: 'omit', redirect: 'error', addressSpace: 'public' }), { credentials: 'omit', redirect: 'error', cache: 'no-store', targetAddressSpace: 'public' });
  assert.deepEqual(requestInit({ allowed: true, credentials: 'include', redirect: 'error' }), { credentials: 'include', redirect: 'error', cache: 'no-store' });
  assert.throws(() => requestInit({ allowed: false, reason: 'scheme' }), /not allowed/);
});

// A redirect is followed by the extension itself, one step at a time, and only to an address that passes these checks.
test('where a redirect may lead: the same origin as it was; elsewhere without the session and only when pinned to public addresses; never down to plain http', () => {
  const pinned = { credentials: 'include', redirect: 'error', cache: 'no-store', targetAddressSpace: 'public', headers: { Range: 'bytes=0-99' } };
  const local = { credentials: 'include', redirect: 'error', cache: 'no-store' };
  const to = (from, target, init) => redirectInit(from, target, init);
  // The same origin: asked exactly as before, range and all.
  assert.deepEqual(to('https://a.example/v/1.mp4', 'https://a.example/store/1.mp4', pinned), { allowed: true, init: pinned });
  // The same host over https instead of http: the usual upgrade.
  assert.deepEqual(to('http://a.example/v/1.mp4', 'https://a.example/v/1.mp4', pinned), { allowed: true, init: pinned });
  // Another origin: the session stays behind, the pin stays on.
  assert.deepEqual(to('https://a.example/v/1.mp4', 'https://node7.cdn.example/1.mp4', pinned), { allowed: true, init: { ...pinned, credentials: 'omit' } });
  // Never from https down to http, on the same host or another.
  assert.deepEqual([to('https://a.example/v', 'http://a.example/v', pinned), to('https://a.example/v', 'http://b.example/v', pinned)], [{ allowed: false, reason: 'insecure' }, { allowed: false, reason: 'insecure' }]);
  // A public request is not led to an address that is literally local; the pin covers names that only resolve there.
  for (const target of ['https://192.168.1.1/x', 'http://localhost/x', 'https://router.lan/x', 'https://[::1]/x']) assert.deepEqual(to('http://a.example/v', target, { ...pinned }), { allowed: false, reason: 'private-network' }, target);
  // A request that was not pinned (a local page vouched for it) stays on its own origin.
  assert.deepEqual(to('http://127.0.0.1:8000/v/1.ts', 'http://127.0.0.1:8000/w/1.ts', local), { allowed: true, init: local });
  assert.deepEqual(to('http://127.0.0.1:8000/v/1.ts', 'http://localhost:8000/v/1.ts', local), { allowed: false, reason: 'unpinned' });
  assert.deepEqual(to('http://127.0.0.1:8000/v/1.ts', 'https://cdn.example/1.ts', local), { allowed: false, reason: 'unpinned' });
  // Not the web, not an address, or absurdly long.
  for (const target of ['file:///etc/hosts', 'data:text/plain,x', 'javascript:alert(1)', 'not an address', '', null, `https://a.example/${'x'.repeat(9000)}`]) assert.equal(to('https://a.example/v', target, pinned).allowed, false, String(target).slice(0, 30));
});

// Found on a public player page (site survey, 2026-12-29): the master is on one host and every quality it names on another.
test('describing a playlist the user opened the panel on: what it names may be read on other origins, as for a download, and only what a readable playlist names', () => {
  const master = 'https://stream.example/abc.m3u8';
  const read = { allowed: true, credentials: 'omit', redirect: 'error', addressSpace: 'public' };
  const describe = { namedBy: master, parent: read, intent: 'describe' };
  assert.deepEqual(requestPolicy('https://edge.example/tok/rendition.m3u8?sig=1', describe), { allowed: true, credentials: 'omit', redirect: 'error', addressSpace: 'public' });
  assert.deepEqual(requestPolicy('https://edge.example/tok/seg-1.ts', { ...describe, namedBy: 'https://edge.example/tok/rendition.m3u8?sig=1' }).allowed, true);
  for (const target of ['http://192.168.1.1/x.m3u8', 'http://localhost/x.m3u8']) assert.deepEqual(requestPolicy(target, describe), { allowed: false, reason: 'private-network' }, target);
  assert.deepEqual(requestPolicy('http://edge.example/tok/rendition.m3u8', describe), { allowed: false, reason: 'insecure' });
  // Not for the address the page itself offered, and not under a playlist that could not be read.
  assert.deepEqual(requestPolicy('https://edge.example/x.m3u8', { namedBy: 'https://site.example/watch', intent: 'describe' }), { allowed: false, reason: 'unobserved' });
  assert.deepEqual(requestPolicy('https://edge.example/x.m3u8', { namedBy: master, parent: { allowed: false, reason: 'unobserved' }, intent: 'describe' }), { allowed: false, reason: 'unobserved' });
});
