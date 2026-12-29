// A download that waits for its source can go on when its page shows the video again.
// This picks which of the sources a page shows now are worth offering. It does not decide
// that one is the same video: the engine proves that against the parts already saved.

const MAX_OFFERS = 4;

const withoutFragment = (address) => { try { const url = new URL(address); url.hash = ''; return url.href; } catch { return null; } };

/** The same page: the same address apart from its fragment. */
export function samePage(a, b) {
  const left = withoutFragment(a);
  return left !== null && left === withoutFragment(b);
}

// A video's key is "frame:page-load:element". The middle part changes with every load; the frame and the element's place do not.
const placeOf = (key) => { const parts = String(key ?? '').split(':'); return parts.length === 3 ? `${parts[0]}:${parts[2]}` : null; };

/** videos: what the tab shows now (resolveTab). Returns sources to offer the job, each naming where it was seen. */
export function offersFor(job, videos, tabId) {
  const wanted = job.candidate ?? {};
  const usable = (videos ?? []).map((video) => ({ video, options: (video.options ?? []).filter((option) => option.kind === wanted.kind && option.url !== wanted.url && /^https?:\/\//i.test(option.url ?? '')) }))
    .filter((entry) => entry.options.length > 0);
  const place = placeOf(job.videoKey);
  const inPlace = place === null ? [] : usable.filter((entry) => placeOf(entry.video.key) === place);
  const offers = [];
  const seen = new Set();
  for (const { video, options } of inPlace.length ? inPlace : usable) {
    for (const option of options) {
      if (seen.has(option.url) || offers.length >= MAX_OFFERS) continue;
      seen.add(option.url);
      offers.push({ url: option.url, kind: option.kind, frameUrl: video.frameUrl, evidence: option.evidence, witness: option.witness ?? 'browser', tabId, documentId: video.documentId });
    }
  }
  return offers;
}
