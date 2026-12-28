// What can be downloaded from a tab: the page sensor's videos, matched with the
// playlists the page loaded, each confirmed by looking at its content.
import { describeManifest, resolveAll, urlsToCheck } from '../core/observed.mjs';
import { requestPolicy } from '../core/request-policy.mjs';
import { readObserved } from './observer.mjs';
import { playlistText } from './read.mjs';
import { scanTab } from './scan.mjs';

export async function resolveTab({ chrome, fetch }, tabId) {
  const scan = await scanTab(chrome, tabId);
  if (!scan.ok) return { ...scan, videos: [] };
  const observed = await readObserved(chrome, tabId);
  const described = {};
  const seen = new Set(observed.map((item) => item.url));
  // The frame whose markup named an address decides how far that address is trusted.
  const namer = (url) => scan.candidates.find((item) => item.source.url === url || item.declared.includes(url))?.frameUrl;
  await Promise.all(urlsToCheck(scan.candidates, observed).map(async (url) => {
    const policy = requestPolicy(url, { namedBy: namer(url), observed: seen.has(url) });
    if (policy.allowed) described[url] = describeManifest(await playlistText(fetch, url, policy), url);
  }));
  return { ok: true, videos: resolveAll(scan.candidates, observed, described) };
}
