// Asking for access to a site, giving it up, and what has to follow either. The
// request itself must come from a click in one of the extension's own pages; what
// follows runs in the service worker, because Chrome closes the toolbar panel when
// it shows its permission prompt and the panel's own code never sees the answer.
import { ALL_SITES, everythingIn, patternsFor, sitePattern, summarizeAccess } from '../core/site-access.mjs';
import { PAGE_SCRIPTS, syncSiteScripts } from './site-scripts.mjs';

export async function watchSite(chrome, url) {
  const pattern = sitePattern(url);
  if (!pattern) return { granted: false, reason: 'not-a-site' };
  return (await chrome.permissions.request({ origins: [pattern] })) ? { granted: true } : { granted: false, reason: 'declined' };
}

export async function watchAllSites(chrome) {
  return (await chrome.permissions.request({ origins: ALL_SITES })) ? { granted: true } : { granted: false, reason: 'declined' };
}

export async function siteAccess(chrome) {
  return summarizeAccess((await chrome.permissions.getAll()).origins);
}

export async function unwatchSite(chrome, host) {
  const { origins } = await chrome.permissions.getAll();
  const patterns = patternsFor(origins, host);
  if (!patterns.length) return { removed: false, reason: summarizeAccess(origins).all ? 'all-sites' : 'not-watched' };
  return (await chrome.permissions.remove({ origins: patterns })) ? { removed: true } : { removed: false, reason: 'refused' };
}

export async function unwatchAllSites(chrome) {
  const patterns = everythingIn((await chrome.permissions.getAll()).origins);
  if (!patterns.length) return { removed: false, reason: 'not-watched' };
  return (await chrome.permissions.remove({ origins: patterns })) ? { removed: true } : { removed: false, reason: 'refused' };
}

/** Is this message from one of our page scripts, in a tab, on a site that is allowed right now? */
export async function senderAllowed(chrome, sender) {
  if (sender?.id !== chrome.runtime.id || typeof sender.tab?.id !== 'number') return false;
  const pattern = sitePattern(sender.origin && sender.origin !== 'null' ? sender.origin : sender.url);
  return pattern ? chrome.permissions.contains({ origins: [pattern] }).catch(() => false) : false;
}

/** Service worker side: keep page scripts, open tabs and remembered data in step with what is allowed. */
export function installSiteAccess(chrome) {
  let queue = Promise.resolve();
  const next = (work) => { queue = queue.then(work).catch((error) => console.warn('site access:', String(error?.message || error))); return queue; };

  // Scripts registered for a site only reach pages loaded afterwards; open tabs get them now.
  async function startOnOpenTabs(origins) {
    for (const tab of await chrome.tabs.query({ url: origins })) {
      await chrome.scripting.executeScript({ target: { tabId: tab.id, allFrames: true }, files: PAGE_SCRIPTS }).catch(() => {});
    }
  }

  // After access is taken away the browser no longer says which site a tab shows, and
  // that is the test: a tab without an address is one we may no longer know anything about.
  async function forgetClosedOffTabs() {
    const keys = Object.keys(await chrome.storage.session.get(null));
    const tabs = new Map();
    for (const key of keys) {
      const match = /^(?:badge|observed|focus):(\d+)$/.exec(key);
      if (match) tabs.set(Number(match[1]), [...(tabs.get(Number(match[1])) ?? []), key]);
    }
    for (const [tabId, held] of tabs) {
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      if (tab?.url) continue;
      await chrome.storage.session.remove(held);
      if (!tab) continue;
      await chrome.action.setBadgeText({ tabId, text: '' }).catch(() => {});
      await chrome.tabs.sendMessage(tabId, { type: 'stand-down' }).catch(() => {});
    }
  }

  chrome.permissions.onAdded.addListener((change) => next(async () => {
    await syncSiteScripts(chrome);
    if (change.origins?.length) await startOnOpenTabs(change.origins);
  }));
  chrome.permissions.onRemoved.addListener((change) => next(async () => {
    await syncSiteScripts(chrome);
    if (change.origins?.length) await forgetClosedOffTabs();
  }));
  return { idle: () => queue };
}
