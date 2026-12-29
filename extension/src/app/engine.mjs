// Runs the downloads. One engine lives in the downloads page; it is the only writer of
// job records after they are created. Decisions (who runs, how many requests, what a
// failure means) come from core/; this file carries them out against injected parts:
//
//   jobs         the job store            root          directory for staged parts
//   contextsFor  (job) => [{ name, fetch }] request contexts, in order of preference
//   assemble     ({ job, layout, stage, signal }) => artifact      (task 3.4)
//   deliver      ({ job, artifact, signal }) => receipt            (task 3.5)
//   canReach     (url) => whether the extension has access to that address's origin
//   refresh      (job) => the job's source as its page shows it now: a candidate, several, or null. Optional.
//   space        () => bytes of room left for staged parts, or null when not known. Optional.
//
// A job that is started again always resolves its source afresh; finished parts are
// reused only when the layout is the same and a freshly fetched part equals the staged
// one. When that cannot be shown the job waits with the work kept, and says why.
import { cleanEstimate } from '../core/progress.mjs';
import { MAX_RANGE_BYTES } from '../core/constants.mjs';
import { hasMedia, planKey, probeUnits, resumeDecision } from '../core/identity.mjs';
import { normalizeDestination } from '../core/destination.mjs';
import { createLease, dispatchDecision } from '../core/lease.mjs';
import { ACTIVE_STATES, acceptsWrite, createJob, findDuplicate, jobKey, transition } from '../core/job.mjs';
import { fileName, reserveName, sanitizeTitle } from '../core/naming.mjs';
import { buildPlan } from '../core/plan.mjs';
import { requestPolicy } from '../core/request-policy.mjs';
import { LIMITS, admit, allot, classifyFailure, nextAssembly, retryDelay } from '../core/scheduler.mjs';
import { fileUnits } from '../core/transfer.mjs';
import { listStages, openStage, removeStage } from './stage-store.mjs';
import { createTransport } from './transport.mjs';

const MAX_WHOLE_FILE_BYTES = 2 ** 40;
const COMMANDS = ['pause', 'resume', 'retry', 'restart', 'cancel', 'remove', 'move-up', 'move-down'];
const CONTAINERS = ['mp4', 'webm', 'mkv', 'mov', 'm4a', 'mp3'];
const urlOf = (resource) => (typeof resource === 'string' ? resource : resource.url);
const MAX_OFFERS = 4;
const problem = (kind, extra = {}) => Object.assign(new Error(kind), { kind }, extra);
const deferred = () => { let resolve; let reject; const promise = new Promise((a, b) => { resolve = a; reject = b; }); promise.catch(() => {}); return { promise, resolve, reject }; };

const defaultSleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) { reject(problem('aborted')); return; }
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(problem('aborted')); }, { once: true });
});
const defaultId = () => crypto.randomUUID().replaceAll('-', '');

// Which container a plain file is saved as: what its address says, else MP4.
function containerOf(url) {
  const extension = /\.([a-z0-9]{2,4})$/i.exec(new URL(url).pathname)?.[1]?.toLowerCase();
  return CONTAINERS.includes(extension) ? extension : 'mp4';
}

