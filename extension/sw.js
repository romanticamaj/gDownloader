// Service worker: it routes, it does not work. The engine lives in the downloads
// page (app.html) because a worker can be stopped at any time.
import { installObserver } from './src/app/observer.mjs';
import { openApp } from './src/app/open-app.mjs';

// Listeners are registered at the top level so a restarted worker keeps receiving events.
installObserver(chrome);

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return undefined;
  if (message?.type === 'open-app') {
    openApp(chrome, { route: message.route, focus: message.focus !== false })
      .then(respond, (error) => respond({ error: String(error?.message || error) }));
    return true;
  }
  return undefined;
});
