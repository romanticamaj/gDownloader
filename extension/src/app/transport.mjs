// Fetching the bytes of a download. `fetch` is passed in: the extension page's own, or
// one that asks through the source page (page-fetch.mjs). Every request carries a policy
// from core/request-policy.mjs, and nothing is handed on for storing until the answer
// has been checked against what was asked.
import { MAX_MANIFEST_BYTES, MAX_SEGMENT_BYTES } from '../core/constants.mjs';
import { requestInit } from '../core/request-policy.mjs';
import { checkPartial, describeProbe, validatorOf } from '../core/transfer.mjs';

const IDLE_MS = 30000;

export function transferError(kind, extra = {}) {
  const error = new Error(`Transfer failed: ${kind}${extra.status ? ` (${extra.status})` : ''}`);
  return Object.assign(error, { kind }, extra);
}

const headerFacts = (response) => ({
  status: response.status,
  contentRange: response.headers.get('content-range'), contentLength: response.headers.get('content-length'),
  etag: response.headers.get('etag'), lastModified: response.headers.get('last-modified'), contentType: response.headers.get('content-type'),
});

// One request with its own abort handle, tied to the caller's.
async function send(fetch, url, { policy, headers = {}, signal }) {
  if (!policy?.allowed) throw transferError('refused', { reason: policy?.reason ?? null });
  const control = new AbortController();
  const outer = () => control.abort();
  if (signal?.aborted) throw transferError('aborted');
  signal?.addEventListener('abort', outer, { once: true });
  const release = () => signal?.removeEventListener('abort', outer);
  try {
    const response = await fetch(url, { ...requestInit(policy), headers, signal: control.signal });
    return { response, control, release };
  } catch (error) {
    release();
    throw transferError(signal?.aborted ? 'aborted' : error?.sourceGone ? 'source-gone' : 'network');
  }
}

const httpError = (response) => {
  const wait = /^\d{1,6}$/.test(response.headers.get('retry-after') ?? '') ? Number(response.headers.get('retry-after')) : null;
  return transferError('http', { status: response.status, retryAfter: wait });
};

/** Ask for the first byte of a file: { total, ranged, validator, type }. The body is not downloaded. */
export async function probeFile({ fetch, url, policy, signal }) {
  const { response, control, release } = await send(fetch, url, { policy, headers: { Range: 'bytes=0-0' }, signal });
  control.abort();
  release();
  if (!response.ok) throw httpError(response);
  const facts = headerFacts(response);
  // A page reading another origin is told "partial" but not which part of how much.
  // Ranges work; the size takes a second request, whose body is not downloaded either.
  if (response.limitedHeaders && facts.status === 206 && facts.contentRange === null) {
    const second = await send(fetch, url, { policy, signal });
    second.control.abort();
    second.release();
    if (second.response.status !== 200) throw second.response.ok ? transferError('invalid', { status: second.response.status }) : httpError(second.response);
    const whole = describeProbe(headerFacts(second.response));
    return { ...whole, ranged: whole.total !== null };
  }
  return describeProbe(facts);
}

/**
 * Open one unit: an address (a whole resource) or { url, offset, length } (part of a file).
 * ifRange: the validator the earlier parts were fetched under. total: the file size learned earlier.
 * maxBytes: the most a whole resource may hold (a part of a stream by default; a whole file when asked).
 * lengthUnknown: take whatever arrives, up to maxBytes, whatever length was announced (text, which servers send packed).
 * Returns { chunks, expectedBytes, validator }; `chunks` yields the bytes and throws a typed
 * error if the body is cut, stalls, or runs past what was asked for.
 */
