// Reads an address for the extension's downloads page, the way this page itself
// would: with this page's origin, referrer and (when asked) its session. Put into a
// page only when a download needs it. A classic script in the extension's isolated
// world: the page's own scripts cannot reach it, and it answers nobody but the
// extension's own pages. It only ever performs a plain GET of a web address, never
// follows a redirect, and reads no faster than the extension takes the bytes.
(() => {
  const root = (globalThis.__gdl ??= {});
  if (root.relay) return;
  root.relay = true;

  const HOME = chrome.runtime.getURL('');
  const PIECE = 262144;
  const MAX_OPEN = 8;
  const MAX_CREDIT = 16;
  const KEEP = ['content-length', 'content-range', 'content-type', 'etag', 'last-modified', 'retry-after', 'accept-ranges'];
  let open = 0;

  function encode(bytes) {
    if (typeof bytes.toBase64 === 'function') return bytes.toBase64();
    let text = '';
    for (let at = 0; at < bytes.length; at += 32768) text += String.fromCharCode.apply(null, bytes.subarray(at, at + 32768));
    return btoa(text);
  }

  function acceptable(message) {
    if (!message || message.t !== 'open' || typeof message.url !== 'string' || message.url.length > 8192) return false;
    if ('method' in message || 'body' in message) return false;
    let url;
    try { url = new URL(message.url); } catch { return false; }
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
    if (message.credentials !== 'include' && message.credentials !== 'omit') return false;
    if (message.range != null && !/^bytes=\d{1,16}-\d{0,16}$/.test(message.range)) return false;
    if (message.ifRange != null && (typeof message.ifRange !== 'string' || message.ifRange.length > 512 || /[\r\n]/.test(message.ifRange))) return false;
    return Number.isInteger(message.credit) && message.credit >= 1 && message.credit <= MAX_CREDIT;
  }

  chrome.runtime.onConnect.addListener((port) => {
    if (port.name !== 'gdl-fetch') return;
    const sender = port.sender;
    if (sender?.id !== chrome.runtime.id || typeof sender.url !== 'string' || !sender.url.startsWith(HOME)) { port.disconnect(); return; }

    const control = new AbortController();
    let started = false;
    let closed = false;
    let credit = 0;
    let wake = null;
    const post = (message) => {
      if (closed) return;
      try { port.postMessage(message); } catch { closed = true; control.abort(); }
    };
    const hangUp = () => { if (!closed) { closed = true; try { port.disconnect(); } catch { /* already gone */ } } };
    port.onDisconnect.addListener(() => { closed = true; control.abort(); wake?.(); });

    async function run(request) {
      open += 1;
      try {
        const headers = {};
        if (request.range != null) headers.Range = request.range;
        // To another origin, If-Range would make the browser ask the server's leave first, and most servers do not give it.
        const cross = new URL(request.url).origin !== location.origin;
        if (request.ifRange != null && !cross) headers['If-Range'] = request.ifRange;
        const response = await fetch(request.url, { credentials: request.credentials, redirect: 'error', cache: 'no-store', headers, signal: control.signal });
        const kept = {};
        for (const name of KEEP) { const value = response.headers.get(name); if (value !== null) kept[name] = value.slice(0, 1024); }
        post({ t: 'head', status: response.status, headers: kept, cross });
        const reader = response.body?.getReader();
        while (reader) {
          const { done, value } = await reader.read();
          if (done) break;
          for (let at = 0; at < value.length; at += PIECE) {
            // Wait until the extension has taken what was already sent.
            while (credit === 0 && !closed) await new Promise((resolve) => { wake = resolve; });
            wake = null;
            if (closed) return;
            credit -= 1;
            post({ t: 'data', b64: encode(value.subarray(at, at + PIECE)) });
          }
        }
        post({ t: 'end' });
      } catch {
        post({ t: 'error', kind: 'network' });
      } finally {
        open -= 1;
        control.abort();
        hangUp();
      }
    }

    port.onMessage.addListener((message) => {
      if (!started) {
        started = true;
        if (!acceptable(message) || open >= MAX_OPEN) { post({ t: 'error', kind: acceptable(message) ? 'busy' : 'refused' }); hangUp(); return; }
        credit = message.credit;
        run(message);
      } else if (message?.t === 'more' && Number.isInteger(message.n) && message.n > 0) {
        credit = Math.min(MAX_CREDIT, credit + message.n);
        wake?.();
      }
    });
  });
})();
