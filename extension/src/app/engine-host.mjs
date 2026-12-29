// The downloads page as the home of the engine: the real parts put together. Exactly one
// page runs it, whoever holds the Web Lock; another downloads page only shows the list and
// passes its commands on. Browser objects are passed in.
import { createAssembler } from './assemble.mjs';
import { createDeliver, directoryBackend, downloadsBackend } from './destinations.mjs';
import { createEngine } from './engine.mjs';
import { openHandleStore } from './handle-store.mjs';
import { openJobStore } from './job-store.mjs';
import { pageFetch } from './page-fetch.mjs';
import { followingFetch, keepRedirectsVisible, watchRedirects } from './own-requests.mjs';
import { canPin, pinningFetch } from './pin.mjs';
import { resolveTab } from './resolve.mjs';
import { createSourceWatch } from './source-watch.mjs';

const LOCK = 'gdl-engine';
const SOURCE_LOOK_MS = 5000;

/** root: the extension's private file system. spawn(): starts the conversion worker. estimate(): the browser's storage estimate. onHost(): this page now runs the engine. */
export async function hostEngine({ chrome, root, indexedDB, locks, fetch, Request, spawn, estimate = null, onProgress = () => {}, onHost = () => {} }) {
  const jobs = await openJobStore(chrome.storage.local);
  const handles = openHandleStore(indexedDB);
  // A redirect is taken by the extension itself, one checked step at a time (own-requests.mjs).
  const request = followingFetch(pinningFetch(fetch, Request), watchRedirects(chrome));
  const pin = canPin(Request) ? 'option' : 'none';
  // A download that waits for its source is handed what its page shows, when that page is open; the engine decides whether it is the same video.
  const sources = createSourceWatch({ listJobs: () => jobs.list(), tabs: chrome.tabs, resolve: (tabId) => resolveTab({ chrome, fetch: request }, tabId), offer: (id, offers) => engine.offer(id, offers) });
  const engine = createEngine({
    jobs, root, onProgress,
    refresh: (job) => sources.find(job),
    // Room left in the extension's private storage, as the browser estimates it.
    space: estimate ? async () => { const found = await estimate(); return Number.isFinite(found?.quota) && Number.isFinite(found?.usage) ? Math.max(0, found.quota - found.usage) : null; } : null,
    assemble: createAssembler({ spawn }),
    deliver: createDeliver({ downloads: downloadsBackend({ chrome }), directory: directoryBackend({ handles }) }),
    canReach: (url) => chrome.permissions.contains({ origins: [`${new URL(url).origin}/*`] }).catch(() => false),
    // The extension's own requests first; the page that showed the video second, for what only it may fetch.
    contextsFor: (job) => [{ name: 'extension', fetch: request, pin },
      ...(Number.isInteger(job.candidate?.tabId) && job.candidate.documentId
        ? [{ name: 'page', fetch: pageFetch(chrome, { tabId: job.candidate.tabId, documentId: job.candidate.documentId }), pin: 'browser' }] : [])],
  });
  let hosting = false;

  const onMessage = (message, sender, respond) => {
    if (message?.type !== 'job-enqueue' && message?.type !== 'job-command') return undefined;
    engine.handleMessage(message, sender, { extensionId: chrome.runtime.id, origin: chrome.runtime.getURL('') }).then(respond, () => respond(null));
    return true;
  };
  const retryWaiting = async (matches) => {
    if (!hosting) return;
    for (const job of jobs.list()) if (job.state === 'waiting' && matches(job)) await engine.command(job.id, 'retry').catch(() => {});
  };
  // A permission given anywhere (the panel, settings, a waiting row) lets the jobs that waited for one try again.
  chrome.permissions.onAdded.addListener(() => { retryWaiting((job) => job.reason === 'permission' && job.detail !== 'folder'); });

  locks.request(LOCK, async () => {
    // Before the first request: the worker sets this too, but the page may be the first to ask.
    await keepRedirectsVisible(chrome);
    await engine.start();
    chrome.runtime.onMessage.addListener(onMessage);
    hosting = true;
    setInterval(() => { sources.tick().catch(() => {}); }, SOURCE_LOOK_MS);
    onHost();
    await new Promise(() => {}); // held for as long as the page lives
  });

  return {
    jobs, handles, engine, retryWaiting,
    isHost: () => hosting,
    /** Works from any downloads page: done here when this page runs the engine, passed on otherwise. */
    async command(id, command) {
      if (hosting) return engine.command(id, command);
      const answer = await chrome.runtime.sendMessage({ type: 'job-command', id, command }).catch(() => null);
      if (!answer?.ok) throw new Error(answer?.error ?? 'no-engine');
      return undefined;
    },
    stop() { if (hosting) engine.stop(); },
  };
}