export async function openUnit({ fetch, unit, policy, signal, ifRange = null, total = null, idleMs = IDLE_MS, maxBytes = MAX_SEGMENT_BYTES, lengthUnknown = false }) {
  const ranged = typeof unit !== 'string';
  const url = ranged ? unit.url : unit;
  const headers = ranged ? { Range: `bytes=${unit.offset}-${unit.offset + unit.length - 1}`, ...(ifRange ? { 'If-Range': ifRange } : {}) } : {};
  const { response, control, release } = await send(fetch, url, { policy, headers, signal });
  const refuse = (error) => { control.abort(); release(); return error; };
  // A playlist that arrived from another origin than the one asked: its addresses would be judged by the wrong origin.
  if (lengthUnknown && response.crossedOrigin) throw refuse(transferError('refused', { reason: 'redirect' }));
  const facts = headerFacts(response);
  const validator = validatorOf(facts);

  if (!response.ok && response.status !== 416) throw refuse(httpError(response));
  let expectedBytes;
  if (ranged) {
    const moved = ifRange !== null && validator !== null && validator !== ifRange;
    const reason = checkPartial(facts, unit, { total, hidden: response.limitedHeaders === true });
    if (reason) throw refuse(transferError(moved && reason === 'range-ignored' ? 'changed' : reason, { status: response.status }));
    if (moved) throw refuse(transferError('changed', { status: response.status }));
    expectedBytes = unit.length;
  } else {
    if (response.status !== 200) throw refuse(transferError('invalid', { status: response.status }));
    // A packed answer announces the length of its packed form; what arrives here is already unpacked.
    const packed = lengthUnknown || !/^(identity)?$/i.test((response.headers.get('content-encoding') ?? '').trim());
    expectedBytes = !packed && /^\d+$/.test(facts.contentLength ?? '') ? Number(facts.contentLength) : null;
    if (expectedBytes !== null && expectedBytes > maxBytes) throw refuse(transferError('too-large'));
  }
  if (!response.body) throw refuse(transferError('network'));
  const limit = expectedBytes ?? maxBytes;

  async function* chunks() {
    const reader = response.body.getReader();
    let received = 0;
    let stalled = false;
    try {
      for (;;) {
        let timer;
        const idle = new Promise((_, reject) => { timer = setTimeout(() => { stalled = true; control.abort(); reject(new Error('stalled')); }, idleMs); });
        let step;
        try {
          step = await Promise.race([reader.read(), idle]);
        } catch (error) {
          throw transferError(signal?.aborted ? 'aborted' : stalled ? 'stalled' : error?.sourceGone ? 'source-gone' : 'network');
        } finally {
          clearTimeout(timer);
        }
        if (step.done) break;
        received += step.value.byteLength;
        if (received > limit) throw transferError('too-large');
        yield step.value;
      }
      if (expectedBytes !== null && received !== expectedBytes) throw transferError('truncated', { received, expectedBytes });
    } finally {
      // Also reached when the consumer stops early: let go of the connection.
      control.abort();
      release();
      reader.cancel().catch(() => {});
    }
  }
  return { chunks: chunks(), expectedBytes, validator };
}

const turnedAway = (error) => error.kind === 'http' && (error.status === 401 || error.status === 403);

/**
 * The ladder of request contexts, in order of preference: [{ name, fetch }]. When one
 * is turned away (401, 403, or a request the browser would not let it read) the next
 * is tried; what worked is remembered per origin. When none is let in, the error says
 * so (`blocked`) and nothing is retried here.
 */
// Each context says how a pinned request (core/request-policy.mjs, rule 7) is kept to public addresses:
//   pin 'option'  (default) the request carries the pin and the browser enforces it;
//   pin 'browser' the source page's own context, where the browser applies the page's own limits;
//   pin 'none'    this browser cannot enforce it here, so pinned requests are not made in this context.
export function createTransport(contexts) {
  const working = new Map();
  async function attempt(url, policy, run) {
    const origin = new URL(url).origin;
    const pinned = Boolean(policy?.addressSpace);
    const usable = (index) => !(pinned && contexts[index].pin === 'none');
    const from = (index) => { for (let at = index; at < contexts.length; at += 1) if (usable(at)) return at; return -1; };
    let index = from(working.get(origin) ?? 0);
    if (index < 0) index = from(0);
    if (index < 0) throw transferError('refused', { reason: 'unpinnable' });
    for (;;) {
      const own = contexts[index].pin === 'browser' && pinned ? { ...policy, addressSpace: undefined } : policy;
      try {
        const result = await run(contexts[index].fetch, own);
        working.set(origin, index);
        return { ...result, context: contexts[index].name };
      } catch (error) {
        const next = turnedAway(error) || error.kind === 'network' ? from(index + 1) : -1;
        if (next >= 0) { index = next; continue; }
        if (turnedAway(error)) error.blocked = true;
        throw error;
      }
    }
  }
  /** The whole text of a small resource (a playlist), through the same ladder. */
  async function readText({ url, policy, signal, maxBytes = MAX_MANIFEST_BYTES }) {
    return attempt(url, policy, async (fetch, own) => {
      const opened = await openUnit({ fetch, unit: url, policy: own, signal, maxBytes, lengthUnknown: true });
      const parts = [];
      let size = 0;
      for await (const chunk of opened.chunks) { parts.push(chunk); size += chunk.byteLength; }
      const bytes = new Uint8Array(size);
      let at = 0;
      for (const part of parts) { bytes.set(part, at); at += part.byteLength; }
      return { text: new TextDecoder().decode(bytes) };
    });
  }
  return {
    readText,
    openUnit: (options) => attempt(typeof options.unit === 'string' ? options.unit : options.unit.url, options.policy, (fetch, policy) => openUnit({ ...options, policy, fetch })),
    probeFile: (options) => attempt(options.url, options.policy, (fetch, policy) => probeFile({ ...options, policy, fetch })),
    contextFor: (url) => contexts[working.get(new URL(url).origin) ?? 0].name,
  };
}
