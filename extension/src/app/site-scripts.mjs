// Keeps the page scripts registered for exactly the sites the user has allowed.
// Chrome runs them on matching pages by itself, also while the worker is stopped.
const ID = 'gdl-page';
export const PAGE_SCRIPTS = ['src/content/detect.js', 'src/content/overlay.js', 'src/content/page.js'];

export async function syncSiteScripts(chrome) {
  const { origins = [] } = await chrome.permissions.getAll();
  const matches = origins.filter((pattern) => /^(https?|\*):\/\//.test(pattern));
  const existing = (await chrome.scripting.getRegisteredContentScripts({ ids: [ID] })).length > 0;
  if (!matches.length) {
    if (existing) await chrome.scripting.unregisterContentScripts({ ids: [ID] });
    return;
  }
  const script = { id: ID, matches, js: PAGE_SCRIPTS, allFrames: true, matchOriginAsFallback: true, runAt: 'document_idle', persistAcrossSessions: true };
  if (existing) await chrome.scripting.updateContentScripts([script]);
  else await chrome.scripting.registerContentScripts([script]);
}
