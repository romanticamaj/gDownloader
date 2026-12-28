import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPrivateHost, requestPolicy } from '../../extension/src/core/request-policy.mjs';

const page = 'https://site.example/watch';
const SESSION = { allowed: true, credentials: 'include', redirect: 'error' };
const ANONYMOUS = { allowed: true, credentials: 'omit', redirect: 'error' };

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
  assert.deepEqual(requestPolicy('https://cdn.example/far.m3u8', reported), { allowed: true, credentials: 'omit', redirect: 'error' });
  for (const target of ['http://192.168.1.1/a.m3u8', 'http://localhost:8080/a.m3u8', 'http://[::1]/a.m3u8', 'http://printer.local/a.m3u8', 'http://169.254.169.254/latest/a.m3u8']) {
    assert.deepEqual(requestPolicy(target, reported), { allowed: false, reason: 'private-network' }, target);
  }
  assert.equal(requestPolicy('http://192.168.1.9/a.m3u8', { namedBy: 'http://192.168.1.2/watch', observed: true, witness: 'page' }).allowed, true, 'a page on the local network may point at its neighbours');
  assert.equal(requestPolicy('http://192.168.1.1/a.m3u8', { namedBy: page, observed: true }).allowed, true, 'the browser itself saw this one answered, with access the user gave');
});
