import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isPrivateHost, requestPolicy } from '../../extension/src/core/request-policy.mjs';

const page = 'https://site.example/watch';

test('an address the page itself loaded is requested the way the page did', () => {
  assert.deepEqual(requestPolicy('https://cdn.other.example/a.m3u8', { namedBy: page, observed: true }), { allowed: true, credentials: 'include', redirect: 'follow' });
});

test('an address that was only named is requested without the user\'s session unless it is the namer\'s own origin', () => {
  assert.deepEqual(requestPolicy('https://site.example/v/a.m3u8', { namedBy: page }), { allowed: true, credentials: 'include', redirect: 'follow' });
  assert.deepEqual(requestPolicy('https://bank.example/transfer?to=x', { namedBy: page }), { allowed: true, credentials: 'omit', redirect: 'error' });
  assert.deepEqual(requestPolicy('https://site.example:8443/a', { namedBy: page }), { allowed: true, credentials: 'omit', redirect: 'error' }, 'another port is another origin');
  assert.deepEqual(requestPolicy('http://site.example/a', { namedBy: page }), { allowed: true, credentials: 'omit', redirect: 'error' });
});

test('a public page cannot point the extension at the local network', () => {
  for (const target of ['http://localhost:8080/admin', 'http://127.0.0.1/x', 'http://10.0.0.5/x', 'http://192.168.1.1/x', 'http://172.20.3.4/x', 'http://169.254.169.254/latest/meta-data', 'http://[::1]/x',
    'http://[fd00::1]/x', 'http://[fe80::1]/x', 'http://[::ffff:10.0.0.1]/x', 'http://printer.local/x', 'http://intranet/x', 'http://build.internal/x', 'http://0.0.0.0/x', 'http://100.64.1.1/x', 'http://2130706433/x', 'http://0x7f.1/x']) {
    assert.deepEqual(requestPolicy(target, { namedBy: page }), { allowed: false, reason: 'private-network' }, target);
    assert.deepEqual(requestPolicy(target, { namedBy: page, observed: true }).allowed, true, `${target}: the page already reached it itself`);
  }
  assert.equal(requestPolicy('http://127.0.0.1:9000/v.mp4', { namedBy: 'http://127.0.0.1:9000/page' }).allowed, true, 'a local page may name itself');
  assert.equal(requestPolicy('http://192.168.1.9/v.mp4', { namedBy: 'http://192.168.1.2/page' }).allowed, true, 'a local page may name its neighbours');
  for (const host of ['example.com', '8.8.8.8', '172.32.0.1', '11.0.0.1', '[2001:db8::1]']) assert.equal(isPrivateHost(host), false, host);
});

test('anything that is not a web address is refused', () => {
  for (const target of ['file:///etc/passwd', 'chrome-extension://abc/x', 'data:text/plain,hi', 'javascript:alert(1)', 'not a url', '']) {
    assert.deepEqual(requestPolicy(target, { namedBy: page }), { allowed: false, reason: 'scheme' }, target);
  }
  assert.deepEqual(requestPolicy('https://cdn.example/a', { namedBy: 'about:blank' }), { allowed: true, credentials: 'omit', redirect: 'error' });
});
