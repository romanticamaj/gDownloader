// How far a download is and how fast it is going, as the downloads page shows it.
// Pure: times are passed in. Nothing is stated that is not known — no speed before there
// is a second of evidence, no time left while stalled, no total that the bytes have passed.

const MIN_SPAN_MS = 1000;

/** Speed over the last `spanMs`. add(now, bytes, units) as the counts grow; read(now) when drawing. */
export function createMeter({ spanMs = 8000 } = {}) {
  let samples = [];
  return {
    add(now, bytes, units) {
      const last = samples.at(-1);
      // A count that went backwards (a part thrown away, a fresh start) starts the measurement again.
      if (last && (bytes < last.bytes || units < last.units)) samples = [];
      samples.push({ t: now, bytes, units });
      // Keep the newest sample from before that span as the baseline, and everything after it.
      const firstInside = samples.findIndex((sample) => sample.t >= now - spanMs);
      if (firstInside > 1) samples = samples.slice(firstInside - 1);
    },
    read(now) {
      const last = samples.at(-1);
      if (!last) return { bytesPerSecond: null, unitsPerSecond: null };
      if (now - last.t > spanMs) return { bytesPerSecond: 0, unitsPerSecond: 0 };
      const start = now - spanMs;
      const base = samples.findLast((sample) => sample.t <= start) ?? samples[0];
      const span = last.t - base.t;
      if (span < MIN_SPAN_MS) return { bytesPerSecond: null, unitsPerSecond: null };
      return { bytesPerSecond: Math.round(((last.bytes - base.bytes) * 1000) / span), unitsPerSecond: ((last.units - base.units) * 1000) / span };
    },
  };
}

/**
 * report: what the engine says about a job — { parts: [indexes on disk], units: { done, total }, bytes, total, kept, convert }.
 * speed: a meter's reading, or null. Returns the row's progress, or null when there is no report.
 */
export function describeProgress(report, speed) {
  if (!report) return null;
  const { units, bytes, total } = report;
  const sized = typeof total === 'number' && total > 0 && bytes <= total;
  const rate = speed?.bytesPerSecond ?? null;
  const perUnit = speed?.unitsPerSecond ?? null;
  const counted = units && units.total > 1;
  let etaSeconds = null;
  if (sized && rate > 0) etaSeconds = Math.ceil((total - bytes) / rate);
  else if (!sized && counted && perUnit > 0) etaSeconds = Math.ceil((units.total - units.done) / perUnit);
  return { units: counted ? { total: units.total, done: report.parts ?? [] } : null, bytes: { done: bytes, total: sized ? total : null },
    rate, etaSeconds, kept: report.kept ?? 0, convert: report.convert ?? null };
}

const MAX_BYTES = 2 ** 50;
const size = (value) => (typeof value === 'number' && Number.isFinite(value) && value > 0 && value < MAX_BYTES ? Math.round(value) : null);

/** The size estimate made before a download was asked for, as it is kept with the job: { bytes, low, high } or null. */
export function cleanEstimate(value) {
  const bytes = size(value?.bytes);
  if (bytes === null) return null;
  const low = value.low === null || value.low === undefined ? bytes : size(value.low);
  const high = value.high === null || value.high === undefined ? bytes : size(value.high);
  return low === null || high === null || low > high ? null : { bytes, low, high };
}
