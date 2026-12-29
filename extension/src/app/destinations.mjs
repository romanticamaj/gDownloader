// Saving the finished file (task 3.5, ADR 0002). Two backends, never mixed: Chrome's
// Downloads, and a folder the user chose. Each returns a receipt only when its own side
// confirms the file is there with the right size. A failure says what the job should
// wait for; the staged parts stay, so trying again downloads nothing.
//
// Both take { job, artifact: { blob, bytes }, signal, stage }. The stage carries a note
// of the attempt, so that a save cut off by the page closing is neither repeated when it
// had in fact finished, nor mistaken for finished when it had not.
import { downloadsPath, exportFailure, isReceipt } from '../core/destination.mjs';
import { reserveName } from '../core/naming.mjs';

export const destinationError = (kind, detail = null) => Object.assign(new Error(detail ? `${kind}: ${detail}` : kind), { destination: true, kind, detail });
const baseName = (path) => String(path).split(/[\\/]/).pop();
const NEUTRAL = 'application/octet-stream';

export function downloadsBackend({ chrome, createUrl = (blob) => URL.createObjectURL(blob), revokeUrl = (url) => URL.revokeObjectURL(url), now = () => Date.now() }) {
  const receiptOf = (id, item, job) => ({ backend: 'downloads', downloadId: id, name: baseName(item.filename), folder: job.destination.folder ?? '', bytes: item.fileSize, savedAt: now() });

  // Resolves with Chrome's record of the download once it is complete; rejects when Chrome stops it or the job is stopped.
  const ended = (id, signal) => new Promise((resolve, reject) => {
    let settled = false;
    const settle = (finish, value) => {
      if (settled) return;
      settled = true;
      chrome.downloads.onChanged.removeListener(changed);
      signal?.removeEventListener('abort', stop);
      finish(value);
    };
    const look = async () => {
      const [item] = await chrome.downloads.search({ id });
      if (!item) settle(reject, destinationError('target', 'failed'));
      else if (item.state === 'complete') settle(resolve, item);
      else if (item.state === 'interrupted') { const why = exportFailure(item.error); settle(reject, destinationError(why.kind, why.detail)); }
    };
    function changed(delta) { if (delta.id === id && delta.state) look().catch((error) => settle(reject, error)); }
    function stop() { settle(reject, destinationError('aborted')); chrome.downloads.cancel(id).catch(() => {}); }
    chrome.downloads.onChanged.addListener(changed);
    if (signal?.aborted) stop(); else signal?.addEventListener('abort', stop, { once: true });
    // It may have ended before the listener was in place.
    look().catch((error) => settle(reject, error));
  });

  return {
    async deliver({ job, artifact, signal, stage }) {
      if (!(await chrome.permissions.contains({ permissions: ['downloads'] }))) throw destinationError('permission', 'downloads');
      const earlier = await stage?.getNote('export');
      if (earlier?.backend === 'downloads' && Number.isInteger(earlier.downloadId)) {
        const [item] = await chrome.downloads.search({ id: earlier.downloadId });
        if (item?.state === 'complete' && item.exists && item.fileSize === artifact.bytes) return receiptOf(earlier.downloadId, item, job);
        if (item) {
          if (item.state === 'in_progress') await chrome.downloads.cancel(earlier.downloadId).catch(() => {});
          await chrome.downloads.erase({ id: earlier.downloadId }).catch(() => {});
        }
      }
      // Chrome settles the name by the blob's type: measured in Chromium 161, "audio/mp4" turned .m4a into .mp4 and an
      // untyped blob became .txt, while this type kept every name as given. The name is ours; the type says nothing here.
      const url = createUrl(artifact.blob.type === NEUTRAL ? artifact.blob : artifact.blob.slice(0, artifact.blob.size, NEUTRAL));
      try {
        // 'uniquify': a file already there is never overwritten; Chrome picks the next free name and reports it.
        const id = await chrome.downloads.download({ url, filename: downloadsPath(job.destination, job.fileName), conflictAction: 'uniquify', saveAs: false });
        await stage?.putNote('export', { backend: 'downloads', downloadId: id });
        const item = await ended(id, signal);
        if (item.fileSize !== artifact.bytes) {
          await chrome.downloads.removeFile(id).catch(() => {});
          throw destinationError('target', 'size-mismatch');
        }
        return receiptOf(id, item, job);
      } finally {
        revokeUrl(url);
      }
    },
  };
}

