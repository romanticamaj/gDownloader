// The network side of detection. A player fed by the page (a Blob URL) says nothing
// about where its media comes from; the playlists its page loaded do. Pure: what was
// observed and what each address turned out to contain are passed in.
import { MAX_MANIFEST_BYTES, MAX_URL_LENGTH } from './constants.mjs';
import { dashTracks } from './dash.mjs';
import { resolveUrl } from './errors.mjs';
import { describeHls } from './hls.mjs';
import { sniffManifest } from './sniff.mjs';

export const MAX_OBSERVED_PER_TAB = 40;
export const MAX_CONTENT_CHECKS = 12;
const MAX_CHILDREN = 256;
// A player may fetch its playlist a little before it attaches to the element.
const EARLY_MS = 10000;
const SAME_LENGTH_S = 1;
const TYPES = ['xmlhttprequest', 'media', 'other', 'object'];
const NEVER = /^(video|audio|image|font)\/|json|javascript|ecmascript|css|html|wasm/;
const MAYBE = /^(text\/plain|text\/xml|application\/xml|application\/octet-stream|binary\/octet-stream|application\/x-[\w.+-]+)?$/;

/** Is this response worth remembering? 'manifest' when it says so, 'possible' when it might be. */
export function relevantResponse({ url, type, method, statusCode, contentType, contentLength }) {
  if (method !== 'GET' || (statusCode !== 200 && statusCode !== 206) || !TYPES.includes(type)) return null;
  if (typeof url !== 'string' || url.length > MAX_URL_LENGTH || !/^https?:\/\//i.test(url)) return null;
  if (typeof contentLength === 'number' && contentLength > MAX_MANIFEST_BYTES) return null;
  const mime = String(contentType ?? '').split(';')[0].trim().toLowerCase();
  if (/mpegurl|dash\+xml/.test(mime) || /\.(m3u8|mpd)([?#]|$)/i.test(url)) return 'manifest';
  if (type !== 'xmlhttprequest' || NEVER.test(mime)) return null;
  return MAYBE.test(mime) ? 'possible' : null;
}

/** Add one observation to a tab's bounded memory. Returns the same list when nothing changes. */
export function noteResponse(list, entry, { max = MAX_OBSERVED_PER_TAB } = {}) {
  if (list.some((item) => item.url === entry.url && item.documentId === entry.documentId)) return list;
  const next = [...list, entry];
  while (next.length > max) {
    const guess = next.findIndex((item) => item.hint !== 'manifest');
    next.splice(guess === -1 ? 0 : guess, 1);
  }
  return next;
}

/** What a response body is, if it is a playlist at all. */
export function describeManifest(text, url) {
  const sniffed = typeof text === 'string' ? sniffManifest(text) : null;
  if (!sniffed) return null;
  if (sniffed === 'dash') {
    try {
      return { kind: 'dash', role: 'mpd', duration: dashTracks(text, url).duration ?? null, unsupported: null, children: [] };
    } catch (error) {
      return error?.reason && error.reason !== 'not-dash' ? { kind: 'dash', role: 'mpd', duration: null, unsupported: error.reason, children: [] } : null;
    }
  }
  const info = describeHls(text);
  // Children only serve to recognise an observed variant as part of its master, and at
  // most a few dozen responses are remembered, so a few hundred distinct ones is plenty.
  const found = new Set();
  if (sniffed === 'hls-master') {
    const refer = (reference) => { if (found.size < MAX_CHILDREN) try { found.add(resolveUrl(reference, url)); } catch { /* an unusable reference is no child */ } };
    info.variants.forEach((variant) => variant.uri && refer(variant.uri));
    for (const line of text.split(/\r?\n/)) {
      if (found.size >= MAX_CHILDREN) break;
      // Renditions, and the key-frame playlists a player loads for scrubbing.
      const uri = line.startsWith('#EXT-X-MEDIA:') || line.startsWith('#EXT-X-I-FRAME-STREAM-INF:') ? /URI="([^"]*)"/.exec(line)?.[1] : null;
      if (uri) refer(uri);
    }
  }
  const children = [...found];
  return { kind: 'hls', role: sniffed === 'hls-master' ? 'master' : 'media', duration: sniffed === 'hls-media' ? info.duration : null,
    unsupported: info.unsupported[0] ?? null, children };
}

const pathOf = (url) => url.split(/[?#]/)[0];
const option = (url, described, evidence) => (described
  ? { url, kind: described.kind, evidence, duration: described.duration, unsupported: described.unsupported }
  : { url, kind: 'file', evidence, duration: null, unsupported: null });

/**
 * Which sources a video can be downloaded from.
 * `observed`: this tab's remembered responses. `described`: address -> describeManifest
 * result, null when the content was checked and is not a playlist, absent when unchecked.
 */
export function resolveOptions(candidate, observed, described, { playersNearby = 0 } = {}) {
  const { source } = candidate;
  if (source.state === 'unsupported') return { state: 'unsupported', reason: source.reason, options: [] };
  const pool = observed.filter((item) => item.documentId === candidate.documentId && described[item.url]);
  // A playlist a master names is part of that master. Servers sign such addresses anew on every fetch, in the
  // query, so the address is compared without it — except where the master's own path is the same, and the
  // query is then all that tells them apart. This groups what was loaded; it proves nothing about content.
  const children = new Set(pool.flatMap((item) => described[item.url].children.flatMap((child) => (pathOf(child) === pathOf(item.url) ? [child] : [child, pathOf(child)]))));
  const roots = pool.filter((item) => !children.has(item.url) && !children.has(pathOf(item.url)));
  // A master has no length of its own; a quality of it that was loaded has.
  const lengthOf = (item) => {
    const own = described[item.url];
    if (own.duration !== null) return own.duration;
    const named = new Set(own.children.flatMap((child) => [child, pathOf(child)]));
    return pool.map((other) => (named.has(other.url) || named.has(pathOf(other.url)) ? described[other.url].duration : null)).find((length) => length !== null) ?? null;
  };
  const started = candidate.startedAt ?? null;
  const before = candidate.previousStartedAt ?? null;
  // Playlists that could belong to this load: any when its start is unknown; otherwise those
  // seen once it began, or failing that shortly before, unless an earlier load of the same
  // element was already running then (they were that load's).
  const forThisLoad = (items) => {
    if (started === null) return items;
    const after = items.filter((item) => item.time >= started);
    if (after.length) return after;
    const early = items.filter((item) => item.time >= started - EARLY_MS);
    const first = early.filter((item) => before === null || item.time < before - EARLY_MS);
    if (first.length || !candidate.duration) return first;
    // A player may start its element twice for one video, or fetch the next video's playlist before switching
    // to it. Such a playlist is taken on proof only: its length is the length the element now has.
    return early.filter((item) => { const length = lengthOf(item); return length !== null && Math.abs(length - candidate.duration) <= SAME_LENGTH_S; });
  };
  // Who saw the load travels with the option: the page's word is trusted less than the browser's.
  const fromNetwork = (items) => items.map((item) => ({ ...option(item.url, described[item.url], 'observed'), witness: item.witness === 'page' ? 'page' : 'browser' }));

  let options;
  if (source.kind === 'url') {
    const own = { ...option(source.url, described[source.url], 'element'), loaded: candidate.loaded === true };
    // A plain file in a page that loaded playlists, with no page-fed player to own them, may be a pre-roll.
    options = own.kind === 'file' && !playersNearby ? [...fromNetwork(roots.filter((item) => item.url !== source.url)), own] : [own];
  } else {
    const declared = (candidate.declared ?? []).filter((url) => described[url]).map((url) => option(url, described[url], 'declared'));
    const taken = new Set(declared.map((item) => item.url));
    options = [...declared, ...fromNetwork(forThisLoad(roots).filter((item) => !taken.has(item.url)))];
  }

  const rank = (item) => (item.unsupported ? 4 : 0) + (item.kind === 'file' ? 2 : 0) + (item.evidence === 'declared' ? 0 : 1);
  options = options.map((item, index) => ({ item, index }))
    .sort((a, b) => rank(a.item) - rank(b.item) || (b.item.duration ?? -1) - (a.item.duration ?? -1) || a.index - b.index).map(({ item }) => item);
  const usable = options.filter((item) => !item.unsupported);
  if (!options.length) return { state: 'needs-playback', reason: 'no-source', options };
  if (!usable.length) return { state: 'unsupported', reason: options[0].unsupported, options };
  if (usable.length === 1 || usable.filter((item) => item.evidence === 'declared').length === 1) return { state: 'ready', reason: null, options };
  // The element's length describes what it is playing: useful for a page-fed player, not for a file.
  const length = source.kind === 'url' ? null : candidate.duration;
  const same = length ? usable.filter((item) => item.duration !== null && Math.abs(item.duration - length) <= Math.max(1, length * 0.02)) : [];
  if (same.length === 1) return { state: 'ready', reason: null, options: [same[0], ...options.filter((item) => item !== same[0])] };
  return { state: 'ambiguous', reason: null, options };
}

/** Resolve every candidate of a tab. Each result is the candidate plus its state, reason and options. */
export function resolveAll(candidates, observed, described) {
  const fed = (item) => item.source.kind === 'blob' || item.source.kind === 'none';
  const resolve = (candidate, list) => ({ ...candidate, ...resolveOptions(candidate, list, described,
    { playersNearby: candidates.filter((other) => other !== candidate && other.documentId === candidate.documentId && fed(other)).length }) });
  const first = candidates.map((candidate) => resolve(candidate, observed));
  // An element that has loaded nothing may be offered what its page fetched ahead of playback, but not what a
  // playing element of that page was matched with.
  const idle = (item) => item.source.kind === 'none' && (item.startedAt ?? null) === null;
  const taken = new Set(first.filter((item) => item.source.kind === 'blob' && (item.startedAt ?? null) !== null)
    .flatMap((item) => item.options.filter((option) => option.evidence === 'observed').map((option) => `${item.documentId} ${option.url}`)));
  if (!taken.size) return first;
  // The qualities a taken master names go with it.
  for (const entry of [...taken]) {
    const [documentId, url] = entry.split(' ');
    for (const child of described[url]?.children ?? []) { taken.add(`${documentId} ${child}`); taken.add(`${documentId} ${pathOf(child)}`); }
  }
  const free = (seen) => !taken.has(`${seen.documentId} ${seen.url}`) && !taken.has(`${seen.documentId} ${pathOf(seen.url)}`);
  return first.map((item, index) => (idle(item) ? resolve(candidates[index], observed.filter(free)) : item));
}

/** The addresses whose content should be looked at, likeliest first, capped. */
export function urlsToCheck(candidates, observed, { max = MAX_CONTENT_CHECKS } = {}) {
  const documents = new Set(candidates.map((item) => item.documentId));
  const seen = observed.filter((item) => documents.has(item.documentId)).sort((a, b) => b.time - a.time);
  const urls = [
    ...candidates.filter((item) => item.source.kind === 'url').map((item) => item.source.url),
    ...candidates.filter((item) => item.source.kind !== 'url').flatMap((item) => item.declared ?? []),
    ...seen.filter((item) => item.hint === 'manifest').map((item) => item.url),
    ...seen.filter((item) => item.hint !== 'manifest').map((item) => item.url),
  ];
  return [...new Set(urls)].slice(0, max);
}

// Names that are plainly something other than a playlist.
const NOT_A_PLAYLIST = /\.(ts|m4s|mp4|m4v|m4a|aac|mp3|webm|mov|js|mjs|css|json|png|jpe?g|gif|webp|avif|svg|ico|woff2?|ttf|otf|html?|vtt|srt|key|wasm|map)$/i;

/** The same question for an address from a page's resource timing list, which has no content type. */
export function relevantResource({ url, type, status }) {
  // A timing entry exists for a load that failed or that the page was not allowed to read (status 0): that is an attempt, not a load.
  if (status !== 200 && status !== 206) return null;
  if (typeof url !== 'string' || url.length > MAX_URL_LENGTH || !/^https?:\/\//i.test(url)) return null;
  const path = url.split(/[?#]/)[0];
  if (/\.(m3u8|mpd)$/i.test(path)) return 'manifest';
  if (type !== 'fetch' && type !== 'xmlhttprequest') return null;
  return NOT_A_PLAYLIST.test(path) ? null : 'possible';
}

/** One bounded list from what the browser observed and what the pages reported; the browser's entry wins. */
export function mergeObserved(observed, reported) {
  return reported.reduce((list, entry) => noteResponse(list, entry), observed);
}
