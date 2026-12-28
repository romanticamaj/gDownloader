// A simulated network for engine tests: files by address, ranges and validators,
// one-shot faults, and gates that hold requests so concurrency can be observed.
// `tag(url)` groups requests (by job) for per-group counts.
export function fakeNet({ tag = (url) => /\/(j\d+)\//.exec(url)?.[1] ?? 'other', piece = 1000 } = {}) {
  const files = new Map();
  const faults = [];
  const gates = [];
  const log = [];
  const active = { total: 0, max: 0, by: {}, maxBy: {} };
  const etags = new Map();

  const waitFor = (gate, signal) => new Promise((resolve, reject) => {
    if (gate.open > 0) { gate.open -= 1; resolve(); return; }
    const entry = { resolve, reject };
    gate.queue.push(entry);
    signal?.addEventListener('abort', () => { const at = gate.queue.indexOf(entry); if (at >= 0) { gate.queue.splice(at, 1); reject(new DOMException('aborted', 'AbortError')); } });
  });

  async function fetch(url, init = {}) {
    const group = tag(url);
    const range = /^bytes=(\d+)-(\d*)$/.exec(init.headers?.Range ?? '');
    const entry = { url, range: init.headers?.Range ?? null, ifRange: init.headers?.['If-Range'] ?? null, credentials: init.credentials, group };
    log.push(entry);
    active.total += 1; active.by[group] = (active.by[group] ?? 0) + 1;
    active.max = Math.max(active.max, active.total); active.maxBy[group] = Math.max(active.maxBy[group] ?? 0, active.by[group]);
    let released = false;
    const release = () => { if (!released) { released = true; active.total -= 1; active.by[group] -= 1; } };
    init.signal?.addEventListener('abort', release);
    try {
      if (init.signal?.aborted) throw new DOMException('aborted', 'AbortError');
      for (const gate of gates) if (gate.match.test(url) && !gate.body) await waitFor(gate, init.signal);
      const fault = faults.find((item) => item.times > 0 && item.match.test(url) && (!item.when || item.when(entry)));
      if (fault) fault.times -= 1;
      if (fault?.network) throw new TypeError('Failed to fetch');
      const data = files.get(url);
      const headers = new Headers();
      if (fault?.status || data === undefined) {
        if (fault?.retryAfter) headers.set('Retry-After', String(fault.retryAfter));
        return { ok: false, status: fault?.status ?? 404, headers, body: new ReadableStream({ start(c) { c.close(); } }) };
      }
      const bytes = typeof data === 'string' ? new TextEncoder().encode(data) : data;
      const etag = etags.get(url) ?? '"v1"';
      headers.set('ETag', etag);
      let start = 0;
      let end = bytes.length - 1;
      let status = 200;
      const usable = range && !fault?.ignoreRange && !files.noRange?.test(url) && (!entry.ifRange || entry.ifRange === etag);
      if (usable) {
        start = Number(range[1]); end = range[2] === '' ? end : Math.min(end, Number(range[2])); status = 206;
        headers.set('Content-Range', `bytes ${start}-${end}/${bytes.length}`);
      }
      headers.set('Content-Length', String(end - start + 1));
      const slice = bytes.subarray(start, end + 1);
      const bodyGate = gates.find((gate) => gate.body && gate.match.test(url));
      let sent = 0;
      const body = new ReadableStream({
        async pull(controller) {
          try {
            if (bodyGate && sent >= bodyGate.after) await waitFor(bodyGate, init.signal);
            if (fault?.cutAfter !== undefined && sent >= fault.cutAfter) throw new TypeError('network error');
            if (sent >= slice.length) { release(); controller.close(); return; }
            const part = slice.subarray(sent, Math.min(slice.length, sent + piece));
            sent += part.length;
            controller.enqueue(part.slice());
          } catch (error) { release(); controller.error(error); }
        },
        cancel() { release(); },
      }, { highWaterMark: 0 });
      return { ok: true, status, headers, body };
    } catch (error) {
      release();
      throw error;
    }
  }

  return {
    fetch, files, log, active,
    put(url, data, { etag } = {}) { files.set(url, data); if (etag) etags.set(url, etag); },
    /** One-shot (or `times`) fault for matching requests: { status, retryAfter, network, cutAfter, ignoreRange, when }. */
    fail(match, fault) { faults.push({ match, times: 1, ...fault }); },
    /** Hold matching requests until released. `body: true, after: n` holds inside the body after n bytes. */
    gate(match, options = {}) {
      const gate = { match, queue: [], open: 0, body: Boolean(options.body), after: options.after ?? 0 };
      gates.push(gate);
      return {
        waiting: () => gate.queue.length,
        release(count = Infinity) { while (count > 0 && gate.queue.length) { gate.queue.shift().resolve(); count -= 1; } if (count === Infinity) gate.open = Infinity; },
        releaseOne() { if (gate.queue.length) gate.queue.shift().resolve(); else gate.open += 1; },
      };
    },
    requests: (match) => log.filter((entry) => match.test(url_(entry))),
    count: (match) => log.filter((entry) => match.test(entry.url)).length,
    clear() { log.length = 0; active.max = 0; active.maxBy = {}; },
  };
}
const url_ = (entry) => entry.url;
