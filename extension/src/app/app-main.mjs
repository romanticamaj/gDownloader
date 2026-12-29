// Entry point of the downloads page: the engine, the queue and the settings.
import { explain } from '../core/outcome.mjs';
import { samePage } from '../core/reattach.mjs';
import { cleanFolder, receiptLabel } from '../core/destination.mjs';
import { loadDestination, saveDestination } from './destination-prefs.mjs';
import { createAssembler } from './assemble.mjs';
import { browserFacts, createDoctor } from './doctor.mjs';
import { createNotices } from './notices.mjs';
import { hostEngine } from './engine-host.mjs';
import { syncSiteScripts } from './site-scripts.mjs';
import { translator } from './strings.mjs';
import { fileState } from './receipt-check.mjs';
import { HEIGHTS, loadPrefs, resolveMode, savePref } from './prefs.mjs';
import { siteAccess, unwatchAllSites, unwatchSite, watchAllSites } from './site-access.mjs';
import { createMeter, describeProgress } from '../core/progress.mjs';
import { stagedProgress } from './stage-store.mjs';
import { createAnnouncer } from '../core/announce.mjs';
import { keepFocus } from './view/dom.mjs';
import { announceText, patchProgress, renderApp } from './view/downloads.mjs';

const dark = matchMedia('(prefers-color-scheme: dark)');
const readPrefs = () => loadPrefs(chrome.storage.local, { uiLanguage: chrome.i18n.getUILanguage() });
const first = await readPrefs();
const state = { jobs: [], progress: {}, locale: first.locale, modePreference: first.modePreference,
  settings: { editable: true, heights: HEIGHTS, parallel: first.parallel, maxHeight: first.maxHeight, notify: first.notify, notifyNote: null, storageBytes: null, sites: [], allSites: false, sitesNote: null, destinationNote: null } };

const root = await navigator.storage.getDirectory();
const spawn = () => new Worker('/src/app/assemble-worker.mjs', { type: 'module' });
const host = await hostEngine({ chrome, root, indexedDB, locks: navigator.locks, fetch: (...args) => fetch(...args), Request, spawn, estimate: () => navigator.storage.estimate() });
// The Doctor looks at this browser through the same pieces a download uses, the conversion worker included.
const doctor = createDoctor({ root, chrome, estimate: () => navigator.storage.estimate(), handles: host.handles, jobs: host.jobs, assemble: createAssembler({ spawn }),
  browser: browserFacts(globalThis, chrome.runtime.getManifest()), now: () => performance.now() });
state.doctor = { runnable: true, checks: null };
host.engine.configure({ maxActiveJobs: state.settings.parallel });
// A notice from the system for what happens while this page is not the one being looked at.
const notices = createNotices({ chrome, t: () => translator(state.locale), enabled: () => state.settings.notify,
  looking: () => document.visibilityState === 'visible' && inFront });
let inFront = true;
const lookInFront = async () => { inFront = (await chrome.tabs.getCurrent().catch(() => null))?.active !== false; };
// How much the browser holds for this extension: mostly the parts of downloads that are not finished.
async function readStorage() { state.settings.storageBytes = (await navigator.storage.estimate().catch(() => null))?.usage ?? null; }
// A setting changed here or on another downloads page.
async function readSettings() {
  const prefs = await readPrefs();
  Object.assign(state.settings, { parallel: prefs.parallel, maxHeight: prefs.maxHeight, notify: prefs.notify });
  host.engine.configure({ maxActiveJobs: prefs.parallel });
}
async function setNotify(on) {
  // The browser asks the first time. Until it says yes nothing is saved and nothing is shown.
  const allowed = !on || await chrome.permissions.request({ permissions: ['notifications'] }).catch(() => false);
  state.settings.notifyNote = allowed ? null : 'blocked';
  await savePref(chrome.storage.local, 'notify', on && allowed);
}
async function runDoctor() {
  if (!state.doctor.runnable) return;
  state.doctor.runnable = false;
  render();
  const checks = await doctor.run((list) => { state.doctor.checks = list; render(); });
  state.doctor = { runnable: true, checks };
  render();
  const attention = checks.filter((check) => check.result !== 'ok').length;
  document.getElementById('announce').textContent = translator(state.locale)(attention ? 'doctor.summary.attention' : 'doctor.summary.ok', { n: attention });
}
// What the list adds to a stored job: where it will be saved, in words; and for a finished one, the place it was
// saved and whether the file is still there.
const files = new Map(); // job id -> 'present' | 'missing' | 'unknown'
const folderNames = new Map(); // folder reference -> the folder's own name
const placeOf = (destination) => (destination.backend === 'downloads' ? ['Downloads', destination.folder].filter(Boolean).join('/')
  : destination.backend === 'directory' ? folderNames.get(destination.ref) ?? null : null);
