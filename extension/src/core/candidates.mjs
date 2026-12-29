// From what the page sensor reports to a list of download candidates. Pure.
// Everything in a report is page-controlled, so it is bounded and typed first.
import { MAX_URL_LENGTH } from './constants.mjs';
import { relevantResource } from './observed.mjs';

export const MAX_VIDEOS_PER_FRAME = 32;
const MAX_SOURCES = 16;
const MAX_RESOURCES = 64;
const MAX_HINT = 300;
const PAGE_HINTS = ['pageTitle', 'ogTitle', 'videoObject'];
const VIDEO_HINTS = ['label', 'title', 'caption'];

const text = (value, max) => (typeof value === 'string' ? value.slice(0, max) : '');
const hint = (value) => (typeof value === 'string' && value.trim() ? value.trim().slice(0, MAX_HINT) : null);
const positive = (value) => (typeof value === 'number' && Number.isFinite(value) && value > 0 ? value : null);
const finite = (value) => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
const pick = (object, names) => Object.fromEntries(names.map((name) => [name, hint(object?.[name])]));

function normalizeVideo(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string') return null;
  return {
    id: raw.id.slice(0, 32),
    epoch: Number.isInteger(raw.epoch) && raw.epoch >= 0 ? raw.epoch : 0,
    currentSrc: text(raw.currentSrc, MAX_URL_LENGTH + 1),
    src: text(raw.src, MAX_URL_LENGTH + 1),
    sources: (Array.isArray(raw.sources) ? raw.sources : []).slice(0, MAX_SOURCES)
      .map((source) => ({ src: text(source?.src, MAX_URL_LENGTH + 1), type: text(source?.type, 100) })),
    hasSrcObject: !!raw.hasSrcObject,
    hasMediaKeys: !!raw.hasMediaKeys,
    readyState: Number.isInteger(raw.readyState) ? raw.readyState : 0,
    width: positive(raw.width), height: positive(raw.height), duration: positive(raw.duration),
    rect: { x: finite(raw.rect?.x), y: finite(raw.rect?.y), width: finite(raw.rect?.width), height: finite(raw.rect?.height) },
    visible: raw.visible === true,
    startedAt: positive(raw.startedAt),
    previousStartedAt: raw.previousStartedAt === 0 ? 0 : positive(raw.previousStartedAt),
    hints: pick(raw.hints, VIDEO_HINTS),
  };
}

export function normalizeSnapshot(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.videos)) return null;
  return {
    documentId: text(raw.documentId, 64),
    url: text(raw.url, MAX_URL_LENGTH),
    top: raw.top === true,
    hints: pick(raw.hints, PAGE_HINTS),
    videos: raw.videos.slice(0, MAX_VIDEOS_PER_FRAME).map(normalizeVideo).filter(Boolean),
    // Addresses the page loaded, as its own resource timing list has them.
    resources: (Array.isArray(raw.resources) ? raw.resources : []).filter((item) => item && typeof item.url === 'string').slice(0, MAX_RESOURCES)
      .map((item) => ({ url: text(item.url, MAX_URL_LENGTH + 1), type: text(item.type, 24), time: finite(item.time), status: Number.isInteger(item.status) ? item.status : 0 })),
  };
}

const result = (kind, state, reason = null, url = null) => ({ kind, url, state, reason });

function web(address) {
  if (address.length > MAX_URL_LENGTH) return result('none', 'unsupported', 'url-too-long');
  return /^https?:\/\//i.test(address) ? result('url', 'ready', null, address) : null;
}

/** What kind of source a video element has, and whether anything can be done with it yet. */
export function classifySource(video) {
  if (video.hasSrcObject) return result('stream', 'unsupported', 'media-stream');
  const current = video.currentSrc || video.src || '';
  if (/^blob:/i.test(current)) return video.hasMediaKeys ? result('blob', 'unsupported', 'protected') : result('blob', 'needs-network');
  if (current) return web(current) ?? result('none', 'unsupported', 'scheme');
  for (const source of video.sources ?? []) {
    const found = source.src && web(source.src);
    if (found) return found;
  }
  return result('none', 'needs-playback', 'no-source');
}

const area = (item) => (item.visible ? item.rect.width * item.rect.height : -1);

/** `frames` is one entry per frame: { frameId, result } as the sensor returned it. */
export function candidatesFromFrames(frames) {
  // The page identifier assigned by the browser, when given, is what network observations carry too.
  const snapshots = [];
  for (const frame of frames) {
    const snapshot = normalizeSnapshot(frame.result);
    if (snapshot) snapshots.push({ frameId: frame.frameId, snapshot, documentId: typeof frame.documentId === 'string' ? frame.documentId.slice(0, 64) : snapshot.documentId });
  }
  const top = snapshots.find((frame) => frame.snapshot.top)?.snapshot ?? null;
  const list = [];
  for (const { frameId, documentId, snapshot } of snapshots) {
    for (const video of snapshot.videos) {
      const source = classifySource(video);
      const declared = [video.src, ...video.sources.map((item) => item.src)]
        .filter((url) => /^https?:\/\//i.test(url) && url.length <= MAX_URL_LENGTH && url !== source.url);
      list.push({
        key: `${frameId}:${documentId}:${video.id}:${video.epoch}`,
        frameId, documentId, id: video.id, epoch: video.epoch,
        pageUrl: top?.url ?? snapshot.url, frameUrl: snapshot.url,
        source, declared: [...new Set(declared)], startedAt: video.startedAt, previousStartedAt: video.previousStartedAt,
        width: video.width, height: video.height, duration: video.duration, rect: video.rect, visible: video.visible,
        // The browser has read this element's media far enough to know what it is: its address was loaded.
        loaded: video.readyState >= 1,
        // Named after the page the user is looking at; the element's own labels ride along.
        hints: { ...(top?.hints ?? snapshot.hints), ...video.hints },
      });
    }
  }
  return list.map((item, index) => ({ item, index })).sort((a, b) => area(b.item) - area(a.item) || a.index - b.index).map(({ item }) => item);
}

/** A candidate is only good while the same element in the same page still plays the same load. */
export const isStale = (candidate, current) => !current.some((item) => item.key === candidate.key);

/**
 * The addresses each frame loaded that could be playlists, in the shape network
 * observations have. This is what finds a playlist on another origin when the
 * extension was only allowed the page's own site: the browser reports such a
 * request to the page, not to the extension.
 */
export function resourcesFromFrames(frames) {
  const list = [];
  for (const frame of frames) {
    const snapshot = normalizeSnapshot(frame.result);
    if (!snapshot) continue;
    const documentId = typeof frame.documentId === 'string' ? frame.documentId.slice(0, 64) : snapshot.documentId;
    for (const item of snapshot.resources) {
      const hint = relevantResource(item);
      // `witness`: the page said so, the browser did not. `frameUrl`: which page said it.
      if (hint) list.push({ url: item.url, documentId, frameId: frame.frameId, time: item.time, hint, witness: 'page', frameUrl: snapshot.url });
    }
  }
  return list;
}
