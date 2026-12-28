// Opens the list of videos from the button on a video. The toolbar panel is the
// first choice; a browser window without a toolbar cannot show it, so a small
// window with the same page is the fallback.
export async function openPanel(chrome, { tabId, windowId, focus }) {
  // The toolbar panel has a fixed address, so the video to show first is left where it will look.
  await chrome.storage.session.set({ [`focus:${tabId}`]: { key: String(focus ?? '').slice(0, 300), at: Date.now() } });
  try {
    await chrome.action.openPopup({ windowId });
    return { how: 'popup' };
  } catch {
    const url = `${chrome.runtime.getURL('panel.html')}?tab=${encodeURIComponent(tabId)}&focus=${encodeURIComponent(String(focus ?? '').slice(0, 300))}`;
    await chrome.windows.create({ type: 'popup', url, width: 420, height: 640 });
    return { how: 'window' };
  }
}
