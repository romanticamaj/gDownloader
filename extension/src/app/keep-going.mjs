// Downloads run in the downloads page. When the browser starts again with unfinished
// downloads, that page is opened in the background so they go on; and the panel can ask
// whether work is standing still because the page is closed. Read-only apart from opening
// the extension's own page. The browser API object is passed in.
import { isJobRecord, needsEngine } from '../core/job.mjs';
import { openApp } from './open-app.mjs';

const PREFIX = 'job:';
// The places this version can save to. A job for any other could not be finished by the page, so the page is not opened for it.
const BACKENDS = ['downloads', 'directory'];

async function waitingJobs(chrome) {
  const stored = await chrome.storage.local.get(null).catch(() => ({}));
  return Object.entries(stored).filter(([key, value]) => key.startsWith(PREFIX) && isJobRecord(value) && needsEngine(value) && BACKENDS.includes(value.destination.backend)).length;
}

async function pageOpen(chrome) {
  const base = chrome.runtime.getURL('app.html');
  return (await chrome.tabs.query({}).catch(() => [])).some((tab) => typeof tab.url === 'string' && tab.url.split('#')[0] === base);
}

/** { waiting, pageOpen }: downloads that would go on with an engine, and whether the page that runs it is open. */
export async function stalledWork(chrome) {
  return { waiting: await waitingJobs(chrome), pageOpen: await pageOpen(chrome) };
}

/** Called when the browser starts. Opens the downloads page, not in front, only when something would go on. */
export async function continueOnStartup(chrome) {
  const waiting = await waitingJobs(chrome);
  if (waiting === 0) return { opened: false, waiting };
  const result = await openApp(chrome, { focus: false }).catch(() => null);
  return { opened: Boolean(result?.created), waiting };
}
