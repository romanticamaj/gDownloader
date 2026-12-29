// Why a download stopped and what can be done about it. One place decides, for every
// outcome the engine, the converter and the save backends produce, which sentence is
// shown, which single action resolves it, and whether trying again or starting over is
// offered. It returns keys for words, never words, and a detail that is not in its
// tables never becomes part of a key.

const table = (rows) => new Map(rows);

// Waiting for its source. restart: the saved parts cannot be continued from what the page shows now.
const SOURCE = table([
  ['access-denied', { text: 'wait.source' }],
  ['not-found', { text: 'wait.source.not-found' }],
  ['expired', { text: 'wait.source.expired' }],
  ['source-gone', { text: 'wait.source.source-gone' }],
  ['not-same-video', { text: 'wait.source.not-same-video', restart: true }],
  ['content-changed', { text: 'wait.source.content-changed', restart: true }],
  ['layout-changed', { text: 'wait.source.layout-changed', restart: true }],
  ['no-proof', { text: 'wait.source.no-proof', restart: true }],
  ['nothing-saved', { text: 'wait.source.nothing-saved', help: null }],
]);
const PERMISSION = table([
  ['downloads', { text: 'wait.permission.downloads', action: 'wait.permission.downloads.action', does: 'allow-downloads' }],
  ['folder', { text: 'wait.permission.folder', action: 'wait.permission.folder.action', does: 'allow-folder' }],
]);
const SAVE_AGAIN = { action: 'wait.target.interrupted.action', does: 'retry' };
const TRY_AGAIN = { action: 'wait.retry.action', does: 'retry' };
const TARGET = table([
  ['unavailable', { text: 'wait.target' }],
  ['unknown-destination', { text: 'wait.target' }],
  ['folder-forgotten', { text: 'wait.target.folder-forgotten', action: 'wait.target.folder-forgotten.action' }],
  ['locked', { text: 'wait.target.locked', ...TRY_AGAIN }],
  ['blocked', { text: 'wait.target.blocked', ...TRY_AGAIN }],
  ['canceled', { text: 'wait.target.canceled', action: 'wait.target.canceled.action', does: 'retry' }],
  ['interrupted', { text: 'wait.target.interrupted', ...SAVE_AGAIN }],
  ['failed', { text: 'wait.target.failed', ...SAVE_AGAIN }],
  ['no-receipt', { text: 'wait.target.failed', ...SAVE_AGAIN }],
  ['size-mismatch', { text: 'wait.target.failed', ...SAVE_AGAIN }],
]);
const QUOTA = table([
  ['disk', { text: 'wait.quota.disk' }],
  ['space', { text: 'wait.quota.space' }],
  ['convert', { text: 'wait.quota.convert' }],
]);
const NETWORK = table([
  ['network', { text: 'wait.network' }],
  ['rate-limit', { text: 'wait.network.rate-limit' }],
]);
const WAITING = table([
  ['source', { rows: SOURCE, base: { text: 'wait.source', action: 'wait.source.action', does: 'reopen', help: 'wait.source.help' } }],
  ['permission', { rows: PERMISSION, base: { text: 'wait.permission', action: 'wait.permission.action', does: 'allow-site' } }],
  ['target', { rows: TARGET, base: { text: 'wait.target', action: 'wait.target.action', does: 'settings' } }],
  ['quota', { rows: QUOTA, base: { text: 'wait.quota', ...TRY_AGAIN } }],
  ['network', { rows: NETWORK, base: { text: 'wait.network', ...TRY_AGAIN } }],
]);

// Failed. again: 'retry' where the same attempt can succeed, 'restart' where the saved parts cannot be
// continued, null where neither would change the result.
const RANGE = { text: 'fail.invalid-response.range', again: 'restart' };
const FAILED = table([
  ['unsupported', { rows: table([]), base: { text: 'fail.unsupported', again: null } }],
  ['not-allowed', { rows: table([]), base: { text: 'fail.not-allowed', again: null } }],
  ['assembly', { rows: table([['unsupported-codec', { text: 'fail.assembly.unsupported-codec', again: null }]]), base: { text: 'fail.assembly', again: 'retry' } }],
  ['invalid-response', { rows: table([['range-ignored', RANGE], ['range-mismatch', RANGE], ['range-unsatisfiable', RANGE], ['too-large', { text: 'fail.invalid-response.too-large', again: null }]]),
    base: { text: 'fail.invalid-response', again: 'retry' } }],
  ['stage-lost', { rows: table([]), base: { text: 'fail.stage-lost', again: 'restart' } }],
  ['internal', { rows: table([]), base: { text: 'fail.internal', again: 'retry' } }],
  ['content-changed', { rows: table([]), base: { text: 'fail.content-changed', again: 'restart' } }],
  ['layout-changed', { rows: table([]), base: { text: 'fail.layout-changed', again: 'restart' } }],
  ['no-range', { rows: table([]), base: { text: 'fail.no-range', again: 'restart' } }],
]);

