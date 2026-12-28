// Reads the staged parts of one track as if they were a single file. A converter asks
// for byte ranges in any order; each lands in one or more parts. Only a few parts are
// open at once, however many there are (a four-hour stream has hundreds).
//
// open(index) resolves to { read(target, { at }), close() } — in the browser a
// synchronous access handle of the part's file.
export function createPartsReader({ sizes, open, maxOpen = 6 }) {
  const starts = new Array(sizes.length);
  let size = 0;
  for (let index = 0; index < sizes.length; index += 1) { starts[index] = size; size += sizes[index]; }
  // Kept in order of last use; an entry is the promise of a handle, so two reads share one opening.
  const handles = new Map();

  function partAt(offset) {
    let low = 0;
    let high = sizes.length - 1;
    while (low < high) {
      const middle = (low + high + 1) >> 1;
      if (starts[middle] <= offset) low = middle; else high = middle - 1;
    }
    return low;
  }

  // Called by one read at a time. The oldest part is closed before another is opened, so the count never passes the limit.
  async function handle(index) {
    const known = handles.get(index);
    if (known) { handles.delete(index); handles.set(index, known); return known; }
    while (handles.size >= maxOpen) {
      const [oldest, old] = handles.entries().next().value;
      handles.delete(oldest);
      try { (await old).close(); } catch { /* it never opened */ }
    }
    const pending = open(index);
    handles.set(index, pending);
    return pending;
  }

  // One read at a time: a part in use is then never the one being closed.
  let queue = Promise.resolve();
  async function readNow(start, end) {
    const out = new Uint8Array(end - start);
    let written = 0;
    for (let index = partAt(start); written < out.length; index += 1) {
      const from = Math.max(start, starts[index]) - starts[index];
      const to = Math.min(end, starts[index] + sizes[index]) - starts[index];
      if (to <= from) continue;
      const got = (await handle(index)).read(out.subarray(written, written + to - from), { at: from });
      if (got !== to - from) throw new Error(`Part ${index} is shorter than recorded`);
      written += to - from;
    }
    return out;
  }

  return {
    size,
    read(start, end) {
      if (!(start >= 0 && end >= start && end <= size)) return Promise.reject(new Error(`Read outside the range of the staged parts: ${start}-${end} of ${size}`));
      const result = queue.then(() => readNow(start, end));
      queue = result.catch(() => {});
      return result;
    },
    async close() {
      await queue;
      const all = [...handles.values()];
      handles.clear();
      for (const pending of all) { try { (await pending).close(); } catch { /* already closed */ } }
    },
  };
}
