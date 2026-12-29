// The browser never follows a redirect for the extension's own requests: the address a server names was never
// checked (core/request-policy.mjs). Measured in Chromium 161: in an extension's page or worker, a request refused
// for redirecting keeps its connection, and after six of them no request to that host gets through any
// more (a web page does not have this problem). One session rule removes the Location header from the
// answers to the extension's own requests, so a redirect arrives as what it is — a 3xx status — is
// refused by the transport like any other answer that is not the media, and holds nothing.
// The rule touches no request a web page makes, and no request at all on sites the user has not allowed.
// The rule hides the Location header from the browser and from the request's own answer, but not from the
// extension's webRequest listener (measured in Chromium 161). So the extension can read where a redirect
// points, check that address, and ask there itself: `watchRedirects` and `followingFetch` below.
// The browser API object is passed in.
import { redirectInit } from '../core/request-policy.mjs';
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

const REDIRECTS = new Set([301, 302, 303, 307, 308]);
const sleepFor = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Notes where this extension's own redirected requests point. Call once in the page that makes the requests.
 * targetOf(url): the address the latest redirect of `url` named, or null. The note may arrive a moment
 * after the answer does, so it is waited for, briefly.
 */
export function watchRedirects(chrome, { keep = 200, waitMs = 400, sleep = sleepFor } = {}) {
  const noted = new Map(); // address asked -> address named
  const own = `chrome-extension://${chrome.runtime.id}`;
  const note = (details) => {
    if (details.initiator !== own || !REDIRECTS.has(details.statusCode)) return;
    const location = details.responseHeaders?.find((item) => item.name.toLowerCase() === 'location')?.value;
    let target = null;
    try { target = location ? new URL(location, details.url).href : null; } catch { /* not an address: nothing to follow */ }
    noted.delete(details.url);
    if (target) noted.set(details.url, target);
    while (noted.size > keep) noted.delete(noted.keys().next().value);
  };
  // Set only once the extension may see some site: before that there is nothing to follow, and the browser
  // writes a warning for a listener that can hear nothing.
  let listening = false;
  const listen = async () => {
    if (listening) return;
    try {
      if (!(await chrome.permissions.getAll()).origins?.length) return;
      if (listening) return;
      chrome.webRequest.onHeadersReceived.addListener(note, { urls: ['http://*/*', 'https://*/*'], types: ['xmlhttprequest'] }, ['responseHeaders']);
      listening = true;
    } catch { /* without the listener a redirect is simply refused, as before */ }
  };
  try { chrome.permissions.onAdded.addListener(() => listen()); } catch { /* as above */ }
  const ready = listen();
  return {
    ready,
    async targetOf(url) {
      for (let waited = 0; !noted.has(url) && waited < waitMs; waited += 20) await sleep(20);
      return noted.get(url) ?? null;
    },
  };
}

/**
 * A fetch that takes the steps of a redirect itself, each one checked. An answer that points nowhere
 * known, or somewhere not allowed, is returned as it came: a 3xx status, which the caller refuses.
 */
export function followingFetch(fetch, redirects, { maxHops = 3 } = {}) {
  return async (url, init) => {
    let at = url;
    let options = init;
    let crossed = false;
    // What is read as a playlist names further addresses, and those are judged by where the playlist was asked
    // for. An answer that came from another origin says so, and the readers of text refuse it (read.mjs, transport.mjs).
    const mark = (response) => { if (crossed) { try { Object.defineProperty(response, 'crossedOrigin', { value: true }); } catch { return null; } } return response; };
    for (let hop = 0; ; hop += 1) {
      const response = mark(await fetch(at, options));
      if (response === null) throw new TypeError('redirected answer could not be marked');
      if (!REDIRECTS.has(response.status) || hop >= maxHops) return response;
      const to = await redirects.targetOf(at);
      const next = to ? redirectInit(at, to, options) : null;
      if (!next?.allowed) return response;
      await response.body?.cancel().catch(() => {});
      if (new URL(to).origin !== new URL(url).origin) crossed = true;
      at = to;
      options = next.init;
    }
  };
}
