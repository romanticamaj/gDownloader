// A notice from the system when a download finishes or stops and waits, for when the downloads page is not in front.
// Nothing here asks for the permission: without it, or with the setting off, nothing is shown.
import { explain, sentence } from '../core/outcome.mjs';

const WORTH = ['completed', 'waiting', 'failed'];

/**
 * chrome: the extension API (notifications may be absent). t(): the translator in the current language.
 * enabled(): the setting. looking(): whether the user is looking at the downloads page now.
 */
export function createNotices({ chrome, t, enabled, looking }) {
  const seen = new Map(); // job id -> the state last seen
  let first = true;

  function words(job) {
    const say = t();
    if (job.state === 'completed') return { title: say('notice.completed'), message: job.receipt?.name ?? job.title ?? '' };
    return { title: say(job.state === 'waiting' ? 'notice.waiting' : 'notice.failed', { title: job.title ?? '' }), message: sentence(explain(job), say) ?? '' };
  }

  return {
    /** Call with the whole list whenever it changes. The first list is what was already so, and is not news. */
    async see(jobs) {
      const news = [];
      for (const job of jobs) {
        if (!first && WORTH.includes(job.state) && seen.get(job.id) !== job.state) news.push(job);
        seen.set(job.id, job.state);
      }
      first = false;
      if (!enabled() || looking() || !chrome.notifications) return;
      for (const job of news) {
        // Titles come from web pages: they are shown as plain text by the system, never as markup.
        await chrome.notifications.create(`gdl:${job.id}:${job.state}:${job.epoch ?? 0}`, { type: 'basic', iconUrl: chrome.runtime.getURL('icons/icon-128.png'), ...words(job) }).catch(() => {});
      }
    },
  };
}
