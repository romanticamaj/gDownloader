// Entry point of the toolbar panel: the list of videos on the current page.
// Detection arrives with the content script; until then the list is empty.
import { loadPrefs, resolveMode } from './prefs.mjs';
import { renderPanel } from './view/panel.mjs';

const prefs = await loadPrefs(chrome.storage.local, { uiLanguage: chrome.i18n.getUILanguage() });
const mode = resolveMode(prefs.modePreference, matchMedia('(prefers-color-scheme: dark)').matches);
const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
let host = null;
try { const url = new URL(tab?.url ?? ''); if (/^https?:$/.test(url.protocol)) host = url.host; } catch { /* no readable address */ }

renderPanel(document, { locale: prefs.locale, mode, host, restricted: !host, watching: 'off', videos: [] }, (action) => {
  if (action === 'open-app') chrome.runtime.sendMessage({ type: 'open-app' });
});