function classify(error, signal) {
  if (error?.destination) return error;
  if (signal?.aborted || error?.name === 'AbortError') return destinationError('aborted');
  switch (error?.name) {
    case 'QuotaExceededError': return destinationError('quota', 'disk');
    case 'NotAllowedError': case 'SecurityError': return destinationError('permission', 'folder');
    case 'NotFoundError': return destinationError('target', 'unavailable');
    case 'NoModificationAllowedError': return destinationError('target', 'locked');
    default: return destinationError('target', 'failed');
  }
}

/** handles: { get(ref) -> FileSystemDirectoryHandle | null } (handle-store.mjs). */
const PIECE_BYTES = 4 * 1024 * 1024;

const REMOVE_TRIES = 5;
const REMOVE_WAIT_MS = 120;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function directoryBackend({ handles, now = () => Date.now(), pieceBytes = PIECE_BYTES, sleep = pause }) {
  // Right after a write is abandoned the browser can still hold the file for a moment and refuse to remove it
  // (measured in Chromium). That is waited out a few times, so no empty file stays under the final name.
  const removeLeft = async (dir, name) => {
    for (let attempt = 1; ; attempt += 1) {
      try { await dir.removeEntry(name); return; } catch (error) {
        if (error?.name !== 'NoModificationAllowedError' || attempt >= REMOVE_TRIES) return;
        await sleep(REMOVE_WAIT_MS * attempt);
      }
    }
  };
  const sizeOf = async (dir, name) => {
    try { return (await (await dir.getFileHandle(name)).getFile()).size; } catch (error) { if (error?.name === 'NotFoundError') return null; throw error; }
  };
  return {
    async deliver({ job, artifact, signal, stage }) {
      const { ref } = job.destination;
      const dir = await handles.get(ref);
      if (!dir) throw destinationError('target', 'folder-forgotten');
      // Asking for permission needs the user's click; here it is only checked. Nothing is saved anywhere else instead.
      if ((await dir.queryPermission({ mode: 'readwrite' })) !== 'granted') throw destinationError('permission', 'folder');
      const receipt = (name) => ({ backend: 'directory', ref, folderName: dir.name, name, bytes: artifact.bytes, savedAt: now() });
      let created = null;
      try {
        let name = null;
        const earlier = await stage?.getNote('export');
        if (earlier?.backend === 'directory' && earlier.ref === ref && typeof earlier.name === 'string') {
          const left = await sizeOf(dir, earlier.name);
          if (left !== null && left === artifact.bytes && left > 0) return receipt(earlier.name);
          // An interrupted write leaves nothing, or the empty file made when the name was taken; that one is ours to replace.
          // Anything else under the name was put there by someone else: it is left alone and another name is used.
          if (left === 0) await dir.removeEntry(earlier.name);
          if (left === null || left === 0) name = earlier.name;
        }
        if (!name) {
          const taken = new Set();
          for await (const entry of dir.keys()) taken.add(entry);
          name = reserveName(job.fileName, taken);
        }
        await stage?.putNote('export', { backend: 'directory', ref, name });
        const file = await dir.getFileHandle(name, { create: true });
        created = name;
        const writable = await file.createWritable();
        try {
          // Piece by piece: at most one piece of the file is in memory, whatever its size.
          for (let offset = 0; offset < artifact.bytes; offset += pieceBytes) {
            if (signal?.aborted) throw destinationError('aborted');
            await writable.write(new Uint8Array(await artifact.blob.slice(offset, offset + pieceBytes).arrayBuffer()));
          }
          if (signal?.aborted) throw destinationError('aborted');
          await writable.close();
        } catch (error) {
          await writable.abort().catch(() => {});
          throw error;
        }
        if ((await file.getFile()).size !== artifact.bytes) throw destinationError('target', 'size-mismatch');
        return receipt(name);
      } catch (error) {
        if (created) await removeLeft(dir, created);
        throw classify(error, signal);
      }
    },
  };
}

/** The engine's `deliver`: the job's own destination, and only a receipt that proves the save. */
export function createDeliver({ downloads, directory }) {
  const backends = { downloads, directory };
  return async function deliver({ job, artifact, signal, stage }) {
    const backend = backends[job.destination?.backend];
    if (!backend) throw destinationError('target', 'unknown-destination');
    const receipt = await backend.deliver({ job, artifact, signal, stage });
    if (!isReceipt(receipt, job)) throw destinationError('target', 'no-receipt');
    return { ...receipt, container: artifact.container, assembly: artifact.report };
  };
}