// Reasons a video is refused before it starts (core/plan, core/candidates), each with words of its own.
const REFUSALS = new Set(['encrypted', 'protected', 'live', 'discontinuity', 'key-frames-only', 'multi-period', 'multiple-init', 'segment-list', 'no-addressing', 'template',
  'too-many-segments', 'url-too-long', 'scheme', 'media-stream', 'no-source', 'platform', 'unreadable', 'byterange', 'empty', 'invalid-master', 'not-hls', 'not-dash', 'not-a-playlist']);
const BLOCKS = new Set(['insecure', 'private-network', 'redirect', 'scheme', 'unobserved']);
const STATUS = /^status-(\d{3})$/;

function failedValues(reason, detail) {
  if (reason === 'unsupported') return { reason: { key: REFUSALS.has(detail) ? `reason.${detail}` : 'reason.unknown' } };
  if (reason === 'not-allowed') return { reason: { key: BLOCKS.has(detail) ? `block.${detail}` : 'block.unknown' } };
  if (reason === 'internal') return { detail: String(detail ?? '').slice(0, 200) };
  return {};
}

/**
 * job: { state, reason, detail }. Returns null unless the job is waiting or failed, else
 * { tone, text, values, help, action, does, again, restart }: keys for the sentence, its note and its
 * button; what the button does; and whether trying again or starting over is offered beside it.
 */
export function explain(job) {
  const detail = typeof job?.detail === 'string' ? job.detail : null;
  if (job?.state === 'waiting') {
    const kind = WAITING.get(job.reason);
    if (!kind) return { tone: 'attention', text: 'wait.unknown', values: {}, help: null, ...TRY_AGAIN, again: null, restart: false };
    const row = { help: null, restart: false, ...kind.base, ...(kind.rows.get(detail) ?? {}) };
    return { tone: 'attention', text: row.text, values: {}, help: row.help, action: row.action, does: row.does, again: null, restart: row.restart };
  }
  if (job?.state === 'failed') {
    const kind = FAILED.get(job.reason);
    if (!kind) return { tone: 'bad', text: 'fail.unknown', values: {}, help: null, action: null, does: null, again: 'retry', restart: false };
    const status = job.reason === 'invalid-response' ? STATUS.exec(detail ?? '') : null;
    const row = status ? { text: 'fail.invalid-response.status', again: 'retry' } : { ...kind.base, ...(kind.rows.get(detail) ?? {}) };
    return { tone: 'bad', text: row.text, values: status ? { status: status[1] } : failedValues(job.reason, detail), help: null, action: null, does: null, again: row.again, restart: row.again === 'restart' };
  }
  return null;
}

const keysOf = (found) => [found.text, found.action, found.help].filter(Boolean);
const listed = (state, kinds, extra = () => []) => [...kinds].flatMap(([reason, kind]) => [null, ...kind.rows.keys(), ...extra(reason)]
  .map((detail) => ({ state, reason, detail, keys: keysOf(explain({ state, reason, detail })) })));

/** Every outcome there are words for: { state, reason, detail, keys }. For checking that the words exist. */
export const OUTCOMES = [
  ...listed('waiting', WAITING),
  ...listed('failed', FAILED, (reason) => (reason === 'invalid-response' ? ['status-400'] : [])),
  { state: 'waiting', reason: 'unforeseen', detail: null, keys: keysOf(explain({ state: 'waiting', reason: 'unforeseen' })) },
  { state: 'failed', reason: 'unforeseen', detail: null, keys: keysOf(explain({ state: 'failed', reason: 'unforeseen' })) },
];

/** Every key a value can stand for (the reason a video is refused, or a request is not allowed). */
export const VALUE_KEYS = [...[...REFUSALS].map((reason) => `reason.${reason}`), 'reason.unknown', ...[...BLOCKS].map((reason) => `block.${reason}`), 'block.unknown'];

/** The sentence for an outcome, in the words of t. Values that are themselves keys are put into words first. */
export function sentence(found, t) {
  if (!found) return null;
  return t(found.text, Object.fromEntries(Object.entries(found.values ?? {}).map(([name, value]) => [name, value && typeof value === 'object' ? t(value.key) : value])));
}
