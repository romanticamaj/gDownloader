// While a download waits for its source, look at whether its page is open in a tab and
// shows the video again. What the page shows is offered to the engine, which attaches it
// only after proving it is the same video. Nothing is opened, reloaded or played here:
// signing in and pressing play are the user's, in the page.
import { offersFor, samePage } from '../core/reattach.mjs';

const AT_ONCE = 4;
const isWeb = (address) => /^https?:\/\//i.test(address ?? '');

/**
 * listJobs(): every job. tabs: chrome.tabs. resolve(tabId): what a tab can offer (resolve.mjs).
 * offer(id, offers): hand a waiting job sources to try.
 */
export function createSourceWatch({ listJobs, tabs, resolve, offer }) {
  const tried = new Set(); // job, the phase it stopped in, and an address already offered for it
  let busy = false;

  const openTabs = async (pageUrl) => (isWeb(pageUrl) ? (await tabs.query({}).catch(() => [])).filter((tab) => tab.status === 'complete' && samePage(tab.url, pageUrl)) : []);

  async function look(tabId, cache) {
    if (!cache.has(tabId)) cache.set(tabId, resolve(tabId).then((found) => (found?.ok ? found.videos ?? [] : []), () => []));
    return cache.get(tabId);
  }

  /** What the job's page, if open, shows now that could stand in for the job's source. */
  async function find(job, cache = new Map()) {
    const offers = [];
    for (const tab of await openTabs(job.pageUrl)) {
      for (const candidate of offersFor(job, await look(tab.id, cache), tab.id)) if (!offers.some((item) => item.url === candidate.url)) offers.push(candidate);
    }
    return offers;
  }

  return {
    find,
    /** One look at every download waiting for its source. Runs one at a time. */
    async tick() {
      if (busy) return;
      const waiting = listJobs().filter((job) => job.state === 'waiting' && job.reason === 'source');
      if (!waiting.length) return;
      busy = true;
      try {
        const cache = new Map();
        for (const job of waiting) {
          const mark = (candidate) => `${job.id}|${job.phase}|${candidate.url}`;
          // Four at a time; a page with more gets the rest on the next look.
          const fresh = (await find(job, cache)).filter((candidate) => !tried.has(mark(candidate))).slice(0, AT_ONCE);
          if (!fresh.length) continue;
          for (const candidate of fresh) tried.add(mark(candidate));
          await offer(job.id, fresh).catch(() => {});
        }
      } finally {
        busy = false;
      }
    },
  };
}
