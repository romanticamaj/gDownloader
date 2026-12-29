// Entry point of the toolbar panel: the videos on one tab. Opened by the toolbar
// button it looks at the active tab; opened as a window (from the button on a
// video, where the toolbar panel cannot be shown) the tab is named in the address.
import { panelVideos } from '../core/panel-model.mjs';
import { describeOption } from './describe.mjs';
import { loadDestination } from './destination-prefs.mjs';
import { downloadRequest, sendToEngine } from './enqueue.mjs';
import { stalledWork } from './keep-going.mjs';
import { loadPrefs, resolveMode } from './prefs.mjs';
import { pageFetch } from './page-fetch.mjs';
import { followingFetch, watchRedirects } from './own-requests.mjs';
import { pinningFetch } from './pin.mjs';
import { resolveTab } from './resolve.mjs';
import { unwatchSite, watchSite } from './site-access.mjs';
import { renderPanel } from './view/panel.mjs';

const LOOKS_AT_ONCE = 3;
const FOCUS_FRESH_MS = 15000;
const request = followingFetch(pinningFetch((...args) => fetch(...args), Request), watchRedirects(chrome));

const params = new URLSearchParams(location.search);
const named = Number(params.get('tab'));
const tab = Number.isInteger(named) && named > 0
  ? await chrome.tabs.get(named).catch(() => null)
  : (await chrome.tabs.query({ active: true, currentWindow: true }))[0] ?? null;
const prefs = await loadPrefs(chrome.storage.local, { uiLanguage: chrome.i18n.getUILanguage() });
const mode = resolveMode(prefs.modePreference, matchMedia('(prefers-color-scheme: dark)').matches);

let host = null;
let origin = null;
try { const url = new URL(tab?.url ?? ''); if (/^https?:$/.test(url.protocol)) { host = url.host; origin = url.origin; } } catch { /* no readable address */ }
const watching = origin && await chrome.permissions.contains({ origins: [`${origin}/*`] }).catch(() => false) ? 'site' : 'off';

async function focusKey() {
  if (params.get('focus')) return params.get('focus');
  if (!tab) return null;
  const key = `focus:${tab.id}`;
  const left = (await chrome.storage.session.get(key))[key];
  if (left) await chrome.storage.session.remove(key);
  return left && Date.now() - left.at < FOCUS_FRESH_MS ? left.key : null;
}
const focus = await focusKey();
let focusTaken = false; // keyboard focus moves to the named video once; the mark stays

const space = await navigator.storage.estimate().catch(() => null);
const available = space && typeof space.quota === 'number' ? Math.max(0, space.quota - (space.usage ?? 0)) : null;

let videos = [];
const looks = new Map(); // what was learned about a source, by video, address and quality
const choices = new Map(); // the source chosen for a video that had several
const variants = new Map(); // the quality chosen for a video
const names = new Map(); // a file name the user typed
const queued = new Set(); // videos handed to the downloads page from this panel
let stalled = 0; // downloads that would go on if the downloads page were open, while it is not
let looking = 0;
let looked = false; // the tab has been examined at least once

const sourceOf = (video) => (video.state === 'ambiguous' ? video.options.find((item) => item.url === choices.get(video.key)) : video.state === 'ready' ? video.options[0] : null) ?? null;
const lookKey = (video, option) => `${video.key}|${option.url}|${variants.get(video.key) ?? ''}`;

function render() {
  const date = new Date().toISOString().slice(0, 10);
  const entries = videos.map((video) => { const option = sourceOf(video); return { video, choice: choices.get(video.key), described: option ? looks.get(lookKey(video, option))?.result ?? null : null }; });
  const list = panelVideos(entries, { date, available }).map((item) => ({ ...item, fileName: item.fileName && names.has(item.id) ? names.get(item.id) : item.fileName,
    focus: !!focus && item.id.startsWith(`${focus}:`), queued: queued.has(item.id) }));
  // Drawing replaces the list; keep the place of whoever was typing or tabbing through it.
  const active = document.activeElement;
  const where = active?.closest?.('.video')?.dataset.id;
  const field = active?.dataset?.field;
  const caret = field === 'name' ? [active.selectionStart, active.selectionEnd] : null;
  renderPanel(document, { locale: prefs.locale, mode, host, restricted: !host, watching, videos: list, stalled, canQueue: true, settled: looked && looking === 0 }, act);
  const card = where ? [...document.querySelectorAll('.video')].find((node) => node.dataset.id === where) : null;
  const again = card && field ? [...card.querySelectorAll('[data-field]')].find((node) => node.dataset.field === field) : null;
  if (again) { again.focus(); if (caret) again.setSelectionRange(...caret); }
  else if (focus && !focusTaken) {
    const target = document.querySelector('.video[data-focus="true"] :is(input, select, button:not([disabled]))');
    if (target) { target.scrollIntoView({ block: 'nearest' }); target.focus(); focusTaken = true; }
  }
}

