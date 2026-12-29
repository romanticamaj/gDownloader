// From the panel's Download button to the engine on the downloads page. The engine runs
// only there, so that page is opened (in the background) before the request is sent, and
// the request is repeated for a short while until the engine has started listening.

import { cleanEstimate } from '../core/progress.mjs';

/** What the engine needs to know to download one video as the panel shows it. */
export function downloadRequest({ tab, video, option, described, fileName, destination }) {
  const variant = described?.variant ?? null;
  const height = variant === null ? null : described.variants?.find((item) => item.id === variant)?.height ?? null;
  const estimate = cleanEstimate(described?.estimate);
  return { title: fileName, pageUrl: tab.url, videoKey: video.key, destination, details: described?.details ?? null, ...(estimate ? { estimate } : {}),
    candidate: { url: option.url, kind: option.kind, frameUrl: video.frameUrl, evidence: option.evidence, witness: option.witness ?? 'browser',
      variant, maxHeight: height, tabId: tab.id, documentId: video.documentId } };
}

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Resolves with the engine's answer ({ ok, ... }), or { ok: false, error: 'no-engine' } when none answered in time. */
export async function sendToEngine(chrome, message, { tries = 40, waitMs = 150, sleep = defaultSleep } = {}) {
  await chrome.runtime.sendMessage({ type: 'open-app', focus: false }).catch(() => null);
  for (let attempt = 0; attempt < tries; attempt += 1) {
    // No answer means no engine is listening yet: the page is still loading, or another page holds the engine and has not started.
    const answer = await chrome.runtime.sendMessage(message).catch(() => null);
    if (answer && typeof answer.ok === 'boolean') return answer;
    await sleep(waitMs);
  }
  return { ok: false, error: 'no-engine' };
}
