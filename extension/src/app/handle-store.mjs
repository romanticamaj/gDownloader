// The folders the user chose, kept as the browser's own handles in IndexedDB — the one
// store that can hold them. A job names its folder by reference; no path is ever known
// or stored. Holding a handle is not access: after a restart the browser asks again.
const DB = 'gdl-folders';
const STORE = 'handles';
const REF = /^[A-Za-z0-9_-]{1,64}$/;

const done = (request) => new Promise((resolve, reject) => {
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error);
});

export function openHandleStore(indexedDB) {
  let opening = null;
  const database = () => {
    opening ??= new Promise((resolve, reject) => {
      const request = indexedDB.open(DB, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => { opening = null; reject(request.error); };
    });
    return opening;
  };
  const store = async (mode) => (await database()).transaction(STORE, mode).objectStore(STORE);
  const isFolder = (value) => Boolean(value) && value.kind === 'directory' && typeof value.queryPermission === 'function';
  return {
    async get(ref) {
      if (!REF.test(String(ref))) return null;
      const value = await done((await store('readonly')).get(ref));
      return isFolder(value) ? value : null;
    },
    async put(ref, handle) {
      if (!REF.test(String(ref)) || !isFolder(handle)) throw new Error('Invalid folder');
      await done((await store('readwrite')).put(handle, ref));
    },
    async remove(ref) { await done((await store('readwrite')).delete(ref)); },
    /** [{ ref, name }] — the name is the folder's own, for display. */
    async list() {
      const source = await store('readonly');
      const [refs, values] = await Promise.all([done(source.getAllKeys()), done(source.getAll())]);
      return refs.map((ref, index) => ({ ref, name: values[index]?.name ?? '' })).filter((entry, index) => isFolder(values[index]));
    },
  };
}