export function createEngine({ jobs, root, contextsFor, assemble, deliver, canReach = async () => true, now = () => Date.now(), sleep = defaultSleep,
  newId = defaultId, limits: given = {}, onProgress = () => {}, backends = ['downloads', 'directory'], refresh = null, space = null }) {
  const limits = { ...LIMITS, rangeBytes: MAX_RANGE_BYTES, maxSourceAsks: 2, leaseMarginMs: 60000, ...given };
  const asks = new Map(); // how often a job's page was asked for a fresh source since someone last acted on it
  const runs = new Map();
  const starting = new Set();
  const chains = new Map();
  const idle = [];
  let stopped = false;
  let pumping = false;
  let again = false;
  let ops = 0;

  // One change to a job record at a time, read fresh from the store each time.
  function apply(id, event, guard = null) {
    const step = async () => {
      const job = jobs.get(id);
      if (!job) { if (guard) return null; throw new Error('No such job'); }
      if (guard && !guard(job)) return null;
      const next = transition(job, event, now());
      await jobs.put(next);
      return next;
    };
    const chained = (chains.get(id) ?? Promise.resolve()).then(step, step);
    chains.set(id, chained.catch(() => {}));
    return chained;
  }

  function checkIdle() {
    if (stopped || ops > 0 || runs.size > 0 || starting.size > 0) return;
    if (admit(jobs.list(), limits).length > 0) return;
    while (idle.length) idle.shift()();
  }

  function pump() {
    if (stopped) return;
    if (pumping) { again = true; return; }
    pumping = true;
    try {
      do {
        again = false;
        for (const id of admit(jobs.list(), limits)) if (!starting.has(id) && !runs.has(id)) startRun(id);
        const downloading = [...runs.values()].filter((run) => run.phase === 'downloading');
        const grants = allot(downloading.map((run) => ({ id: run.id, inFlight: run.inFlight, pending: run.pending.length, bufferedBytes: run.buffered })), limits);
        for (const run of downloading) for (let n = 0; n < grants[run.id]; n += 1) launchUnit(run);
        const queue = [...runs.values()].filter((run) => run.phase === 'assembly');
        const pick = nextAssembly(queue.map((run) => ({ id: run.id, state: 'assembling', assembling: run.assembling, order: run.order })), limits);
        if (pick) { const run = runs.get(pick); run.assembling = true; run.slot.resolve(); }
      } while (again);
    } finally {
      pumping = false;
    }
    checkIdle();
  }

  function startRun(id) {
    starting.add(id);
    (async () => {
      try {
        const job = await apply(id, { type: 'start' }, (found) => found.state === 'queued');
        if (!job || stopped) return;
        const run = { id, epoch: job.epoch, order: job.order, control: new AbortController(), stage: null, transport: null, phase: 'preparing',
          pending: [], tasks: new Set(), inFlight: 0, buffered: 0, bytes: 0, totalBytes: null, doneUnits: 0, totalUnits: 0, onDisk: [], offsets: [], kept: 0, convert: null,
          finish: deferred(), slot: deferred(), assembling: false, done: null };
        runs.set(id, run);
        run.done = drive(run, job);
      } catch { /* the record could not be written; it stays queued and is tried on the next pump */ } finally {
        starting.delete(id);
        pump();
      }
    })();
  }

  // How far a run is. Parts are numbered in one row across tracks (picture first), so a page can draw which are on disk;
  // `kept` is how many were already there when this run began; `convert` is the fraction rewrapped, once that has begun.
  const snapshot = (run) => {
    const parts = [];
    for (let index = 0; index < run.onDisk.length; index += 1) if (run.onDisk[index]) parts.push(index);
    return { phase: run.phase, units: { done: run.doneUnits, total: run.totalUnits }, parts, bytes: run.bytes, total: run.totalBytes, kept: run.kept, convert: run.convert };
  };
  const report = (run) => onProgress(run.id, snapshot(run));

  // What a failure means for the job. null: someone else already decided (paused, cancelled, page closing).
  function eventFor(error, run) {
    if (run.control.signal.aborted || error?.kind === 'aborted' || error?.kind === 'stale' || error?.name === 'AbortError') return null;
    if (error?.reason && !error.kind) return { type: 'fail', reason: 'unsupported', detail: error.reason };
    // The assembler's own failures (assemble.mjs). Running out of room and missing parts are handled like anywhere else.
    if (error?.assembly && error.kind !== 'quota' && error.kind !== 'stage-lost') return { type: 'fail', reason: 'assembly', detail: error.kind };
    // The browser's own refusal for want of room, from a write nobody named: the parts stay and the job waits for room.
    if (!error?.kind && error?.name === 'QuotaExceededError') return { type: 'wait', reason: 'quota', detail: null };
    switch (error?.kind) {
      case 'refused': return { type: 'fail', reason: 'not-allowed', detail: error.reason ?? null };
      // Out of room: while converting it is said as such; elsewhere the detail is the backend's ('disk') or the room check's ('space').
      case 'quota': return { type: 'wait', reason: 'quota', detail: error.assembly ? 'convert' : error.detail ?? null };
      case 'permission': return { type: 'wait', reason: 'permission', detail: error.origin ?? error.detail ?? null };
      // The destination could not take the file (destinations.mjs). The parts stay; nothing is saved elsewhere instead.
      case 'target': return { type: 'wait', reason: 'target', detail: error.detail ?? null };
      case 'changed': return { type: 'wait', reason: 'source', detail: 'content-changed' };
      case 'identity': return { type: 'wait', reason: 'source', detail: error.detail };
      case 'source-gone': return { type: 'wait', reason: 'source', detail: 'source-gone' };
      case 'source-expired': return { type: 'wait', reason: 'source', detail: 'expired' };
      case 'network': case 'stalled': case 'truncated': return { type: 'wait', reason: 'network' };
      case 'http': {
        const verdict = classifyFailure({ status: error.status });
        if (verdict.wait) return { type: 'wait', reason: verdict.wait, detail: verdict.reason };
        return verdict.retry ? { type: 'wait', reason: 'network', detail: verdict.reason } : { type: 'fail', reason: verdict.fail, detail: verdict.reason };
      }
      case 'range-ignored': case 'range-mismatch': case 'range-unsatisfiable': case 'too-large': case 'invalid':
        return { type: 'fail', reason: 'invalid-response', detail: error.kind };
      case 'stage-lost': return { type: 'fail', reason: 'stage-lost' };
      default: return { type: 'fail', reason: 'internal', detail: String(error?.message ?? error).slice(0, 200) };
    }
  }

  // Try a request again while trying again can help, with growing waits.
  async function persist(run, url, action) {
    for (let attempt = 0; ; attempt += 1) {
      try {
        return await action();
      } catch (error) {
        if (run.control.signal.aborted) throw error;
        const transient = ['network', 'stalled', 'truncated'].includes(error?.kind);
        const verdict = error?.kind === 'http' ? classifyFailure({ status: error.status, retryAfter: error.retryAfter }) : transient ? classifyFailure({ network: true }) : null;
        if (!verdict?.retry || error.blocked) throw error;
        // A request the browser will not let the extension read never gets better by repeating it.
        if (error.kind === 'network' && !(await canReach(url))) throw problem('permission', { origin: new URL(url).origin });
        const delay = retryDelay(attempt, { retryAfter: verdict.retryAfter }, limits);
        if (delay === null) throw error;
        await sleep(delay, run.control.signal);
      }
    }
  }

  // Read a source and lay out what there is to fetch from it. Nothing is written.
  async function resolveSource(run, job, source) {
    const { signal } = run.control;
    const top = requestPolicy(source.url, { namedBy: source.frameUrl, observed: source.evidence === 'observed', witness: source.witness ?? 'browser', intent: 'download' });
    if (!top.allowed) throw problem('refused', { reason: top.reason });
    const transport = createTransport(contextsFor(source === job.candidate ? job : { ...job, candidate: source }));

    let plan;
    const namers = [];
    if (source.kind === 'file') {
      plan = { type: 'file', duration: null, tracks: [{ kind: 'muxed', container: containerOf(source.url), file: source.url, info: {} }] };
    } else {
      const { text } = await persist(run, source.url, () => transport.readText({ url: source.url, policy: top, signal }));
      plan = await buildPlan({ url: source.url, text, maxHeight: source.maxHeight, loadText: async (child) => {
        const policy = requestPolicy(child, { namedBy: source.url, parent: top, intent: 'download' });
        if (!policy.allowed) throw problem('refused', { reason: policy.reason });
        namers.push({ url: child, policy });
        return (await persist(run, child, () => transport.readText({ url: child, policy, signal }))).text;
      } });
      if (plan.type === 'file') throw Object.assign(new Error('not a playlist'), { reason: 'not-a-playlist' });
    }

    // Every address is checked before the first part is fetched.
    const tracks = [];
    for (const [index, track] of plan.tracks.entries()) {
      const namer = plan.type === 'file' ? null : namers[index] ?? { url: source.url, policy: top };
      const policyOf = (url) => (namer ? requestPolicy(url, { namedBy: namer.url, parent: namer.policy, intent: 'download' }) : top);
      const resources = track.file ? [track.file] : [track.init, ...(track.segments ?? [])].filter(Boolean);
      const policies = resources.map((resource) => policyOf(urlOf(resource)));
      const refused = policies.find((policy) => !policy.allowed);
      if (refused) throw problem('refused', { reason: refused.reason });
      tracks.push({ track, resources, policies });
    }
    const metas = [];
    for (const entry of tracks) {
      const meta = { total: null, validator: null, units: [] };
      if (entry.track.file) {
        const [url] = entry.resources;
        const [policy] = entry.policies;
        const probe = await persist(run, url, () => transport.probeFile({ url, policy, signal }));
        meta.total = probe.total;
        meta.validator = probe.validator;
        meta.units = probe.ranged && probe.total
          ? fileUnits(probe.total, limits.rangeBytes).map((range) => ({ resource: { url, ...range }, policy, ifRange: probe.validator, total: probe.total }))
          : [{ resource: url, policy, maxBytes: probe.total ?? MAX_WHOLE_FILE_BYTES, whole: true }];
      } else {
        meta.units = entry.resources.map((resource, at) => ({ resource, policy: entry.policies[at] }));
      }
      metas.push(meta);
    }
    const key = JSON.stringify([planKey(plan), metas.map((meta) => [meta.total, meta.validator])]);
    const layout = { type: plan.type, duration: plan.duration ?? null,
      tracks: plan.tracks.map((track, index) => ({ kind: track.kind, container: track.container, units: metas[index].units.length, init: Boolean(track.init), whole: Boolean(track.file), info: track.info ?? {}, duration: track.duration ?? null })) };

    return { plan, metas, key, layout, transport };
  }

  // The work on disk belongs to this source only if the layout is the same and a part fetched again is the same bytes.
  async function proveSame(run, job, found, committed) {
    if (found.key !== job.planKey) throw problem('identity', { detail: 'layout-changed' });
    run.transport = found.transport;
    const probes = [];
    for (const { track, unit } of probeUnits(found.plan, committed)) probes.push(await sameAsStaged(run, found.metas[track].units[unit], track, unit));
    const decision = resumeDecision({ storedKey: job.planKey, freshKey: found.key, committed: Object.keys(committed).length > 0, probes });
    if (decision.action !== 'resume') throw problem('identity', { detail: decision.reason });
  }

  // Is any media of this job on disk, going by the layout noted when its parts were laid out?
  async function savedMedia(run) {
    const layout = await run.stage.getNote('layout');
    return hasMedia(layout?.tracks?.map((track) => Boolean(track.init)) ?? null, run.stage.committed());
  }

  const leaseFor = (candidate, at, epoch) => createLease({ observedAt: at, expiresAt: candidate.expiresAt, authority: candidate.expiryAuthority, epoch,
    provider: refresh && Number.isInteger(candidate.tabId) && typeof candidate.documentId === 'string' ? 'page' : null });

  // What may stand in for a job's source: a web address of the same kind, seen in a known page. Everything else about the job stays.
  function cleanOffer(job, offer) {
    if (!offer || typeof offer.url !== 'string' || !/^https?:\/\//i.test(offer.url) || offer.kind !== job.candidate?.kind) return null;
    if (!Number.isInteger(offer.tabId) || typeof offer.documentId !== 'string') return null;
    const out = { url: offer.url, kind: offer.kind, tabId: offer.tabId, documentId: offer.documentId };
    for (const key of ['frameUrl', 'evidence', 'witness', 'expiryAuthority']) if (typeof offer[key] === 'string') out[key] = offer[key];
    if (typeof offer.expiresAt === 'number') out.expiresAt = offer.expiresAt;
    return out;
  }

  // Ask the page the job came from for the source as it is now. Bounded per job, so a page that keeps handing out dead addresses is not asked for ever.
  async function ask(job) {
    if (!refresh || job.candidate?.lease?.provider !== 'page' || (asks.get(job.id) ?? 0) >= limits.maxSourceAsks) return [];
    asks.set(job.id, (asks.get(job.id) ?? 0) + 1);
    try { return [].concat((await refresh(job)) ?? []).map((offer) => cleanOffer(job, offer)).filter(Boolean).slice(0, MAX_OFFERS); } catch { return []; }
  }

  function amend(id, change) {
    const step = async () => {
      const job = jobs.get(id);
      const next = job ? change(job) : null;
      if (next) await jobs.put({ ...next, updatedAt: now() });
      return next;
    };
    const chained = (chains.get(id) ?? Promise.resolve()).then(step, step);
    chains.set(id, chained.catch(() => {}));
    return chained;
  }

  // Resolve the source into units to fetch, prove identity when work exists, and open the stage for this run.
  async function prepare(run, job) {
    const { signal } = run.control;
    const fresh = job.state === 'resolving';
    await run.stage.reconcile();
    const committed = run.stage.committed();

    // Offers are taken by this run and tried once; a run that ends leaves none behind.
    let offers = (Array.isArray(job.offers) ? job.offers : []).map((offer) => cleanOffer(job, offer)).filter(Boolean);
    if (job.offers) await amend(run.id, (found) => (found.offers ? { ...found, offers: null } : null));
    // A source can stand in for the job's own only if saved bytes can prove it is the same video. A layout alone
    // proves nothing (another video cut the same way has it too), and neither does where it sits on the page.
    // An init segment is not media: videos encoded alike share it byte for byte.
    const provable = !fresh && (await savedMedia(run));
    if (offers.length && !provable) throw problem('identity', { detail: 'nothing-saved' });
    if (!offers.length) {
      // A stated deadline is judged now, not when the download was added.
      const decision = dispatchDecision(job.candidate?.lease ?? null, now(), { marginMs: limits.leaseMarginMs });
      if (decision.action === 'refresh-first' && provable) offers = await ask(job);
      if (!offers.length && decision.state === 'expired') throw problem('source-expired');
    }

    let found = null;
    if (offers.length) {
      let refusal = null;
      for (const offer of offers) {
        const source = { ...job.candidate, ...offer };
        delete source.lease;
        try {
          const candidate = await resolveSource(run, job, source);
          await proveSame(run, job, candidate, committed);
          found = candidate;
          const { expiresAt, expiryAuthority, ...kept } = source;
          const attached = { ...kept, lease: leaseFor(source, now(), run.epoch) };
          if (!(await amend(run.id, (record) => (acceptsWrite(record, run.epoch) ? { ...record, candidate: attached } : null)))) throw problem('aborted');
          break;
        } catch (error) {
          if (signal.aborted || error?.kind === 'aborted') throw error;
          refusal = refusal?.kind === 'identity' ? refusal : error;
        }
      }
      if (!found) throw refusal?.kind === 'identity' ? problem('identity', { detail: 'not-same-video' }) : refusal;
    } else {
      found = await resolveSource(run, job, job.candidate ?? {});
      if (!fresh) await proveSame(run, job, found, committed);
    }
    const { plan, metas, key, layout } = found;
    run.transport = found.transport;
    await run.stage.begin({ epoch: run.epoch, planKey: key, reset: fresh });
    await run.stage.putNote('layout', layout);

    const have = run.stage.committed();
    run.totalUnits = metas.reduce((sum, meta) => sum + meta.units.length, 0);
    run.totalBytes = metas.every((meta) => meta.total !== null) ? metas.reduce((sum, meta) => sum + meta.total, 0) : null;
    run.bytes = run.stage.bytes();
    // A size the server stated is compared with the room there is before the first part is asked for; what is saved already counts.
    if (space && run.totalBytes !== null) {
      const free = await Promise.resolve().then(space).catch(() => null);
      if (typeof free === 'number' && run.totalBytes - run.bytes > free) throw problem('quota', { detail: 'space' });
    }
    let offset = 0;
    run.offsets = metas.map((meta) => { const at = offset; offset += meta.units.length; return at; });
    run.onDisk = new Array(run.totalUnits).fill(false);
    metas.forEach((meta, track) => {
      const there = new Set(have[track] ?? []);
      meta.units.forEach((unit, index) => {
        if (there.has(index)) { run.doneUnits += 1; run.onDisk[run.offsets[track] + index] = true; } else run.pending.push({ ...unit, track, unit: index });
      });
    });
    run.kept = run.doneUnits;
    if (fresh) await apply(run.id, { type: 'resolved', planKey: key, totals: { units: run.totalUnits, bytes: run.totalBytes } }, (found) => acceptsWrite(found, run.epoch));
  }

  // Fetch one finished part again and compare it with what is staged. A whole file is not fetched twice for this.
  async function sameAsStaged(run, unit, track, index) {
    if (unit.whole) return true;
    const staged = new Uint8Array(await (await run.stage.read(track, index)).arrayBuffer());
    let at = 0;
    let same = true;
    await persist(run, urlOf(unit.resource), async () => {
      at = 0;
      same = true;
      const opened = await run.transport.openUnit({ unit: unit.resource, policy: unit.policy, signal: run.control.signal, ifRange: unit.ifRange ?? null, total: unit.total ?? null });
      for await (const chunk of opened.chunks) {
        if (same) for (let i = 0; i < chunk.length; i += 1) if (staged[at + i] !== chunk[i]) { same = false; break; }
        at += chunk.length;
      }
    });
    return same && at === staged.length;
  }

  // Bytes handed to the writer but not yet written: at most one piece per request.
  async function* counted(run, chunks) {
    let last = 0;
    try {
      for await (const chunk of chunks) {
        run.buffered += chunk.byteLength - last;
        last = chunk.byteLength;
        run.bytes += last;
        yield chunk;
      }
    } finally {
      run.buffered -= last;
    }
  }

  function launchUnit(run) {
    const item = run.pending.shift();
    run.inFlight += 1;
    const task = (async () => {
      try {
        await persist(run, urlOf(item.resource), async () => {
          const before = run.bytes;
          try {
            const opened = await run.transport.openUnit({ unit: item.resource, policy: item.policy, signal: run.control.signal, ifRange: item.ifRange ?? null, total: item.total ?? null, ...(item.maxBytes ? { maxBytes: item.maxBytes } : {}) });
            await run.stage.write({ track: item.track, unit: item.unit, epoch: run.epoch }, counted(run, opened.chunks), { expectedBytes: opened.expectedBytes });
          } catch (error) {
            run.bytes = before;
            throw error;
          }
        });
        run.doneUnits += 1;
        run.onDisk[run.offsets[item.track] + item.unit] = true;
        report(run);
        if (run.doneUnits === run.totalUnits) run.finish.resolve();
      } catch (error) {
        run.finish.reject(error);
      } finally {
        run.inFlight -= 1;
        run.tasks.delete(task);
        pump();
      }
    })();
    run.tasks.add(task);
  }

  async function finishFile(run, job) {
    run.phase = 'assembly';
    pump();
    await Promise.race([run.slot.promise, new Promise((_, reject) => { run.control.signal.addEventListener('abort', () => reject(problem('aborted')), { once: true }); })]);
    const layout = await run.stage.getNote('layout');
    const have = run.stage.committed();
    if (!layout || !layout.tracks.every((track, index) => (have[index] ?? []).length === track.units)) throw problem('stage-lost');
    const mine = (found) => acceptsWrite(found, run.epoch);
    report(run);
    const artifact = await assemble({ job, layout, stage: run.stage, signal: run.control.signal, onProgress: (fraction) => { run.convert = fraction; report(run); } });
    run.assembling = false;
    run.phase = 'delivery';
    report(run);
    pump();
    if (job.state !== 'exporting' && !(await apply(run.id, { type: 'assembled' }, mine))) throw problem('aborted');
    const receipt = await deliver({ job, artifact, signal: run.control.signal, stage: run.stage });
    if (!(await apply(run.id, { type: 'exported', receipt }, mine))) throw problem('aborted');
    run.delivered = true;
  }

  async function drive(run, job) {
    const mine = (found) => acceptsWrite(found, run.epoch);
    let current = job;
    try {
      run.stage = await openStage(root, run.id);
      if (job.state === 'resolving' || job.state === 'downloading') {
        await prepare(run, job);
        if (run.control.signal.aborted) throw problem('aborted');
        run.phase = 'downloading';
        report(run);
        if (run.pending.length === 0) run.finish.resolve();
        pump();
        await run.finish.promise;
        await run.stage.checkpoint();
        current = await apply(run.id, { type: 'downloaded' }, mine);
        if (!current) throw problem('aborted');
      } else {
        await run.stage.reconcile();
        await run.stage.begin({ epoch: run.epoch, planKey: run.stage.meta().planKey });
      }
      await finishFile(run, current);
    } catch (error) {
      const event = eventFor(error, run);
      run.control.abort();
      await Promise.allSettled([...run.tasks]);
      if (!stopped) {
        await run.stage?.checkpoint().catch(() => {});
        const waiting = event ? await apply(run.id, event, mine).catch(() => null) : null;
        // Stopped because the source refused: where a page can be asked for the source as it is now, ask, and go on if it has one.
        const saved = run.stage ? await savedMedia(run).catch(() => false) : false;
        if (saved && waiting?.state === 'waiting' && waiting.reason === 'source' && ['http', 'source-expired', 'source-gone'].includes(error?.kind)) {
          const offers = await ask(waiting);
          if (offers.length) await takeOffers(run.id, offers).catch(() => {});
        }
      }
    } finally {
      run.phase = 'ended';
      run.assembling = false;
      if (run.delivered && !stopped) await removeStage(root, run.id).catch(() => {});
      if (runs.get(run.id) === run) runs.delete(run.id);
      pump();
    }
  }

  async function endRun(id) {
    const run = runs.get(id);
    if (!run) return;
    run.control.abort();
    await run.done;
  }

  // Hand a waiting job the sources to try and put it back in line.
  function takeOffers(id, offers) {
    return amend(id, (job) => {
      if (job.state !== 'waiting' || job.reason !== 'source') throw new Error(`Cannot offer a source to a job that is not waiting for one (${job.state})`);
      return { ...transition(job, { type: 'resume' }, now()), offers };
    });
  }

  const during = async (work) => { ops += 1; try { return await work(); } finally { ops -= 1; pump(); checkIdle(); } };

  const engine = {
    /** How many downloads run together, from the settings. Fewer does not stop what runs; more starts the next ones now. */
    configure({ maxActiveJobs }) {
      if (![1, 2, 3].includes(maxActiveJobs)) throw new Error(`Invalid maxActiveJobs: ${maxActiveJobs}`);
      limits.maxActiveJobs = maxActiveJobs;
      pump();
    },
    /** Call once when the page opens: jobs stored as running were cut off, and stages without a live job are leftovers. */
    start: () => during(async () => {
      await jobs.recover(now());
      for (const name of await listStages(root)) {
        const job = jobs.get(name);
        if (!job || job.state === 'completed' || job.state === 'canceled') await removeStage(root, name).catch(() => {});
      }
    }),

    /** request: { title, pageUrl, videoKey, destination, candidate: { url, kind, frameUrl, evidence, witness, maxHeight, variant, tabId, documentId }, details } */
    enqueue: (request) => during(async () => {
      const candidate = request?.candidate;
      if (!candidate || typeof candidate.url !== 'string' || !['file', 'hls', 'dash'].includes(candidate.kind) || !backends.includes(request.destination?.backend)) throw new Error('Invalid download request');
      // Where to save is reduced to what is meant: one of the known kinds, a cleaned subfolder or a reference, never a path.
      const destination = ['downloads', 'directory'].includes(request.destination.backend) ? normalizeDestination(request.destination) : { ...request.destination };
      const key = jobKey({ pageUrl: request.pageUrl, videoKey: request.videoKey, planKey: `${candidate.variant ?? ''}${candidate.audioOnly === true ? ':audio' : ''}`, destination });
      const existing = findDuplicate(jobs.list(), key);
      if (existing) return { job: existing, existing: true };
      const id = newId();
      const at = now();
      // The title is fixed now; the page may rename itself later.
      const title = sanitizeTitle(request.title);
      const sameFolder = (job) => job.destination.backend === destination.backend && (job.destination.folder ?? '') === (destination.folder ?? '') && (job.destination.ref ?? '') === (destination.ref ?? '');
      const taken = new Set(jobs.list().filter((job) => !['completed', 'canceled'].includes(job.state) && sameFolder(job) && job.fileName).map((job) => job.fileName));
      const container = candidate.audioOnly === true ? 'm4a' : candidate.kind === 'file' ? containerOf(candidate.url) : 'mp4';
      const name = reserveName(fileName(title, container, { date: new Date(at).toISOString().slice(0, 10), id: id.slice(0, 8) }), taken);
      const { expiresAt, expiryAuthority, ...source } = candidate;
      const job = { ...createJob({ id, title, pageUrl: request.pageUrl, key, destination, createdAt: at, candidate: { ...source, lease: leaseFor(candidate, at, 0) }, details: request.details ?? null }), videoKey: request.videoKey ?? null, fileName: name, estimate: cleanEstimate(request.estimate) };
      await jobs.put(job);
      return { job, existing: false };
    }),

    command: (id, type) => during(async () => {
      if (!COMMANDS.includes(type)) throw new Error(`Unknown command: ${type}`);
      if (type === 'pause') { await apply(id, { type: 'pause' }); await endRun(id); }
      if (type === 'resume' || type === 'retry' || type === 'restart') asks.delete(id);
      if (type === 'resume' || type === 'retry') await apply(id, { type: 'resume' });
      if (type === 'restart') await apply(id, { type: 'retry', restart: true });
      if (type === 'cancel') { await apply(id, { type: 'cancel' }); await endRun(id); await removeStage(root, id); }
      if (type === 'move-up' || type === 'move-down') {
        // Only a place in the queue can change: two queued neighbours trade their order.
        const job = jobs.get(id);
        if (!job) throw new Error('No such job');
        if (job.state !== 'queued') throw new Error(`Cannot move a job that is ${job.state}`);
        const queued = jobs.list().filter((item) => item.state === 'queued');
        const other = queued[queued.findIndex((item) => item.id === id) + (type === 'move-up' ? -1 : 1)];
        if (other) {
          const at = now();
          await jobs.put({ ...job, order: other.order, updatedAt: at });
          await jobs.put({ ...other, order: job.order, updatedAt: at });
        }
      }
      if (type === 'remove') {
        const job = jobs.get(id);
        if (!job) throw new Error('No such job');
        if (ACTIVE_STATES.includes(job.state) || job.state === 'queued') throw new Error(`Cannot remove a job that is ${job.state}`);
        await jobs.remove(id);
        await removeStage(root, id);
      }
    }),

    /**
     * The source page was opened again: point a stopped job at its new document. Only the tab and
     * document change; what is downloaded, and on whose word, stays as it was when the job was made.
     */
    offer: (id, given) => during(async () => {
      const job = jobs.get(id);
      const list = [].concat(given ?? []);
      if (!list.length || list.length > MAX_OFFERS || list.some((offer) => !offer || typeof offer.url !== 'string' || !/^https?:\/\//i.test(offer.url) || !Number.isInteger(offer.tabId) || typeof offer.documentId !== 'string')) throw new Error('Invalid source');
      if (!job) throw new Error('No such job');
      if (job.state !== 'waiting' || job.reason !== 'source') throw new Error(`Cannot offer a source to a job that is not waiting for one (${job.state})`);
      const offers = list.map((offer) => cleanOffer(job, offer));
      if (offers.some((offer) => !offer)) throw new Error('Invalid source');
      asks.delete(id);
      await takeOffers(id, offers);
    }),
    resupply: (id, context) => during(async () => {
      const keys = Object.keys(context ?? {});
      if (!Number.isInteger(context?.tabId) || typeof context.documentId !== 'string' || keys.some((key) => key !== 'tabId' && key !== 'documentId')) throw new Error('Invalid source page');
      const step = async () => {
        const job = jobs.get(id);
        if (!job) throw new Error('No such job');
        if (ACTIVE_STATES.includes(job.state) || runs.has(id)) throw new Error('Cannot change the source page of a running job');
        await jobs.put({ ...job, candidate: { ...job.candidate, tabId: context.tabId, documentId: context.documentId }, updatedAt: now() });
      };
      const chained = (chains.get(id) ?? Promise.resolve()).then(step, step);
      chains.set(id, chained.catch(() => {}));
      return chained;
    }),
    /**
     * Messages from the extension's other pages. Anything else — a content script, another
     * extension, a message without a sender — gets null and changes nothing.
     */
    async handleMessage(message, sender, { extensionId, origin }) {
      if (message?.type !== 'job-command' && message?.type !== 'job-enqueue') return null;
      if (sender?.id !== extensionId || typeof sender.url !== 'string' || !sender.url.startsWith(origin)) return null;
      try {
        if (message.type === 'job-enqueue') { const { job, existing } = await engine.enqueue(message.request); return { ok: true, job, existing }; }
        await engine.command(message.id, message.command);
        return { ok: true };
      } catch (error) {
        return { ok: false, error: String(error?.message ?? error).slice(0, 200) };
      }
    },

    progress(id) {
      const run = runs.get(id);
      return run ? { ...snapshot(run), buffered: run.buffered } : null;
    },

    /** Resolves when nothing is running and nothing can start. */
    settled: () => new Promise((resolve) => { idle.push(resolve); checkIdle(); }),

    /** The page is going away: let go of everything without touching the records. The next start recovers them. */
    stop() {
      stopped = true;
      for (const run of runs.values()) run.control.abort();
    },
  };
  return engine;
}