const shown = () => host.jobs.list().map((job) => ({ ...job, destinationLabel: placeOf(job.destination), file: files.get(job.id) ?? null,
  ...(job.receipt ? { receipt: { ...job.receipt, label: receiptLabel(job.receipt) } } : {}) }));
// Asked once per finished download and again when Chrome reports a change. Asking makes Chrome look; it may answer on the next ask.
async function checkFiles({ again = false } = {}) {
  let changed = false;
  for (const job of host.jobs.list()) {
    if (job.state !== 'completed' || (files.has(job.id) && !again)) continue;
    const state = await fileState({ chrome, handles: host.handles }, job.receipt);
    if (files.get(job.id) !== state) { files.set(job.id, state); changed = true; }
  }
  if (changed) render();
}
// How far each unfinished download is. A running one is asked of the engine once a second, which also gives its
// speed; one at rest is read once from what it has on disk. Only the moving pieces of a row are redrawn, so a
// button under the pointer stays the same element.
const AT_REST = ['completed', 'canceled'];
const RUNNING = ['resolving', 'downloading', 'assembling', 'exporting'];
const meters = new Map(); // job id -> speed meter, while it runs
const restKey = new Map(); // job id -> the state and start it was last read from disk for
async function measure() {
  const now = Date.now();
  const jobs = host.jobs.list();
  for (const id of Object.keys(state.progress)) if (!jobs.some((job) => job.id === id && !AT_REST.includes(job.state))) { delete state.progress[id]; meters.delete(id); restKey.delete(id); }
  for (const job of jobs) {
    if (AT_REST.includes(job.state)) continue;
    const live = host.engine.progress(job.id);
    const key = `${job.state}:${job.epoch}`;
    let next;
    // A run that was just told to stop lingers for a moment; its job already says it is not running.
    if (RUNNING.includes(job.state) && live && live.units.total > 0) {
      if (!meters.has(job.id)) meters.set(job.id, createMeter());
      meters.get(job.id).add(now, live.bytes, live.units.done);
      next = describeProgress(live, live.phase === 'downloading' ? meters.get(job.id).read(now) : null);
      restKey.delete(job.id);
    } else if (live) {
      // Told to stop, or not yet begun: its last requests are still being let go or its plan is still being read.
      // What it last said stays, without a speed; what is on disk is read once it has really stopped.
      meters.delete(job.id);
      if (!state.progress[job.id]?.rate && !state.progress[job.id]?.convert) continue;
      next = { ...state.progress[job.id], rate: null, etaSeconds: null, convert: null };
    } else if (restKey.get(job.id) !== key) {
      restKey.set(job.id, key);
      meters.delete(job.id);
      // A job told to start again has parts on disk that will not be used.
      const staged = job.phase !== 'resolving' ? await stagedProgress(root, job.id) : null;
      next = staged ? describeProgress({ ...staged, total: job.totals?.bytes ?? null, kept: 0 }, null) : null;
    } else continue;
    state.progress[job.id] = next;
    patchProgress(document, job, next, state.locale);
  }
}
let measuring = Promise.resolve();
const measureSoon = () => { measuring = measuring.then(measure).catch(() => {}); return measuring; };
let watchingFiles = false;
function watchFiles() {
  if (watchingFiles || !chrome.downloads) return;
  watchingFiles = true;
  chrome.downloads.onChanged.addListener((delta) => { if (delta.exists) checkFiles({ again: true }); });
}

async function readSites() {
  const { all, sites } = await siteAccess(chrome);
  Object.assign(state.settings, { allSites: all, sites });
}
// A removal Chrome refuses (access the extension was installed with, or set by policy) is said, not hidden.
async function changeSites(change) {
  const result = await change().catch(() => ({ removed: false, reason: 'refused' }));
  state.settings.sitesNote = result.reason === 'refused' ? 'refused' : null;
  await readSites();
  render();
}

