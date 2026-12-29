// The extension's own requests never follow a redirect (core/request-policy.mjs). In an extension, a request the
// browser refuses for redirecting keeps its connection: six of them and the host cannot be reached at all (measured,
// test/e2e/boundary.e2e.mjs). One rule makes such an answer arrive as what it is, a 3xx status, with nothing held.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { REDIRECT_RULE_ID, keepRedirectsVisible } from '../../extension/src/app/own-requests.mjs';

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
