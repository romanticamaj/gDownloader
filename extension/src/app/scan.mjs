// Ask a tab what videos it has. Works wherever the extension currently has access:
// a site the user allowed, or the active tab right after the toolbar button was used.
import { candidatesFromFrames } from '../core/candidates.mjs';

export async function scanTab(chrome, tabId) {
  const target = { tabId, allFrames: true };
  try {
    await chrome.scripting.executeScript({ target, files: ['src/content/detect.js'] });
    const frames = await chrome.scripting.executeScript({ target, func: () => globalThis.__gdl.detect.snapshot() });
    return { ok: true, candidates: candidatesFromFrames(frames) };
  } catch {
    return { ok: false, reason: 'no-access', candidates: [] };
  }
}
