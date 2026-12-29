// The extension's own requests never follow a redirect: the address a server names was never checked
// (core/request-policy.mjs). Measured in Chromium 161: in an extension's page or worker, a request refused
// for redirecting keeps its connection, and after six of them no request to that host gets through any
// more (a web page does not have this problem). One session rule removes the Location header from the
// answers to the extension's own requests, so a redirect arrives as what it is — a 3xx status — is
// refused by the transport like any other answer that is not the media, and holds nothing.
// The rule touches no request a web page makes, and no request at all on sites the user has not allowed.
// The browser API object is passed in.
export const REDIRECT_RULE_ID = 1;

/** true when the rule is in place. Safe to call every time the worker or the downloads page starts. */
export async function keepRedirectsVisible(chrome) {
  try {
    await chrome.declarativeNetRequest.updateSessionRules({
      removeRuleIds: [REDIRECT_RULE_ID],
      addRules: [{ id: REDIRECT_RULE_ID, priority: 1,
        action: { type: 'modifyHeaders', responseHeaders: [{ header: 'location', operation: 'remove' }] },
        condition: { initiatorDomains: [chrome.runtime.id], resourceTypes: ['xmlhttprequest'] } }],
    });
    return true;
  } catch {
    return false;
  }
}
