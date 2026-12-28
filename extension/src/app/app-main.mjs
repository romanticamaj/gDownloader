// Entry point of the downloads page. The engine, queue and settings mount here;
// until they exist the page shows its empty states.
import { loadPrefs, resolveMode, savePref } from './prefs.mjs';
import { renderApp } from './view/downloads.mjs';

const dark = matchMedia('(prefers-color-scheme: dark)');
const state = { jobs: [], progress: {}, ...(await loadPrefs(chrome.storage.local, { uiLanguage: chrome.i18n.getUILanguage() })) };

function render({ focus = false } = {}) {
  renderApp(document, { ...state, route: location.hash.slice(1), mode: resolveMode(state.modePreference, dark.matches) }, async (action, detail) => {
    if (action === 'set-locale') { state.locale = detail.value; await savePref(chrome.storage.local, 'locale', detail.value); render(); }
    if (action === 'set-mode') { state.modePreference = detail.value; await savePref(chrome.storage.local, 'modePreference', detail.value); render(); }
  });
  if (focus) document.getElementById('view').focus();
}

addEventListener('hashchange', () => render({ focus: true }));
dark.addEventListener('change', () => render());
render();
