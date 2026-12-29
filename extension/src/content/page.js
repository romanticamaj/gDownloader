// Runs in pages of sites the user allowed: reports how many videos this frame has
// (for the toolbar badge) and draws the download button on each. A classic script,
// loaded after detect.js and overlay.js. It reads nothing from the page beyond what
// the sensor already reports, and tells the extension only a count and a video id.
(() => {
  const root = globalThis.__gdl;
  if (!root?.detect || !root.overlay || root.page) return;
  root.page = true;

  const LABELS = { en: 'Download', 'zh-TW': '下載' };
  let label = LABELS.en;
  let lastCount = -1;
  const drawn = new Map();
  let stopped = false;

  // After the extension is updated or removed, this script lives on without it: every call can throw.
  function send(message) {
    if (stopped) return;
    try { chrome.runtime.sendMessage(message).catch(() => {}); } catch { /* the extension is gone */ }
  }

  function refresh() {
    if (stopped) return;
    const found = root.detect.elements();
    const present = new Set(found.map((item) => item.element));
    for (const [element, handle] of drawn) {
      if (!present.has(element)) { handle.remove(); drawn.delete(element); }
    }
    for (const { id, element } of found) {
      if (!drawn.has(element)) drawn.set(element, root.overlay.attach(element, { label, state: 'ready', onActivate: () => send({ type: 'open-panel', video: id }) }));
    }
    if (found.length !== lastCount) {
      lastCount = found.length;
      send({ type: 'frame-videos', count: found.length });
    }
  }

  const stop = root.detect.subscribe(refresh);
  // Access to this site was taken away while the page stayed open: remove what was drawn and go quiet.
  try {
    chrome.runtime.onMessage.addListener((message, sender) => {
      if (sender.id !== chrome.runtime.id || message?.type !== 'stand-down' || stopped) return;
      stopped = true;
      stop();
      for (const handle of drawn.values()) handle.remove();
      drawn.clear();
    });
  } catch { /* the extension is gone */ }
  // A page restored from the back/forward cache never reloads: say again what is here.
  addEventListener('pageshow', (event) => { if (event.persisted) { lastCount = -1; refresh(); } });
  addEventListener('pagehide', () => { lastCount = -1; send({ type: 'frame-videos', count: 0 }); });

  const start = (locale) => {
    label = LABELS[locale] ?? (/^zh/i.test(chrome.i18n?.getUILanguage?.() ?? '') ? LABELS['zh-TW'] : LABELS.en);
    refresh();
  };
  // Settings are not readable from inside a page; the worker says which language was chosen, and nothing more.
  try { chrome.runtime.sendMessage({ type: 'ui-locale' }).then((answer) => start(answer?.locale), () => start()); } catch { start(); }
})();
