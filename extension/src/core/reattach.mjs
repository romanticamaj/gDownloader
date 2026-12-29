// A download that waits for its source can go on when its page shows the video again.
// This picks which of the sources a page shows now are worth offering. It does not decide
// that one is the same video: the engine proves that against the parts already saved.

const MAX_LISTED = 16;

const withoutFragment = (address) => { try { const url = new URL(address); url.hash = ''; return url.href; } catch { return null; } };

/** The same page: the same address apart from its fragment. */
export function samePage(a, b) {
  const left = withoutFragment(a);
  return left !== null && left === withoutFragment(b);
}

/**
 * videos: what the tab shows now (resolveTab). Returns sources to offer the job, each naming where it was seen.
 * Every candidate of the job's kind is offered. Where a video sits on the page is not used: after a reload the
 * elements are numbered in the order they start playing, and a playlist the page loaded is listed under every
 * element it could belong to (both measured in Chromium), so position says nothing about which video is which.
 */
export function offersFor(job, videos, tabId) {
  const wanted = job.candidate ?? {};
  const offers = [];
  const seen = new Set();
  for (const video of videos ?? []) {
    for (const option of video.options ?? []) {
      if (option.kind !== wanted.kind || option.url === wanted.url || !/^https?:\/\//i.test(option.url ?? '')) continue;
      if (seen.has(option.url) || offers.length >= MAX_LISTED) continue;
      seen.add(option.url);
      offers.push({ url: option.url, kind: option.kind, frameUrl: video.frameUrl, evidence: option.evidence, witness: option.witness ?? 'browser', tabId, documentId: video.documentId });
    }
  }
  return offers;
}
