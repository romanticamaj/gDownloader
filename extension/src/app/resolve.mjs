// What can be downloaded from a tab: the page sensor's videos, matched with the
// playlists the page loaded, each confirmed by looking at its content.
import { describeManifest, mergeObserved, resolveAll, urlsToCheck } from '../core/observed.mjs';
import { requestPolicy } from '../core/request-policy.mjs';
import { pageFetch } from './page-fetch.mjs';
import { readObserved } from './observer.mjs';
import { playlistText } from './read.mjs';
import { scanTab } from './scan.mjs';

/**
 * fetch: the extension's own. viaPage(documentId): a fetch that asks through that document
 * of the tab (page-fetch.mjs); used for addresses only the page itself vouches for, so the
 * browser applies to the read whatever it applies to the page.
 */
export async function resolveTab({ chrome, fetch, viaPage = (documentId) => pageFetch(chrome, { tabId, documentId }) }, tabId) {
  const scan = await scanTab(chrome, tabId);
  if (!scan.ok) return { ...scan, videos: [] };
  // Two witnesses of what the page loaded: the browser (only for origins the extension was allowed) and the page itself.
  const observed = mergeObserved(await readObserved(chrome, tabId), scan.resources ?? []);
  const described = {};
  const seen = new Map(observed.map((item) => [item.url, item]));
  // The frame whose markup named an address decides how far that address is trusted.
  const namer = (url) => scan.candidates.find((item) => item.source.url === url || item.declared.includes(url))?.frameUrl;
  await Promise.all(urlsToCheck(scan.candidates, observed).map(async (url) => {
    const sighting = seen.get(url);
    // The address an element has itself loaded counts as seen, on the page's word.
    const playing = !sighting && scan.candidates.some((item) => item.loaded && item.source.kind === 'url' && item.source.url === url);
    const policy = requestPolicy(url, { namedBy: namer(url) ?? sighting?.frameUrl, observed: !!sighting || playing, witness: playing ? 'page' : sighting?.witness ?? 'browser' });
    const read = sighting?.witness === 'page' ? viaPage(sighting.documentId) : fetch;
    if (policy.allowed) described[url] = describeManifest(await playlistText(read, url, policy), url);
  }));
  return { ok: true, videos: resolveAll(scan.candidates, observed, described) };
}
