// The toolbar badge: how many videos the page scripts of a tab report. Counts are
// kept per frame in session storage, because the worker holding them can be stopped.
const MAX_PER_FRAME = 32;
const key = (tabId) => `badge:${tabId}`;

export function installBadge(chrome) {
  // One change at a time: frames report together, and read-then-write would lose some.
  let queue = Promise.resolve();
  const next = (work) => { queue = queue.then(work).catch(() => {}); };

  async function show(tabId, frames) {
    const total = Object.values(frames).reduce((sum, n) => sum + n, 0);
    await chrome.action.setBadgeBackgroundColor({ tabId, color: '#5B45E0' });
    await chrome.action.setBadgeText({ tabId, text: total ? String(total) : '' });
    // A panel that is open on this tab looks again; nobody listening is the usual case.
    chrome.runtime.sendMessage({ type: 'videos-changed', tabId }).catch(() => {});
  }

  chrome.webRequest.onHeadersReceived.addListener((details) => {
    if (details.type !== 'main_frame' || details.tabId < 0) return;
    next(async () => { await chrome.storage.session.remove(key(details.tabId)); await show(details.tabId, {}).catch(() => {}); });
  }, { urls: ['http://*/*', 'https://*/*'], types: ['main_frame'] });

  chrome.tabs.onRemoved.addListener((tabId) => {
    next(async () => { await chrome.storage.session.remove(key(tabId)); await chrome.storage.session.remove(`focus:${tabId}`); });
  });

  return {
    /** Takes a message from a page script. Returns whether it was one of ours and usable. */
    handle(message, sender) {
      if (message?.type !== 'frame-videos' || sender?.id !== chrome.runtime.id || typeof sender.tab?.id !== 'number') return false;
      if (!Number.isInteger(message.count) || message.count < 0 || !Number.isInteger(sender.frameId)) return false;
      const tabId = sender.tab.id;
      const count = Math.min(message.count, MAX_PER_FRAME);
      next(async () => {
        const frames = (await chrome.storage.session.get(key(tabId)))[key(tabId)] ?? {};
        if (count) frames[sender.frameId] = count; else delete frames[sender.frameId];
        await chrome.storage.session.set({ [key(tabId)]: frames });
        await show(tabId, frames);
      });
      return true;
    },
    idle: () => queue,
  };
}
