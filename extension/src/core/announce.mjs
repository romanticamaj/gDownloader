// Which changes in the list of downloads are worth saying aloud to someone who cannot see it.
// The page redraws its rows, so a screen reader hears nothing unless it is told; but reading out
// every step of every download would bury what matters. Said: a download added, stopped (paused,
// waiting for something, failed), running again after a stop, finished, cancelled. Not said: what
// was already there when the page opened, and the steps between starting and finishing.

const ALWAYS = ['paused', 'waiting', 'failed', 'completed', 'canceled'];
const STOPPED = ['paused', 'waiting', 'failed'];

/** Returns next(jobs) -> the jobs to announce, in list order. The first call only takes note. */
export function createAnnouncer() {
  let seen = null; // id -> { key, stopped }
  return function next(jobs) {
    const first = seen === null;
    const before = seen ?? new Map();
    const now = new Map();
    const say = [];
    for (const job of jobs) {
      const key = `${job.state}|${job.reason ?? ''}|${job.detail ?? ''}`;
      const was = before.get(job.id);
      let stopped = was ? was.stopped : STOPPED.includes(job.state);
      let announce = false;
      if (!first && !was) announce = true;
      else if (was && was.key !== key) {
        if (ALWAYS.includes(job.state)) announce = true;
        else if (job.state === 'downloading' && stopped) announce = true;
      }
      if (announce || !was) stopped = STOPPED.includes(job.state);
      if (announce) say.push(job);
      now.set(job.id, { key, stopped });
    }
    seen = now;
    return say;
  };
}
