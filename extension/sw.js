// Service worker: it routes, it does not work. The engine lives in the downloads
// page (app.html) because a worker can be stopped at any time.
import { installBadge } from './src/app/badge.mjs';
import { continueOnStartup } from './src/app/keep-going.mjs';
import { installObserver } from './src/app/observer.mjs';
import { openApp } from './src/app/open-app.mjs';
import { openPanel } from './src/app/open-panel.mjs';
import { installSiteAccess, senderAllowed } from './src/app/site-access.mjs';
import { syncSiteScripts } from './src/app/site-scripts.mjs';

// Listeners are registered at the top level so a restarted worker keeps receiving events.
installObserver(chrome);
const badge = installBadge(chrome);
installSiteAccess(chrome);

const sync = () => { syncSiteScripts(chrome).catch((error) => console.warn('page scripts:', String(error?.message || error))); };
chrome.runtime.onInstalled.addListener(sync);
chrome.runtime.onStartup.addListener(sync);
// Downloads run in the downloads page. A browser started with unfinished ones gets that page back, behind whatever is in front.
const keepGoing = () => { continueOnStartup(chrome).catch((error) => console.warn('continue downloads:', String(error?.message || error))); };
chrome.runtime.onStartup.addListener(keepGoing);
// An update of the extension closes its pages; what was running then goes on afterwards as well.
chrome.runtime.onInstalled.addListener(keepGoing);

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return undefined;
  // From a page script. A page left open after its site was un-allowed still runs the script; it is no longer heard.
  if (message?.type === 'frame-videos') {
    senderAllowed(chrome, sender).then((allowed) => { if (allowed) badge.handle(message, sender); });
    return undefined;
  }
  if (message?.type === 'open-panel') {
    // From the button on a video. The key names the frame, Chrome's own id for its page, and the sensor's id.
    if (typeof sender.tab?.id !== 'number' || typeof message.video !== 'string' || !/^v\d{1,6}$/.test(message.video)) return undefined;
    senderAllowed(chrome, sender)
      .then((allowed) => (allowed ? openPanel(chrome, { tabId: sender.tab.id, windowId: sender.tab.windowId, focus: `${sender.frameId}:${sender.documentId}:${message.video}` }) : { error: 'not-allowed' }))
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
