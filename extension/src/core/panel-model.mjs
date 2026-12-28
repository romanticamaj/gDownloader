// Turns what detection found into what the panel shows: one entry per video with
// its state, facts, choices, size, a suggested file name and whether it fits.
import { describeMedia, spaceCheck } from './estimate.mjs';
import { fileName, reserveName, suggestTitle } from './naming.mjs';

const ORDER = { ready: 0, ambiguous: 0, 'needs-playback': 1, unsupported: 2 };

function lastSegment(url) {
  try {
    const parts = new URL(url).pathname.split('/').filter(Boolean);
    return parts.length ? decodeURIComponent(parts.at(-1)) : null;
  } catch {
    return null;
  }
}

/** A short, recognisable form of an address: host, an ellipsis for skipped folders, the last name. */
function shortAddress(url) {
  try {
    const { host, pathname } = new URL(url);
    const parts = pathname.split('/').filter(Boolean);
    return parts.length > 1 ? `${host}/…/${parts.at(-1)}` : `${host}/${parts[0] ?? ''}`;
  } catch {
    return String(url).slice(0, 60);
  }
}

function title(video, option, { date, videosOnPage }) {
  const hints = video.hints ?? {};
  // Structured page data names one video; on a page with several it cannot be tied to this one.
  const candidates = [
    { value: hints.videoObject, from: 'video-object', matchesVideo: videosOnPage === 1 },
    { value: hints.label, from: 'element-label' },
    { value: hints.title, from: 'element-label' },
    { value: hints.caption, from: 'caption' },
    { value: hints.ogTitle, from: 'og-title' },
    { value: hints.pageTitle, from: 'page-title' },
    // Only a file's own name says anything; a playlist is called "index" or "master" everywhere.
    { value: option?.kind === 'file' ? lastSegment(option.url)?.replace(/\.[a-z0-9]{2,4}$/i, '') : null, from: 'url' },
  ].filter((candidate) => typeof candidate.value === 'string' && candidate.value.trim());
  return suggestTitle(candidates, { date, id: video.id });
}

const variantLabel = (item) => (item.frameRate ? `${item.height}p, ${Math.round(item.frameRate * 100) / 100} fps` : `${item.height}p`);

/**
 * video: one entry of resolveTab's `videos`. described: describeOption's answer for the
 * source in use, or null while it is still being looked at.
 * context: { date, videosOnPage, available (bytes free, or null), choice (a chosen source address) }.
 */
export function panelVideo(video, described, context) {
  const options = video.options ?? [];
  const several = video.state === 'ambiguous';
  const option = several ? options.find((item) => item.url === context.choice) ?? null : options[0] ?? null;
  const sources = several ? options.map((item) => ({ url: item.url, kind: item.kind, label: shortAddress(item.url), duration: item.duration ?? null })) : null;
  const element = { width: video.width, height: video.height, duration: video.duration };
  const base = { id: video.key, state: video.state, reason: video.reason ?? null, title: title(video, option, context).title, titleFrom: title(video, option, context).from,
    details: describeMedia({ element }), variants: [], variant: null, estimate: null, fileName: null, space: null, sources, choice: null,
    url: null, kind: null, parts: null, pending: false, queued: false };
  if (video.state === 'needs-playback' || video.state === 'unsupported' || !option) return base;
  const chosen = { ...base, state: 'ready', choice: several ? option.url : null, url: option.url, kind: option.kind };
  if (!described) return { ...chosen, pending: true };
  if (described.unsupported) return { ...chosen, state: 'unsupported', reason: described.unsupported };
  const { estimate } = described;
  const exact = estimate && estimate.low === estimate.high;
  const room = spaceCheck(estimate, context.available);
  const container = described.details.container?.value ?? 'mp4';
  return { ...chosen, details: described.details, parts: described.parts ?? null,
    variants: described.variants.map((item) => ({ id: item.id, height: item.height, label: variantLabel(item) })), variant: described.variant,
    estimate: estimate ? { bytes: estimate.bytes, low: exact ? null : estimate.low, high: exact ? null : estimate.high, from: estimate.from } : null,
    fileName: fileName(chosen.title, container === 'webm' ? 'webm' : 'mp4', { date: context.date, id: video.id }),
    space: room.enough === false ? { needed: room.needed, available: room.available } : null };
}

/** entries: [{ video, described, choice }] in page order. What can be downloaded comes first. */
export function panelVideos(entries, { date, available }) {
  const taken = new Set();
  return entries
    .map(({ video, described, choice }, index) => ({ index, item: panelVideo(video, described, { date, available, choice, videosOnPage: entries.length }) }))
    .sort((a, b) => ORDER[a.item.state] - ORDER[b.item.state] || a.index - b.index)
    .map(({ item }) => (item.fileName ? { ...item, fileName: reserveName(item.fileName, taken) } : item));
}