async function lookAt(video, option) {
  const key = lookKey(video, option);
  if (looks.has(key)) return;
  const entry = { result: null };
  looks.set(key, entry);
  looking += 1;
  try {
    // A source only the page vouches for is read through that page, under the page's own limits.
    const read = option.witness === 'page' ? pageFetch(chrome, { tabId: tab.id, documentId: video.documentId }) : request;
    entry.result = await describeOption({ fetch: read, option, frameUrl: video.frameUrl, variant: variants.get(video.key) ?? null, preferHeight: prefs.maxHeight,
      element: { width: video.width || null, height: video.height || null, duration: video.duration } });
  } catch {
    entry.result = { variants: [], variant: null, details: {}, estimate: null, unsupported: 'unreadable', parts: null };
  } finally {
    looking -= 1;
    render();
  }
}

async function lookAtAll() {
  const waiting = videos.map((video) => [video, sourceOf(video)]).filter(([video, option]) => option && !looks.has(lookKey(video, option)));
  const workers = Array.from({ length: Math.min(LOOKS_AT_ONCE, waiting.length) }, async () => { while (waiting.length) await lookAt(...waiting.shift()); });
  render();
  await Promise.all(workers);
}

let round = 0;
async function refresh() {
  if (!tab || !host) { looked = true; render(); return; }
  const mine = round += 1;
  looking += 1;
  let result;
  try { result = await resolveTab({ chrome, fetch: request }, tab.id); } catch { result = { ok: false, videos: [] }; } finally { looking -= 1; }
  if (mine !== round) return;
  looked = true;
  videos = result.videos ?? [];
  await lookAtAll();
}

// The video as the panel shows it now — its source, quality and name — goes to the engine on the downloads page.
async function download(detail) {
  const video = videos.find((item) => item.key === detail.id);
  const option = video ? sourceOf(video) : null;
  const described = option ? looks.get(lookKey(video, option))?.result : null;
  if (!described || described.unsupported || queued.has(detail.id)) return;
  queued.add(detail.id);
  render();
  const destination = await loadDestination(chrome.storage.local);
  const answer = await sendToEngine(chrome, { type: 'job-enqueue', request: downloadRequest({ tab, video, option, described, fileName: detail.fileName, destination }) });
  if (!answer.ok) { queued.delete(detail.id); render(); return; }
  // Saving through Chrome needs its permission. Asked last: the question closes the toolbar panel, and by now the download is already in the queue.
  if (destination.backend === 'downloads' && !(await chrome.permissions.contains({ permissions: ['downloads'] }).catch(() => true))) chrome.permissions.request({ permissions: ['downloads'] }).catch(() => {});
}

function act(action, detail) {
  if (action === 'open-app') chrome.runtime.sendMessage({ type: 'open-app' });
  // Behind the panel: the user stays where they are and the downloads go on.
  else if (action === 'continue') chrome.runtime.sendMessage({ type: 'open-app', focus: false }).then(checkStalled, () => {});
  // Chrome closes the toolbar panel while it asks; the worker starts the page scripts once the answer is yes.
  // Opened as a window, this page survives the question and shows the new state itself.
  else if (action === 'watch') watchSite(chrome, tab.url).then((result) => { if (result.granted) location.reload(); }, () => {});
  else if (action === 'unwatch') {
    unwatchSite(chrome, new URL(tab.url).hostname).then((result) => {
      // Under "all sites" one site cannot be dropped alone: that choice lives in settings.
      if (result.removed) location.reload(); else chrome.runtime.sendMessage({ type: 'open-app', route: 'settings' });
    }, () => {});
  }
  else if (action === 'download') download(detail);
  else if (action === 'rename') names.set(detail.id, detail.fileName);
  else if (action === 'choose-variant') { variants.set(detail.id, detail.variant); names.delete(detail.id); lookAtAll(); }
  else if (action === 'choose-source') {
    // Only an address that was offered can be chosen.
    const video = videos.find((item) => item.key === detail.id);
    if (video?.options.some((item) => item.url === detail.url)) { choices.set(detail.id, detail.url); variants.delete(detail.id); lookAtAll(); }
  }
}

// Is work standing still for want of the downloads page? Asked when the panel opens and whenever the jobs or the tabs change.
async function checkStalled() {
  const found = await stalledWork(chrome).catch(() => ({ waiting: 0, pageOpen: true }));
  const now = found.pageOpen ? 0 : found.waiting;
  if (now !== stalled) { stalled = now; render(); }
}
chrome.storage.onChanged.addListener((changes, area) => { if (area === 'local' && Object.keys(changes).some((key) => key.startsWith('job:'))) checkStalled(); });
chrome.tabs.onRemoved.addListener(() => { checkStalled(); });
chrome.tabs.onUpdated.addListener((id, change) => { if (change.status === 'complete') checkStalled(); });

let again = null;
chrome.runtime.onMessage.addListener((message, sender) => {
  if (sender.id !== chrome.runtime.id || message?.type !== 'videos-changed' || message.tabId !== tab?.id) return;
  clearTimeout(again);
  again = setTimeout(refresh, 250);
});

render();
checkStalled();
await refresh();
