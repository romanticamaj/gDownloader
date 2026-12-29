// Small, bounded reads from the network. Every request here carries a policy from
// core/request-policy.mjs: whether it may be made, with or without the user's session.
import { requestInit } from '../core/request-policy.mjs';
import { sniffManifest } from '../core/sniff.mjs';

const HEAD_BYTES = 65536;
const PLAYLIST_BYTES = 4 * 1024 * 1024;
const CHECK_MS = 8000;

/** Read at most `limit` bytes. `complete` says whether that was the whole resource. */
async function readUpTo(fetch, url, limit, ranged, policy) {
  const control = new AbortController();
  const timer = setTimeout(() => control.abort(), CHECK_MS);
  try {
    const response = await fetch(url, { ...requestInit(policy), signal: control.signal, headers: ranged ? { Range: `bytes=0-${limit - 1}` } : {} });
    if (!response.ok || !response.body) return null;
    // Text names further addresses; from another origin than the one asked, they would be judged by the wrong one.
    if (response.crossedOrigin) { await response.body.cancel().catch(() => {}); return null; }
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
export async function playlistText(fetch, url, policy) {
  if (!policy.allowed) return null;
  const head = await readUpTo(fetch, url, HEAD_BYTES, true, policy);
  if (!head || !sniffManifest(head.text)) return null;
  if (head.complete) return head.text;
  const whole = await readUpTo(fetch, url, PLAYLIST_BYTES, false, policy);
  return whole?.complete ? whole.text : null;
}

/**
 * How many bytes a resource has, from one request for its first byte. A resource is an
 * address, or { url, offset, length } for part of a file (then no request is needed).
 * Returns { bytes, type } or null when the server does not say.
 */
export async function sizeOf(fetch, resource, policy) {
  if (typeof resource !== 'string') return { bytes: resource.length, type: null };
  if (!policy.allowed) return null;
  const control = new AbortController();
  const timer = setTimeout(() => control.abort(), CHECK_MS);
  try {
    const ask = (headers) => fetch(resource, { ...requestInit(policy), signal: control.signal, headers });
    let response = await ask({ Range: 'bytes=0-0' });
    if (!response.ok) return null;
    const total = /\/(\d+)\s*$/.exec(response.headers.get('content-range') ?? '')?.[1];
    // Asked through a page on another origin, the answer says "partial" but not of how much:
    // the length of the whole file is on a second answer, whose body is let go at once.
    if (response.limitedHeaders && response.status === 206 && total === undefined) {
      await response.body?.cancel().catch(() => {});
      response = await ask({});
      if (response.status !== 200) { await response.body?.cancel().catch(() => {}); return null; }
    }
    const length = response.status === 200 ? response.headers.get('content-length') : null;
    await response.body?.cancel().catch(() => {});
    const bytes = Number(total ?? length ?? NaN);
    return Number.isFinite(bytes) && bytes > 0 ? { bytes, type: response.headers.get('content-type') } : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
