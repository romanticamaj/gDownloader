// The downloads page hosts the engine, so there must be exactly one. Opening it
// again focuses the existing tab. The browser API object is passed in.
const ROUTES = ['', 'queue', 'history', 'settings', 'doctor'];

export async function openApp(chrome, { route = '', focus = true } = {}) {
  const base = chrome.runtime.getURL('app.html');
  const target = route && ROUTES.includes(route) ? `${base}#${route}` : base;
  const [existing] = (await chrome.tabs.query({})).filter((tab) => tab.url && tab.url.split('#')[0] === base);
  if (!existing) {
    const tab = await chrome.tabs.create({ url: target, active: focus });
    return { created: true, tabId: tab.id };
  }
  if (focus) {
    await chrome.tabs.update(existing.id, target === base ? { active: true } : { active: true, url: target });
    await chrome.windows.update(existing.windowId, { focused: true });
  }
  return { created: false, tabId: existing.id };
}
