// Where a download's parts wait until the whole file can be put together: the
// extension's private file system. The directory handle is passed in.
//
// stage/<job>/index.json     the checkpoint: which units are complete, and how large
// stage/<job>/t<track>/<n>   one file per unit
//
// stage/<job>/note-<name>.json  small facts kept with the parts (e.g. the layout needed to assemble)
//
// A unit counts only when its file is closed AND the checkpoint names it with the
// same size. Anything else found on disk after a restart is removed, not trusted.
import { MAX_SEGMENTS } from '../core/constants.mjs';

const VERSION = 1;
const CHECKPOINT_EVERY = 16;
const MAX_TRACKS = 16;
const MAX_NOTE_BYTES = 1024 * 1024;
const NOTE = /^note-[a-z]{1,24}\.json$/;
const OUTPUT = /^out\.[a-z0-9]{2,4}$/;
const ROOT = 'stage';

export function stageError(kind, message) {
  const error = new Error(message);
  error.kind = kind;
  return error;
}

const validId = (id) => typeof id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(id);
const wholeNumber = (value, below) => Number.isInteger(value) && value >= 0 && value < below;
const missing = (error) => error?.name === 'NotFoundError';

async function readClaims(dir) {
  try {
    const data = JSON.parse(await (await (await dir.getFileHandle('index.json')).getFile()).text());
    if (data?.version !== VERSION || !wholeNumber(data.epoch, Number.MAX_SAFE_INTEGER) || !(data.planKey === null || typeof data.planKey === 'string')) return null;
    const units = new Map();
    for (const [track, list] of Object.entries(data.units ?? {})) {
      if (!wholeNumber(Number(track), MAX_TRACKS) || !list || typeof list !== 'object') return null;
      const sizes = new Map();
      for (const [unit, size] of Object.entries(list)) {
        if (!wholeNumber(Number(unit), MAX_SEGMENTS + 1) || !wholeNumber(size, Number.MAX_SAFE_INTEGER)) return null;
        sizes.set(Number(unit), size);
      }
      units.set(Number(track), sizes);
    }
    return { epoch: data.epoch, planKey: data.planKey, units };
  } catch {
    return null;
  }
}

// The browser's refusal for want of room, whichever write it came from, is one kind of failure: 'quota'.
const noRoom = (error) => (error?.name === 'QuotaExceededError' ? stageError('quota', 'The browser has no room left for this download') : error);

/** Replace a small file in one go. */
async function writeWhole(dir, name, body) {
  let writable = null;
  try {
    writable = await (await dir.getFileHandle(name, { create: true })).createWritable();
    await writable.write(body);
    await writable.close();
  } catch (error) {
    await writable?.abort().catch(() => {});
    throw noRoom(error);
  }
}

