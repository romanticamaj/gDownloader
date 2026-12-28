// Remembers, per tab, which responses might be playlists. Read-only: it sees the
// address and response headers of requests on sites the user allowed, never bodies,
// and it blocks or changes nothing. Kept in session storage because the service
// worker that hosts it can be stopped at any time.
import { noteResponse, relevantResponse } from '../core/observed.mjs';

const keyOf = (tabId) => `observed:${tabId}`;

export function installObserver(chrome) {
  const own = `chrome-extension://${chrome.runtime.id}`;
  let chain = Promise.resolve();
  // One read-modify-write at a time, so two responses cannot overwrite each other.
  const update = (tabId, change) => {
    chain = chain.then(async () => {
      const key = keyOf(tabId);
      const list = (await chrome.storage.session.get(key))[key] ?? [];
      const next = change(list);
      if (next === list) return;
      if (next.length) await chrome.storage.session.set({ [key]: next });
      else await chrome.storage.session.remove(key);
    }).catch(() => {});
  };

  chrome.webRequest.onHeadersReceived.addListener((details) => {
    if (details.tabId < 0 || details.initiator === own) return;
    if (details.type === 'main_frame') { update(details.tabId, (list) => (list.length ? [] : list)); return; }
    const header = (name) => details.responseHeaders?.find((item) => item.name.toLowerCase() === name)?.value;
    const length = Number(header('content-length') ?? NaN);
    const hint = relevantResponse({ url: details.url, type: details.type, method: details.method, statusCode: details.statusCode,
      contentType: header('content-type') ?? '', contentLength: Number.isFinite(length) ? length : null });
    if (!hint) return;
    update(details.tabId, (list) => noteResponse(list, { url: details.url, documentId: details.documentId ?? null, frameId: details.frameId, time: details.timeStamp, hint }));
  }, { urls: ['http://*/*', 'https://*/*'] }, ['responseHeaders']);

  chrome.tabs.onRemoved.addListener((tabId) => update(tabId, (list) => (list.length ? [] : list)));
  return { idle: () => chain };
}

export async function readObserved(chrome, tabId) {
  const key = keyOf(tabId);
  return (await chrome.storage.session.get(key))[key] ?? [];
}
