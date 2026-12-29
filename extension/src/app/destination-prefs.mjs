// Where downloads are saved by default. Kept beside the other preferences, but checked
// by core/destination.mjs both when stored and when read: it names a kind of place and
// a subfolder or a reference, never a path.
import { normalizeDestination } from '../core/destination.mjs';

const KEY = 'destination.default';
const DEFAULT = { backend: 'downloads', folder: '' };

export async function loadDestination(storage) {
  const stored = (await storage.get(KEY))[KEY];
  try { return normalizeDestination(stored); } catch { return { ...DEFAULT }; }
}

/** Throws, and stores nothing, when the value is not a usable destination. */
export async function saveDestination(storage, value) {
  const destination = normalizeDestination(value);
  await storage.set({ [KEY]: destination });
  return destination;
}
