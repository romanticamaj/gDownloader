// Entry point of the downloads page: the engine, the queue and the settings.
import { cleanFolder, receiptLabel } from '../core/destination.mjs';
import { loadDestination, saveDestination } from './destination-prefs.mjs';
import { hostEngine } from './engine-host.mjs';
import { loadPrefs, resolveMode, savePref } from './prefs.mjs';
import { siteAccess, unwatchAllSites, unwatchSite, watchAllSites } from './site-access.mjs';
import { renderApp } from './view/downloads.mjs';

const dark = matchMedia('(prefers-color-scheme: dark)');
const state = { jobs: [], progress: {}, settings: { editable: false, sites: [], allSites: false, sitesNote: null, destinationNote: null }, ...(await loadPrefs(chrome.storage.local, { uiLanguage: chrome.i18n.getUILanguage() })) };

const host = await hostEngine({ chrome, root: await navigator.storage.getDirectory(), indexedDB, locks: navigator.locks,
  fetch: (...args) => fetch(...args), Request, spawn: () => new Worker('/src/app/assemble-worker.mjs', { type: 'module' }) });
const shown = () => host.jobs.list().map((job) => (job.receipt ? { ...job, receipt: { ...job.receipt, label: receiptLabel(job.receipt) } } : job));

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
async function resolveWait(id) {
  const job = host.jobs.get(id);
  if (!job || job.state !== 'waiting') return;
  const retry = () => host.command(id, 'retry').catch(() => {});
  if (job.reason === 'permission' && job.detail === 'folder') { await grantFolder(job.destination.ref); if (!host.isHost()) await retry(); return; }
  if (job.reason === 'permission') {
    const wanted = job.detail === 'downloads' ? { permissions: ['downloads'] } : { origins: [`${job.detail}/*`] };
    if (await chrome.permissions.request(wanted).catch(() => false)) await retry();
    return;
  }
  if (job.reason === 'target' && job.detail === 'folder-forgotten') { location.hash = 'settings'; return; }
  if (job.reason === 'source' && isWeb(job.pageUrl)) { await chrome.tabs.create({ url: job.pageUrl }); return; }
  await retry();
}

function render({ focus = false } = {}) {
  renderApp(document, { ...state, jobs: shown(), route: location.hash.slice(1), mode: resolveMode(state.modePreference, dark.matches) }, async (action, detail) => {
    if (action === 'set-locale') { state.locale = detail.value; await savePref(chrome.storage.local, 'locale', detail.value); render(); }
    if (action === 'set-mode') { state.modePreference = detail.value; await savePref(chrome.storage.local, 'modePreference', detail.value); render(); }
    if (action === 'unwatch') await changeSites(() => unwatchSite(chrome, detail.host));
    if (action === 'unwatch-all') await changeSites(() => unwatchAllSites(chrome));
    if (action === 'watch-all') await changeSites(() => watchAllSites(chrome));
    if (['pause', 'resume', 'retry', 'restart', 'cancel', 'remove'].includes(action)) await host.command(detail.id, action).catch(() => {});
    if (action === 'resolve-wait') await resolveWait(detail.id);
    if (action === 'reveal') { const receipt = host.jobs.get(detail.id)?.receipt; if (receipt?.backend === 'downloads') await chrome.downloads?.show(receipt.downloadId); }
    if (action === 'open-page') { const url = host.jobs.get(detail.id)?.pageUrl; if (isWeb(url)) await chrome.tabs.create({ url }); }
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
  if (focus) document.getElementById('view').focus();
}
async function chooseFolder() {
  // Closing the picker without choosing changes nothing.
  const handle = await showDirectoryPicker({ mode: 'readwrite', id: 'gdl-destination' }).catch(() => null);
  if (handle) await adoptFolder(handle); else { await readDestination(); render(); }
}

addEventListener('hashchange', () => render({ focus: true }));
addEventListener('pagehide', () => host.stop());
dark.addEventListener('change', () => render());
host.jobs.subscribe(() => render());
const sitesChanged = () => readSites().then(() => render());
chrome.permissions.onAdded.addListener(sitesChanged);
chrome.permissions.onRemoved.addListener(sitesChanged);
chrome.storage.local.onChanged.addListener((changes) => { if ('destination.default' in changes) readDestination().then(() => render()); });
await Promise.all([readSites(), readDestination()]);
render();
