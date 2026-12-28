// What can be downloaded from a tab: the page sensor's videos, matched with the
// playlists the page loaded, each confirmed by looking at its content.
import { describeManifest, resolveAll, urlsToCheck } from '../core/observed.mjs';
import { sniffManifest } from '../core/sniff.mjs';
import { readObserved } from './observer.mjs';
import { scanTab } from './scan.mjs';

const HEAD_BYTES = 65536;
const PLAYLIST_BYTES = 4 * 1024 * 1024;
const CHECK_MS = 8000;

/** Read at most `limit` bytes. `complete` says whether that was the whole resource. */
async function readUpTo(fetch, url, limit, ranged) {
  const control = new AbortController();
  const timer = setTimeout(() => control.abort(), CHECK_MS);
  try {
    const response = await fetch(url, { credentials: 'include', cache: 'no-store', signal: control.signal, headers: ranged ? { Range: `bytes=0-${limit - 1}` } : {} });
    if (!response.ok || !response.body) return null;
    const reader = response.body.getReader();
    const chunks = [];
    let size = 0;
    let ended = false;
    while (size < limit) {
      const { done, value } = await reader.read();
      if (done) { ended = true; break; }
      chunks.push(value);
      size += value.length;
    }
    if (!ended) await reader.cancel().catch(() => {});
    const total = /\/(\d+)\s*$/.exec(response.headers.get('content-range') ?? '')?.[1];
    const complete = ended && size <= limit && (response.status !== 206 || total === undefined || size >= Number(total));
    const bytes = new Uint8Array(Math.min(size, limit));
    let offset = 0;
    for (const chunk of chunks) { const part = chunk.subarray(0, bytes.length - offset); bytes.set(part, offset); offset += part.length; }
    return { text: new TextDecoder().decode(bytes), complete };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** The text of a playlist, or null when the address holds something else or cannot be read whole. */
async function playlistText(fetch, url) {
  const head = await readUpTo(fetch, url, HEAD_BYTES, true);
  if (!head || !sniffManifest(head.text)) return null;
  if (head.complete) return head.text;
  const whole = await readUpTo(fetch, url, PLAYLIST_BYTES, false);
  return whole?.complete ? whole.text : null;
}

export async function resolveTab({ chrome, fetch }, tabId) {
  const scan = await scanTab(chrome, tabId);
  if (!scan.ok) return { ...scan, videos: [] };
  const observed = await readObserved(chrome, tabId);
  const described = {};
  await Promise.all(urlsToCheck(scan.candidates, observed).map(async (url) => { described[url] = describeManifest(await playlistText(fetch, url), url); }));
  return { ok: true, videos: resolveAll(scan.candidates, observed, described) };
}
