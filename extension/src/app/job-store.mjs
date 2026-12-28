// The durable record of every download: one key per job in the extension's own
// storage, so two jobs changing at once never overwrite each other. The storage
// area is passed in. What is read back is checked before it is believed.
import { ACTIVE_STATES, isJobRecord, transition } from '../core/job.mjs';

const PREFIX = 'job:';
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

export async function openJobStore(area) {
  const jobs = new Map();
  const rejected = [];
  const listeners = new Set();

  for (const [key, value] of Object.entries(await area.get(null))) {
    if (!key.startsWith(PREFIX)) continue;
    if (isJobRecord(value) && PREFIX + value.id === key) jobs.set(value.id, value); else rejected.push(key);
  }

  const list = () => [...jobs.values()].sort((a, b) => a.order - b.order || (a.id < b.id ? -1 : 1)).map((job) => structuredClone(job));
  const tell = () => { const now = list(); for (const listener of listeners) listener(now); };

  // Our own writes and other pages' writes arrive here alike; whichever comes first updates the list once.
  const adopt = (id, value) => {
    const had = jobs.get(id) ?? null;
    const next = value !== undefined && isJobRecord(value) && value.id === id ? value : null;
    if (same(had, next)) return;
    if (next) jobs.set(id, structuredClone(next)); else jobs.delete(id);
    tell();
  };
  const onChanged = (changes) => {
    for (const [key, change] of Object.entries(changes)) if (key.startsWith(PREFIX)) adopt(key.slice(PREFIX.length), change.newValue);
  };
  area.onChanged.addListener(onChanged);

  async function put(job) {
    if (!isJobRecord(job)) throw new Error('Not a valid job record');
    await area.set({ [PREFIX + job.id]: job });
    adopt(job.id, job);
  }

  return {
    list,
    get: (id) => (jobs.has(id) ? structuredClone(jobs.get(id)) : null),
    put,
    async remove(id) {
      await area.remove(PREFIX + id);
      adopt(id, undefined);
    },
    /** Keys that looked like jobs but were not usable. Left in place for diagnosis, never loaded. */
    rejected: () => [...rejected],
    /**
     * Call once when the page that runs downloads opens: nothing can be running yet,
     * so any job stored as running was cut off. Returns the ids put back in the queue.
     */
    async recover(now) {
      const cut = [...jobs.values()].filter((job) => ACTIVE_STATES.includes(job.state));
      for (const job of cut) await put(transition(job, { type: 'interrupted' }, now));
      return cut.map((job) => job.id).sort();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    close: () => area.onChanged.removeListener(onChanged),
  };
}
