// A `fetch` that asks through the page a video came from. The request then carries
// that page's origin and referrer, and the browser applies to it exactly the rules it
// applies to the page: some servers answer the page and nobody else. `chrome` is
// passed in. Bytes arrive in pieces over a message port, and the page side reads no
// further than this side has taken, so memory stays bounded.
const WINDOW = 4;
const MAX_PIECE_TEXT = 400000;
const KEEP = ['content-length', 'content-range', 'content-type', 'etag', 'last-modified', 'retry-after', 'accept-ranges'];

const gone = () => Object.assign(new Error('The source page is gone or cannot be reached'), { sourceGone: true });
const refused = () => new Error('The page relay refused this request');
const aborted = () => new DOMException('The request was aborted', 'AbortError');

function decode(text) {
  if (typeof Uint8Array.fromBase64 === 'function') return Uint8Array.fromBase64(text);
  const binary = atob(text);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

/** tabId and documentId name the exact document; a page that has navigated since is a different one. */
export function pageFetch(chrome, { tabId, documentId }) {
  let ready = null;
  const ensure = () => {
    ready ??= chrome.scripting.executeScript({ target: { tabId, documentIds: [documentId] }, files: ['src/content/relay.js'] })
      .then(() => true, () => { ready = null; throw gone(); });
    return ready;
  };

  return async function fetchThroughPage(url, init = {}) {
    let target;
    try { target = new URL(url); } catch { throw refused(); }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') throw refused();
    if ((init.method ?? 'GET') !== 'GET' || init.body !== undefined) throw refused();
    const range = init.headers?.Range ?? null;
    if (range !== null && !/^bytes=\d{1,16}-\d{0,16}$/.test(range)) throw refused();
    const signal = init.signal ?? null;
    if (signal?.aborted) throw aborted();
    await ensure();

    const port = chrome.tabs.connect(tabId, { name: 'gdl-fetch', documentId });
    const inbox = [];
    let over = false;
    let head = null;
    let want = null;
    let failure = null;

    const finish = (error = null) => {
      if (over) return;
      over = true;
      failure = error;
      signal?.removeEventListener('abort', onAbort);
      try { port.disconnect(); } catch { /* already gone */ }
      head?.reject(error ?? gone());
      flush();
    };
    function onAbort() { finish(aborted()); }
    // Hand the consumer its next piece, and only then let the page send another.
    function flush() {
      if (!want) return;
      const next = inbox.shift();
      if (next) {
        const taker = want;
        want = null;
        if (next.t === 'data') { taker.give(next.bytes); if (!over) try { port.postMessage({ t: 'more', n: 1 }); } catch { /* the page went away; its disconnect follows */ } } else taker.close();
      } else if (over) {
        const taker = want;
        want = null;
        if (failure) taker.fail(failure); else taker.close();
      }
    }

    signal?.addEventListener('abort', onAbort, { once: true });
    port.onDisconnect.addListener(() => finish(inbox.some((item) => item.t === 'end') ? null : gone()));
    port.onMessage.addListener((message) => {
      if (over || !message) return;
      if (message.t === 'head' && head?.pending && Number.isInteger(message.status) && message.status >= 100 && message.status <= 599) {
        const headers = new Headers();
        for (const name of KEEP) { const value = message.headers?.[name]; if (typeof value === 'string' && value.length <= 1024) headers.set(name, value); }
        head.pending = false;
        head.resolve({ status: message.status, headers, limited: message.cross === true });
      } else if (message.t === 'data' && !head?.pending && typeof message.b64 === 'string' && message.b64.length <= MAX_PIECE_TEXT && inbox.length < WINDOW * 4) {
        let bytes;
        try { bytes = decode(message.b64); } catch { finish(new TypeError('The page relay sent unreadable data')); return; }
        inbox.push({ t: 'data', bytes });
        flush();
      } else if (message.t === 'end' && !head?.pending) {
        inbox.push({ t: 'end' });
        flush();
      } else if (message.t === 'error') {
        finish(message.kind === 'refused' || message.kind === 'busy' ? refused() : new TypeError('The request failed in the page'));
      } else {
        finish(new TypeError('The page relay broke the protocol'));
      }
    });

    const answered = new Promise((resolve, reject) => { head = { resolve, reject, pending: true }; });
    try {
      port.postMessage({ t: 'open', url: target.href, range, ifRange: init.headers?.['If-Range'] ?? null, credentials: init.credentials === 'include' ? 'include' : 'omit', credit: WINDOW });
    } catch {
      finish(gone());
    }
    const { status, headers, limited } = await answered;
    const body = new ReadableStream({
      pull: (controller) => new Promise((resolve) => {
        want = {
          give: (bytes) => { controller.enqueue(bytes); resolve(); },
          close: () => { controller.close(); finish(); resolve(); },
          fail: (error) => { controller.error(error); resolve(); },
        };
        flush();
      }),
      cancel: () => finish(aborted()),
    }, { highWaterMark: 0 });
    // limitedHeaders: the browser filtered what the page may see of this answer (another origin).
    return { ok: status >= 200 && status < 300, status, headers, body, limitedHeaders: limited };
  };
}