export async function openStage(root, jobId) {
  if (!validId(jobId)) throw new Error('Invalid job id');
  const dir = await (await root.getDirectoryHandle('stage', { create: true })).getDirectoryHandle(jobId, { create: true });
  const claims = await readClaims(dir);
  let meta = claims ? { epoch: claims.epoch, planKey: claims.planKey } : { epoch: 0, planKey: null };
  let units = claims?.units ?? new Map();
  let verified = false;
  let sinceCheckpoint = 0;
  let saving = Promise.resolve();

  const trackDir = (track, create = false) => dir.getDirectoryHandle(`t${track}`, { create });

  // One checkpoint at a time; each writes the whole (small) index.
  function checkpoint() {
    sinceCheckpoint = 0;
    const save = async () => {
      const body = JSON.stringify({ version: VERSION, epoch: meta.epoch, planKey: meta.planKey,
        units: Object.fromEntries([...units].map(([track, sizes]) => [track, Object.fromEntries(sizes)])) });
      await writeWhole(dir, 'index.json', new TextEncoder().encode(body));
    };
    saving = saving.then(save, save);
    return saving;
  }

  async function clearUnits() {
    const names = [];
    for await (const name of dir.keys()) names.push(name);
    for (const name of names) if (/^t\d+$/.test(name) || NOTE.test(name)) await dir.removeEntry(name, { recursive: true });
    units = new Map();
  }

  /** Compare the checkpoint with what is on disk. Keeps what matches, removes everything else. */
  async function reconcile() {
    const dropped = [];
    let kept = 0;
    let orphans = 0;
    const names = [];
    for await (const name of dir.keys()) names.push(name);
    for (const name of names) {
      const match = /^t(\d+)$/.exec(name);
      if (!match) { if (name !== 'index.json' && !NOTE.test(name)) { await dir.removeEntry(name, { recursive: true }); orphans += 1; } continue; }
      const track = Number(match[1]);
      const sizes = units.get(track) ?? new Map();
      const folder = await dir.getDirectoryHandle(name);
      const present = new Map();
      for await (const [child, handle] of folder.entries()) present.set(child, handle);
      for (const [unit, size] of [...sizes]) {
        const handle = present.get(String(unit));
        const actual = handle?.kind === 'file' ? (await handle.getFile()).size : null;
        if (actual === size) { kept += 1; present.delete(String(unit)); } else { sizes.delete(unit); dropped.push([track, unit]); }
      }
      for (const child of present.keys()) { await folder.removeEntry(child, { recursive: true }); orphans += 1; }
      if (sizes.size) units.set(track, sizes); else units.delete(track);
    }
    // A track the checkpoint names whose folder is gone altogether.
    for (const [track, sizes] of [...units]) {
      if (names.includes(`t${track}`)) continue;
      for (const unit of sizes.keys()) dropped.push([track, unit]);
      units.delete(track);
    }
    dropped.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    verified = true;
    await checkpoint();
    return { kept, dropped, orphans };
  }

  return {
    id: jobId,
    meta: () => ({ ...meta }),
    committed: () => Object.fromEntries([...units].sort((a, b) => a[0] - b[0]).map(([track, sizes]) => [track, [...sizes.keys()].sort((a, b) => a - b)])),
    bytes: () => [...units.values()].reduce((sum, sizes) => sum + [...sizes.values()].reduce((a, b) => a + b, 0), 0),
    reconcile,
    checkpoint,

    /** A new start of the job. Writers of earlier starts can no longer commit. A different plan, or `reset`, discards what was staged. */
    async begin({ epoch, planKey, reset = false }) {
      if (!wholeNumber(epoch, Number.MAX_SAFE_INTEGER) || epoch <= meta.epoch) throw new Error(`The stage epoch must increase (${meta.epoch} -> ${epoch})`);
      if (!verified) await reconcile();
      if (reset || (meta.planKey !== null && meta.planKey !== planKey)) await clearUnits();
      meta = { epoch, planKey };
      await checkpoint();
    },

    /**
     * Write one unit from an async iterable of byte chunks. Each chunk is handed on
     * before the next is taken, so nothing accumulates here.
     */
    async write({ track, unit, epoch }, source, { expectedBytes = null, checkpoint: save = true } = {}) {
      if (!wholeNumber(track, MAX_TRACKS) || !wholeNumber(unit, MAX_SEGMENTS + 1)) throw new Error('Invalid unit');
      if (epoch !== meta.epoch) throw stageError('stale', 'This writer belongs to an earlier start of the job');
      const folder = await trackDir(track, true);
      const name = String(unit);
      const had = units.get(track)?.has(unit) ?? false;
      let writable = null;
      let total = 0;
      try {
        // Opening a writer makes a working copy; the browser can refuse that for want of room as well.
        writable = await (await folder.getFileHandle(name, { create: true })).createWritable();
        for await (const chunk of source) {
          total += chunk.byteLength;
          await writable.write(chunk);
        }
        if (expectedBytes !== null && total !== expectedBytes) throw stageError('truncated', `Expected ${expectedBytes} bytes, received ${total}`);
        // The job may have been started again while this unit was arriving.
        if (epoch !== meta.epoch) throw stageError('stale', 'This writer belongs to an earlier start of the job');
        await writable.close();
      } catch (error) {
        await writable?.abort().catch(() => {});
        // Asking for the file created an empty one; do not leave it lying around.
        if (!had) await folder.removeEntry(name).catch(() => {});
        throw noRoom(error);
      }
      if (!units.has(track)) units.set(track, new Map());
      units.get(track).set(unit, total);
      sinceCheckpoint += 1;
      if (save && sinceCheckpoint >= CHECKPOINT_EVERY) await checkpoint();
      return { bytes: total };
    },

    async putNote(name, value) {
      const body = new TextEncoder().encode(JSON.stringify(value));
      if (!NOTE.test(`note-${name}.json`) || body.length > MAX_NOTE_BYTES) throw new Error('Invalid note');
      await writeWhole(dir, `note-${name}.json`, body);
    },
    async getNote(name) {
      if (!NOTE.test(`note-${name}.json`)) throw new Error('Invalid note');
      try { return JSON.parse(await (await (await dir.getFileHandle(`note-${name}.json`)).getFile()).text()); } catch { return null; }
    },

    /** Sizes of each track's parts in order, for reading them as one file. Throws when a part is missing. */
    sizes: () => Object.fromEntries([...units].sort((x, y) => x[0] - y[0]).map(([track, sizes]) => {
      const list = [];
      for (let unit = 0; unit < sizes.size; unit += 1) {
        if (!sizes.has(unit)) throw new Error(`Track ${track} is missing part ${unit}`);
        list.push(sizes.get(unit));
      }
      return [track, list];
    })),
    /** Where this job's parts live, from the root: each track in `t<track>`, each part named by its number. */
    path: () => [ROOT, jobId],
    /** A file the assembler wrote beside the parts (`out.<ext>`). It does not survive a reconcile. */
    async file(name) {
      if (!OUTPUT.test(name)) throw new Error('Not an output name');
      return (await dir.getFileHandle(name)).getFile();
    },
    /** The staged bytes of one unit, as a file that can be sliced or streamed. */
    async read(track, unit) {
      if (!units.get(track)?.has(unit)) throw new Error(`Unit ${track}/${unit} is not staged`);
      return (await (await trackDir(track)).getFileHandle(String(unit))).getFile();
    },
  };
}

