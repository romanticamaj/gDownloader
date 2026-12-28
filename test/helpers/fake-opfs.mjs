// An in-memory stand-in for the parts of the browser's private file system the
// stage store uses. It proves logic only: real behaviour is measured in Chromium.
// A file appears under its name only when its writer is closed, as in the browser.

class FakeFile {
  constructor(bytes) { this.bytes = bytes; this.size = bytes.length; }
  async arrayBuffer() { return this.bytes.slice().buffer; }
  async text() { return new TextDecoder().decode(this.bytes); }
  slice(start, end) { return new FakeFile(this.bytes.subarray(start, end)); }
  stream() { const { bytes } = this; return new ReadableStream({ start(controller) { if (bytes.length) controller.enqueue(bytes.slice()); controller.close(); } }); }
}

export function fakeDirectory({ quota = Infinity } = {}) {
  const state = { used: 0, quota, openWriters: 0, writes: 0, failNextClose: false, onWrite: null };
  const make = (name) => {
    const entries = new Map();
    const dir = {
      kind: 'directory', name,
      async getDirectoryHandle(child, { create = false } = {}) {
        if (!entries.has(child)) { if (!create) throw new DOMException('not found', 'NotFoundError'); entries.set(child, make(child)); }
        const entry = entries.get(child);
        if (entry.kind !== 'directory') throw new DOMException('type', 'TypeMismatchError');
        return entry;
      },
      async getFileHandle(child, { create = false } = {}) {
        if (!entries.has(child)) { if (!create) throw new DOMException('not found', 'NotFoundError'); entries.set(child, file(child, entries)); }
        const entry = entries.get(child);
        if (entry.kind !== 'file') throw new DOMException('type', 'TypeMismatchError');
        return entry;
      },
      async removeEntry(child, { recursive = false } = {}) {
        const entry = entries.get(child);
        if (!entry) throw new DOMException('not found', 'NotFoundError');
        if (entry.kind === 'directory' && entry.count() && !recursive) throw new DOMException('not empty', 'InvalidModificationError');
        state.used -= entry.kind === 'file' ? entry.bytes.length : entry.total();
        entries.delete(child);
      },
      async *keys() { yield* [...entries.keys()]; },
      async *entries() { yield* [...entries.entries()]; },
      count: () => entries.size,
      total: () => [...entries.values()].reduce((sum, entry) => sum + (entry.kind === 'file' ? entry.bytes.length : entry.total()), 0),
      /** Test access: put bytes in place as if written earlier, or cut a file short. */
      plant(child, bytes) { const entry = file(child, entries); entry.bytes = Uint8Array.from(bytes); entries.set(child, entry); state.used += entry.bytes.length; },
      names: () => [...entries.keys()].sort(),
    };
    return dir;
  };
  const file = (name, siblings) => {
    const handle = {
      kind: 'file', name, bytes: new Uint8Array(0),
      async getFile() { if (!siblings.has(name)) throw new DOMException('gone', 'NotFoundError'); return new FakeFile(handle.bytes); },
      async createWritable({ keepExistingData = false } = {}) {
        let pending = keepExistingData ? [handle.bytes] : [];
        let size = keepExistingData ? handle.bytes.length : 0;
        let open = true;
        state.openWriters += 1;
        const done = () => { if (open) { open = false; state.openWriters -= 1; } };
        return {
          async write(chunk) {
            if (!open) throw new TypeError('closed');
            if (state.onWrite) await state.onWrite(chunk);
            const bytes = chunk instanceof Uint8Array ? chunk.slice() : new Uint8Array(chunk);
            if (state.used + size + bytes.length - handle.bytes.length > state.quota) { done(); throw new DOMException('quota', 'QuotaExceededError'); }
            pending.push(bytes); size += bytes.length; state.writes += 1;
          },
          async close() {
            if (!open) throw new TypeError('closed');
            done();
            if (state.failNextClose) { state.failNextClose = false; throw new DOMException('io', 'InvalidStateError'); }
            const merged = new Uint8Array(size);
            let at = 0;
            for (const part of pending) { merged.set(part, at); at += part.length; }
            state.used += merged.length - handle.bytes.length;
            handle.bytes = merged;
            siblings.set(name, handle);
          },
          async abort() { done(); pending = []; },
        };
      },
    };
    return handle;
  };
  const root = make('');
  root.state = state;
  return root;
}

/** chrome.storage.local, in memory, with change events. */
export function fakeStorageArea() {
  const data = new Map();
  const listeners = new Set();
  const emit = (changes) => { if (Object.keys(changes).length) for (const listener of listeners) listener(changes); };
  return {
    data,
    async get(keys) {
      if (keys === null || keys === undefined) return Object.fromEntries([...data].map(([key, value]) => [key, structuredClone(value)]));
      return Object.fromEntries([].concat(keys).filter((key) => data.has(key)).map((key) => [key, structuredClone(data.get(key))]));
    },
    async set(items) {
      const changes = {};
      for (const [key, value] of Object.entries(items)) { changes[key] = { oldValue: data.get(key), newValue: structuredClone(value) }; data.set(key, structuredClone(value)); }
      emit(changes);
    },
    async remove(keys) {
      const changes = {};
      for (const key of [].concat(keys)) if (data.has(key)) { changes[key] = { oldValue: data.get(key) }; data.delete(key); }
      emit(changes);
    },
    onChanged: { addListener: (fn) => listeners.add(fn), removeListener: (fn) => listeners.delete(fn) },
  };
}
