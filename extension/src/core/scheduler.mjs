// Who may run and how many requests each may have. Pure decisions over plain
// records; the engine applies them. The numbers are starting policy, not measured optima.
import { ACTIVE_STATES } from './job.mjs';

export const LIMITS = {
  maxActiveJobs: 2,
  maxRequests: 6,
  maxRequestsPerJob: 3,
  maxAssemblies: 1,
  maxBufferedBytesPerJob: 96 * 1024 * 1024,
  maxAttempts: 5,
  baseRetryDelayMs: 500,
  maxRetryDelayMs: 60000,
};

const byOrder = (a, b) => a.order - b.order;

// Queued jobs to start now, oldest first.
export function admit(jobs, limits = {}) {
  const { maxActiveJobs } = { ...LIMITS, ...limits };
  const running = jobs.filter((job) => ACTIVE_STATES.includes(job.state)).length;
  return jobs.filter((job) => job.state === 'queued').sort(byOrder).slice(0, Math.max(0, maxActiveJobs - running)).map((job) => job.id);
}

// New requests per job, handed out one at a time in turn so no job starves.
export function allot(jobs, limits = {}) {
  const { maxRequests, maxRequestsPerJob, maxBufferedBytesPerJob } = { ...LIMITS, ...limits };
  const grant = Object.fromEntries(jobs.map((job) => [job.id, 0]));
  let free = maxRequests - jobs.reduce((sum, job) => sum + job.inFlight, 0);
  for (let progressed = true; free > 0 && progressed; ) {
    progressed = false;
    for (const job of jobs) {
      if (free <= 0) break;
      if ((job.bufferedBytes ?? 0) >= maxBufferedBytesPerJob) continue;
      if (job.inFlight + grant[job.id] >= maxRequestsPerJob || grant[job.id] >= job.pending) continue;
      grant[job.id] += 1;
      free -= 1;
      progressed = true;
    }
  }
  return grant;
}

export function nextAssembly(jobs, limits = {}) {
  const { maxAssemblies } = { ...LIMITS, ...limits };
  const waiting = jobs.filter((job) => job.state === 'assembling');
  if (waiting.filter((job) => job.assembling).length >= maxAssemblies) return null;
  return waiting.filter((job) => !job.assembling).sort(byOrder)[0]?.id ?? null;
}

// A refusal by the server is not evidence that a signature expired; it only means
// retrying the same request is futile and a fresh source is needed.
export function classifyFailure({ status, network, quota, invalid, retryAfter } = {}) {
  if (invalid) return { retry: false, fail: 'invalid-response', reason: invalid };
  if (quota) return { retry: false, wait: 'quota', reason: 'quota' };
  if (network) return { retry: true, reason: 'network' };
  if (status === 429) return { retry: true, reason: 'rate-limit', retryAfter: retryAfter ?? null };
  if (status === 401 || status === 403) return { retry: false, wait: 'source', reason: 'access-denied' };
  if (status === 404 || status === 410) return { retry: false, wait: 'source', reason: 'not-found' };
  if (status >= 500 || status === 408) return { retry: true, reason: 'network' };
  // Sent elsewhere. The address it names was never checked, so it is not followed, and asking again would be answered the same.
  if ([301, 302, 303, 307, 308].includes(status)) return { retry: false, fail: 'not-allowed', reason: 'redirect' };
  return { retry: false, fail: 'invalid-response', reason: `status-${status}` };
}

// Milliseconds to wait before attempt number `attempt` + 1, or null to stop.
export function retryDelay(attempt, { retryAfter } = {}, limits = {}) {
  const { maxAttempts, baseRetryDelayMs, maxRetryDelayMs } = { ...LIMITS, ...limits };
  if (attempt >= maxAttempts) return null;
  const wanted = retryAfter ? retryAfter * 1000 : baseRetryDelayMs * 2 ** attempt;
  return Math.min(wanted, maxRetryDelayMs);
}
