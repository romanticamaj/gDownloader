// How long a source is good for, as far as anyone has said. A signed address stops working
// at a time its server chose; usually nobody tells us that time, and then it is not known —
// it is never worked out from numbers in an address or from cache headers. When an adapter
// or the manifest itself states a deadline, it is checked against the clock at the moment a
// download starts, so time spent waiting in line or asleep counts.

const AUTHORITIES = ['adapter', 'manifest'];
const PROVIDERS = ['page'];
const DEFAULT_MARGIN_MS = 60000;
// A clock this far behind the moment the source was seen has been changed; a deadline cannot then be judged.
const CLOCK_SET_BACK_MS = 5 * 60000;

/**
 * observedAt: when the source was seen. expiresAt + authority: a stated deadline and who stated it.
 * epoch: the start of the job it belongs to. provider: a way to get a fresh source ('page': the page it came from), or null.
 */
export function createLease({ observedAt, expiresAt = null, authority = null, epoch = 0, provider = null }) {
  const stated = AUTHORITIES.includes(authority) && typeof expiresAt === 'number' && Number.isFinite(expiresAt) && expiresAt > 0;
  return { observedAt, expiresAt: stated ? expiresAt : null, authority: stated ? authority : null, epoch, provider: PROVIDERS.includes(provider) ? provider : null };
}

/** 'unknown' (no stated deadline), 'fresh', 'due' (inside the margin before it, or the clock cannot be trusted), 'expired'. */
export function leaseState(lease, now, { marginMs = DEFAULT_MARGIN_MS } = {}) {
  if (!lease || lease.expiresAt === null || lease.expiresAt === undefined) return 'unknown';
  if (now < lease.observedAt - CLOCK_SET_BACK_MS) return 'due';
  if (now >= lease.expiresAt) return 'expired';
  return now >= lease.expiresAt - marginMs ? 'due' : 'fresh';
}

/**
 * What to do when a download is about to use its source:
 * 'go', 'refresh-first' (a fresh one can be asked for and this one is close to or past its end),
 * or 'wait-for-source' (known dead and nobody to ask: no request is sent).
 */
export function dispatchDecision(lease, now, options) {
  const state = leaseState(lease, now, options);
  if (state === 'unknown' || state === 'fresh') return { action: 'go', state };
  if (lease.provider) return { action: 'refresh-first', state };
  return { action: state === 'expired' ? 'wait-for-source' : 'go', state };
}
