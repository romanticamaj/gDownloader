// Entry point of the downloads page. The engine, queue and settings mount here;
// until they exist the page shows its empty states.
import { loadPrefs, resolveMode, savePref } from './prefs.mjs';
import { siteAccess, unwatchAllSites, unwatchSite, watchAllSites } from './site-access.mjs';
import { renderApp } from './view/downloads.mjs';

const dark = matchMedia('(prefers-color-scheme: dark)');
const state = { jobs: [], progress: {}, settings: { editable: false, sites: [], allSites: false, sitesNote: null }, ...(await loadPrefs(chrome.storage.local, { uiLanguage: chrome.i18n.getUILanguage() })) };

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

function render({ focus = false } = {}) {
  renderApp(document, { ...state, route: location.hash.slice(1), mode: resolveMode(state.modePreference, dark.matches) }, async (action, detail) => {
    if (action === 'set-locale') { state.locale = detail.value; await savePref(chrome.storage.local, 'locale', detail.value); render(); }
    if (action === 'set-mode') { state.modePreference = detail.value; await savePref(chrome.storage.local, 'modePreference', detail.value); render(); }
    if (action === 'unwatch') await changeSites(() => unwatchSite(chrome, detail.host));
    if (action === 'unwatch-all') await changeSites(() => unwatchAllSites(chrome));
    if (action === 'watch-all') await changeSites(() => watchAllSites(chrome));
  });
  if (focus) document.getElementById('view').focus();
}

addEventListener('hashchange', () => render({ focus: true }));
dark.addEventListener('change', () => render());
const sitesChanged = () => readSites().then(() => render());
chrome.permissions.onAdded.addListener(sitesChanged);
chrome.permissions.onRemoved.addListener(sitesChanged);
await readSites();
render();