// Where new downloads are saved. A chosen folder is shown by its own name; whether it may be written to is asked of the browser each time.
async function readDestination() {
  const destination = await loadDestination(chrome.storage.local);
  const folders = await host.handles.list();
  const ref = destination.backend === 'directory' ? destination.ref : state.settings.folderRef ?? folders.at(-1)?.ref ?? null;
  const handle = ref ? await host.handles.get(ref) : null;
  for (const folder of folders) folderNames.set(folder.ref, folder.name);
  Object.assign(state.settings, { destinationEditable: true, destination: destination.backend === 'directory' && handle ? 'folder' : 'downloads',
    subfolder: destination.backend === 'downloads' ? destination.folder : state.settings.subfolder ?? '',
    folderRef: handle ? ref : null, folderLabel: handle?.name ?? null,
    folderAccess: handle ? await handle.queryPermission({ mode: 'readwrite' }).catch(() => 'denied') : null });
}
async function setDestination(value) {
  try { await saveDestination(chrome.storage.local, value); state.settings.destinationNote = null; } catch { state.settings.destinationNote = 'subfolder'; }
  await readDestination();
  render();
}
// A folder from the picker or from a drop. One the user chose before keeps its reference, so jobs already bound for it still find it.
async function adoptFolder(handle) {
  if (handle?.kind !== 'directory') return;
  let ref = null;
  for (const known of await host.handles.list()) if (await (await host.handles.get(known.ref))?.isSameEntry(handle).catch(() => false)) ref = known.ref;
  if (!ref) {
    ref = `dir-${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;
    await host.handles.put(ref, handle);
  }
  state.settings.folderRef = ref;
  await setDestination({ backend: 'directory', ref });
}
// Asking for access shows the browser's own question, and only in answer to a click.
async function grantFolder(ref) {
  const handle = ref ? await host.handles.get(ref) : null;
  if (!handle) return false;
  const answer = await handle.requestPermission({ mode: 'readwrite' }).catch(() => 'denied');
  if (answer === 'granted') await host.retryWaiting((job) => job.destination.backend === 'directory' && job.destination.ref === ref && ['permission', 'target'].includes(job.reason));
  await readDestination();
  render();
  return answer === 'granted';
}

// A stored page address is opened only when it is a web address.
const isWeb = (url) => typeof url === 'string' && /^https?:\/\//i.test(url);

// What a waiting job's button does: get what is missing, then let the job try again.
// The button of a waiting row. What it does is decided with its words, in core/outcome.mjs.
async function resolveWait(id) {
  const job = host.jobs.get(id);
  if (!job || job.state !== 'waiting') return;
  const retry = () => host.command(id, 'retry').catch(() => {});
  const { does } = explain(job);
  if (does === 'allow-folder') { await grantFolder(job.destination.ref); if (!host.isHost()) await retry(); return; }
  if (does === 'allow-downloads' || does === 'allow-site') {
    const wanted = does === 'allow-downloads' ? { permissions: ['downloads'] } : { origins: [`${job.detail}/*`] };
    if (await chrome.permissions.request(wanted).catch(() => false)) await retry();
    return;
  }
  if (does === 'settings') { location.hash = 'settings'; return; }
  if (does === 'reopen' && isWeb(job.pageUrl)) {
    // The page as it is open now, brought forward; a new tab only when it is not open any more.
    const open = (await chrome.tabs.query({}).catch(() => [])).find((tab) => samePage(tab.url, job.pageUrl));
    if (!open) { await chrome.tabs.create({ url: job.pageUrl }); return; }
    await chrome.tabs.update(open.id, { active: true });
    await chrome.windows.update(open.windowId, { focused: true }).catch(() => {});
    return;
  }
  await retry();
}

function render({ focus = false } = {}) {
  keepFocus(document, document.getElementById('app'), () => draw());
  if (focus) document.getElementById('view').focus();
}
function draw() {
  renderApp(document, { ...state, jobs: shown(), route: location.hash.slice(1), mode: resolveMode(state.modePreference, dark.matches) }, async (action, detail) => {
    if (action === 'set-locale') { state.locale = detail.value; await savePref(chrome.storage.local, 'locale', detail.value); render(); }
    if (action === 'set-mode') { state.modePreference = detail.value; await savePref(chrome.storage.local, 'modePreference', detail.value); render(); }
    if (action === 'unwatch') await changeSites(() => unwatchSite(chrome, detail.host));
    if (action === 'unwatch-all') await changeSites(() => unwatchAllSites(chrome));
    if (action === 'watch-all') await changeSites(() => watchAllSites(chrome));
    if (['pause', 'resume', 'retry', 'restart', 'cancel', 'remove', 'move-up', 'move-down'].includes(action)) await host.command(detail.id, action).catch(() => {});
    // Removing entries removes the record and any leftover parts; the saved files are not touched.
    if (action === 'clear-history') for (const job of host.jobs.list()) if (['completed', 'canceled'].includes(job.state)) await host.command(job.id, 'remove').catch(() => {});
    if (action === 'run-doctor') await runDoctor();
    if (action === 'doctor-action') {
      // Putting right what a check found, then looking again.
      const check = state.doctor.checks?.find((item) => item.id === detail.check);
      if (detail.action === 'clean-leftovers' && check?.leftovers) await doctor.clean(check.leftovers);
      if (detail.action === 'repair-sites') await syncSiteScripts(chrome);
      await runDoctor();
    }
    if (action === 'resolve-wait') await resolveWait(detail.id);
    if (action === 'reveal') { const receipt = host.jobs.get(detail.id)?.receipt; if (receipt?.backend === 'downloads') await chrome.downloads?.show(receipt.downloadId); }
    if (action === 'open-page') { const url = host.jobs.get(detail.id)?.pageUrl; if (isWeb(url)) await chrome.tabs.create({ url }); }
    if (action === 'set' && detail.key === 'parallel') { await savePref(chrome.storage.local, 'parallel', Number(detail.value)); await readSettings(); render(); }
    if (action === 'set' && detail.key === 'maxHeight') { await savePref(chrome.storage.local, 'maxHeight', detail.value === '' ? null : Number(detail.value)); await readSettings(); render(); }
    if (action === 'set' && detail.key === 'notify') { await setNotify(detail.value === true).catch(() => { state.settings.notifyNote = 'blocked'; }); await readSettings(); render(); }
    // Only parts that belong to no download, or to one that is finished or cancelled: what an unfinished download has is kept.
    if (action === 'clear-storage') { await doctor.clean(await doctor.leftovers()); await readStorage(); render(); }
    if (action === 'set' && detail.key === 'subfolder') {
      state.settings.subfolder = detail.value;
      let folder = null;
      try { folder = cleanFolder(detail.value); } catch { state.settings.destinationNote = 'subfolder'; render(); }
      if (folder !== null) await setDestination({ backend: 'downloads', folder });
    }
    if (action === 'set' && detail.key === 'destination') {
      if (detail.value === 'downloads') { let folder = ''; try { folder = cleanFolder(state.settings.subfolder ?? ''); } catch { /* the default */ } await setDestination({ backend: 'downloads', folder }); }
      else if (state.settings.folderRef) await setDestination({ backend: 'directory', ref: state.settings.folderRef });
      else await chooseFolder();
    }
    if (action === 'choose-folder') await chooseFolder();
    if (action === 'drop-folder') await adoptFolder(detail.handle);
    if (action === 'grant-folder') await grantFolder(state.settings.folderRef);
  });
}
async function chooseFolder() {
  // Closing the picker without choosing changes nothing.
  const handle = await showDirectoryPicker({ mode: 'readwrite', id: 'gdl-destination' }).catch(() => null);
  if (handle) await adoptFolder(handle); else { await readDestination(); render(); }
}