export async function listStages(root) {
  const names = [];
  try {
    for await (const [name, handle] of (await root.getDirectoryHandle('stage')).entries()) if (handle.kind === 'directory') names.push(name);
  } catch (error) {
    if (!missing(error)) throw error;
  }
  return names.sort();
}

export async function removeStage(root, jobId) {
  if (!validId(jobId)) throw new Error('Invalid job id');
  try {
    await (await root.getDirectoryHandle('stage')).removeEntry(jobId, { recursive: true });
  } catch (error) {
    if (!missing(error)) throw error;
  }
}

/**
 * What a job has on disk, for showing a job that is not running: read from its last checkpoint, without opening
 * the stage for writing and without creating anything. Parts are numbered in one row across tracks, as the engine
 * reports them. null when nothing is staged or the note that says how many parts there are is missing.
 */
export async function stagedProgress(root, jobId) {
  if (!validId(jobId)) return null;
  try {
    const dir = await (await root.getDirectoryHandle(ROOT)).getDirectoryHandle(jobId);
    const claims = await readClaims(dir);
    const layout = JSON.parse(await (await (await dir.getFileHandle('note-layout.json')).getFile()).text());
    if (!claims || !Array.isArray(layout?.tracks) || layout.tracks.length > MAX_TRACKS) return null;
    const parts = [];
    let bytes = 0;
    let offset = 0;
    for (const [track, info] of layout.tracks.entries()) {
      if (!wholeNumber(info?.units, MAX_SEGMENTS + 1)) return null;
      for (const [unit, size] of claims.units.get(track) ?? []) if (unit < info.units) { parts.push(offset + unit); bytes += size; }
      offset += info.units;
    }
    return { units: { done: parts.length, total: offset }, parts: parts.sort((a, b) => a - b), bytes };
  } catch {
    return null;
  }
}
