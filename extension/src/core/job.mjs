// The life of one download as a state machine. Pure: time is passed in, and a
// transition returns a new record or throws, leaving the old one untouched.

export const ACTIVE_STATES = ['resolving', 'downloading', 'assembling', 'exporting'];
const WAIT_REASONS = ['source', 'permission', 'target', 'quota', 'network'];
const FINAL = ['completed', 'canceled'];

export function createJob({ id, title, pageUrl, key, destination, createdAt, candidate = null, details = null }) {
  return { id, key, title, pageUrl, destination, candidate, details, state: 'queued', phase: 'resolving', epoch: 0,
    order: createdAt, createdAt, updatedAt: createdAt, planKey: null, totals: null, reason: null, detail: null,
    resumeTo: null, receipt: null, finishedAt: null };
}

const refuse = (job, event) => new Error(`Cannot ${event.type} a job that is ${job.state}`);

export function transition(job, event, now) {
  const next = (changes) => ({ ...job, reason: null, detail: null, ...changes, updatedAt: now });
  const active = ACTIVE_STATES.includes(job.state);
  switch (event.type) {
    case 'start':
      if (job.state !== 'queued') throw refuse(job, event);
      // Each start is a new epoch; anything still writing for an older one is stale.
      return next({ state: job.phase, epoch: job.epoch + 1 });
    case 'resolved':
      if (job.state !== 'resolving') throw refuse(job, event);
      return next({ state: 'downloading', phase: 'downloading', planKey: event.planKey, totals: event.totals ?? null });
    case 'downloaded':
      if (job.state !== 'downloading') throw refuse(job, event);
      return next({ state: 'assembling', phase: 'assembling' });
    case 'assembled':
      if (job.state !== 'assembling') throw refuse(job, event);
      return next({ state: 'exporting', phase: 'exporting' });
    case 'exported':
      if (job.state !== 'exporting') throw refuse(job, event);
      if (!event.receipt) throw new Error('A job completes only with a receipt from its destination');
      return next({ state: 'completed', receipt: event.receipt, finishedAt: now });
    case 'pause':
      if (!active && job.state !== 'queued') throw refuse(job, event);
      return next({ state: 'paused', resumeTo: job.phase });
    case 'wait':
      if (!active && job.state !== 'queued') throw refuse(job, event);
      if (!WAIT_REASONS.includes(event.reason)) throw new Error(`Unknown waiting reason: ${event.reason}`);
      return next({ state: 'waiting', reason: event.reason, detail: event.detail ?? null, resumeTo: job.phase });
    case 'fail':
      if (FINAL.includes(job.state)) throw refuse(job, event);
      return next({ state: 'failed', reason: event.reason, detail: event.detail ?? null, resumeTo: job.phase });
    case 'resume':
    case 'retry':
      if (!['paused', 'waiting', 'failed'].includes(job.state)) throw refuse(job, event);
      return next({ state: 'queued', phase: event.restart ? 'resolving' : job.resumeTo ?? job.phase, resumeTo: null });
    case 'interrupted':
      // The page doing the work went away. Back to the queue at the same phase; the next
      // start raises the epoch, so whatever was still writing can no longer commit.
      if (!active) throw refuse(job, event);
      return next({ state: 'queued' });
    case 'cancel':
      if (FINAL.includes(job.state)) throw refuse(job, event);
      return next({ state: 'canceled', finishedAt: now });
    default:
      throw new Error(`Unknown job event: ${event.type}`);
  }
}

const STATES = ['queued', ...ACTIVE_STATES, 'paused', 'waiting', 'failed', ...FINAL];
const ID = /^[A-Za-z0-9_-]{1,64}$/;

/** Is this stored value a job record this version can work with? Stored data is checked, not assumed. */
export function isJobRecord(value) {
  return Boolean(value) && typeof value === 'object' && typeof value.id === 'string' && ID.test(value.id)
    && STATES.includes(value.state) && ACTIVE_STATES.includes(value.phase)
    && Number.isInteger(value.epoch) && value.epoch >= 0 && Number.isFinite(value.order)
    && typeof value.key === 'string' && typeof value.title === 'string'
    && Boolean(value.destination) && typeof value.destination === 'object' && typeof value.destination.backend === 'string';
}

export const acceptsWrite = (job, epoch) => ACTIVE_STATES.includes(job.state) && job.epoch === epoch;

// What makes two requests "the same download": the page without its fragment, the
// video within it, the chosen rendition and where it will be saved.
export function jobKey({ pageUrl, videoKey, planKey, destination }) {
  return JSON.stringify([String(pageUrl).split('#')[0], videoKey, planKey, destination.backend, destination.folder ?? destination.ref ?? '']);
}

export function findDuplicate(jobs, key) {
  return jobs.find((job) => job.key === key && !['canceled', 'failed', 'completed'].includes(job.state)) ?? null;
}

/** Would this job go on by itself if an engine were running? Queued, or cut off in the middle; not what waits for the user. */
export const needsEngine = (job) => job?.state === 'queued' || ACTIVE_STATES.includes(job?.state);