addEventListener('hashchange', () => render({ focus: true }));
addEventListener('pagehide', () => host.stop());
dark.addEventListener('change', () => render());
// Measured first, so a row is never drawn in its new state with the numbers of the old one.
// Changes someone would want to hear are put into the page's live region, in the language chosen.
const toAnnounce = createAnnouncer();
toAnnounce(host.jobs.list());
function announce() {
  const said = toAnnounce(host.jobs.list()).map((job) => announceText(job, state.locale));
  if (said.length) document.getElementById('announce').textContent = said.join('. ');
}
host.jobs.subscribe(() => { announce(); lookInFront().then(() => notices.see(host.jobs.list())); measureSoon().then(() => render()); checkFiles(); });
await lookInFront();
await notices.see(host.jobs.list());
const sitesChanged = () => readSites().then(() => render());
chrome.permissions.onAdded.addListener(sitesChanged);
chrome.permissions.onRemoved.addListener(sitesChanged);
chrome.storage.local.onChanged.addListener((changes) => { if ('destination.default' in changes) readDestination().then(() => render()); });
chrome.storage.local.onChanged.addListener((changes) => { if (['engine.parallel', 'quality.maxHeight', 'notify.enabled'].some((key) => key in changes)) readSettings().then(() => render()); });
await Promise.all([readSites(), readDestination(), readStorage()]);
render();
measureSoon();
setInterval(() => { if (document.visibilityState === 'visible') measureSoon(); }, 1000);
watchFiles();
chrome.permissions.onAdded.addListener(watchFiles);
// Chrome looks whether a file still exists only when asked, at most once in about ten seconds (measured), and
// reports what it found afterwards. So the question is repeated while this page is in view.
await checkFiles();
setInterval(() => { if (document.visibilityState === 'visible') checkFiles({ again: true }); }, 11000);
