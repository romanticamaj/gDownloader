// Service worker: it routes, it does not work. The engine lives in the downloads
// page (app.html) because a worker can be stopped at any time.
import { openApp } from './src/app/open-app.mjs';

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (sender.id !== chrome.runtime.id) return undefined;
  if (message?.type === 'open-app') {
    openApp(chrome, { route: message.route, focus: message.focus !== false })
      .then(respond, (error) => respond({ error: String(error?.message || error) }));
    return true;
  }
  return undefined;
});
