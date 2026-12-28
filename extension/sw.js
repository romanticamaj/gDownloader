// Service worker: it routes, it does not work. The engine lives in the downloads
// page (app.html) because a worker can be stopped at any time.
import { installBadge } from './src/app/badge.mjs';
import { installObserver } from './src/app/observer.mjs';
import { openApp } from './src/app/open-app.mjs';
import { openPanel } from './src/app/open-panel.mjs';
import { syncSiteScripts } from './src/app/site-scripts.mjs';

// Listeners are registered at the top level so a restarted worker keeps receiving events.
installObserver(chrome);
const badge = installBadge(chrome);

const sync = () => { syncSiteScripts(chrome).catch((error) => console.warn('page scripts:', String(error?.message || error))); };
chrome.runtime.onInstalled.addListener(sync);
chrome.runtime.onStartup.addListener(sync);
chrome.permissions.onAdded.addListener(sync);
chrome.permissions.onRemoved.addListener(sync);

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return undefined;
  if (badge.handle(message, sender)) return undefined;
  if (message?.type === 'open-panel') {
    // From the button on a video. The key names the frame, Chrome's own id for its page, and the sensor's id.
    if (typeof sender.tab?.id !== 'number' || typeof message.video !== 'string' || !/^v\d{1,6}$/.test(message.video)) return undefined;
    openPanel(chrome, { tabId: sender.tab.id, windowId: sender.tab.windowId, focus: `${sender.frameId}:${sender.documentId}:${message.video}` })
      .then(respond, (error) => respond({ error: String(error?.message || error) }));
    return true;
  }
  if (message?.type === 'open-app') {
    openApp(chrome, { route: message.route, focus: message.focus !== false })
      .then(respond, (error) => respond({ error: String(error?.message || error) }));
    return true;
  }
  return undefined;
});
