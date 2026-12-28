// Size, space and time estimates, and the provenance of every displayed media detail.
// Nothing is guessed: a value without evidence is null, shown as unknown.

export function estimateSize({ contentLength, duration, bandwidth, samples = [] } = {}) {
  if (contentLength > 0) return { basis: 'content-length', bytes: contentLength, low: contentLength, high: contentLength };
  if (!(duration > 0)) return null;
  if (bandwidth > 0) {
    const bytes = Math.round((bandwidth / 8) * duration);
    return { basis: 'declared-bitrate', bytes, low: bytes, high: bytes };
  }
  const rates = samples.filter((sample) => sample.duration > 0 && sample.bytes > 0).map((sample) => sample.bytes / sample.duration);
  if (!rates.length) return null;
  const mean = rates.reduce((sum, rate) => sum + rate, 0) / rates.length;
  return { basis: 'samples', bytes: Math.round(mean * duration),
    low: Math.round(Math.min(...rates) * duration), high: Math.round(Math.max(...rates) * duration) };
}

// Which segments to measure. Sampling only the opening is biased toward title cards.
export function sampleIndexes(count, budget = 3) {
  if (count <= 0 || budget <= 0) return [];
  if (budget === 1 || count === 1) return [0];
  const picks = new Set();
  for (let i = 0; i < budget; i += 1) picks.add(Math.round((i * (count - 1)) / (budget - 1)));
  return [...picks].sort((a, b) => a - b);
}

// Staging and the final output exist side by side until the save is confirmed.
export function spaceCheck(estimate, available, { copies = 2 } = {}) {
  const needed = estimate ? estimate.high * copies : null;
  const known = typeof available === 'number';
  return { needed, available: known ? available : null, enough: needed !== null && known ? available >= needed : null };
}

export function remainingSeconds({ remainingBytes, samples }) {
  if (typeof remainingBytes !== 'number') return null;
  const bytes = samples.reduce((sum, sample) => sum + sample.bytes, 0);
  const seconds = samples.reduce((sum, sample) => sum + sample.seconds, 0);
  if (!(bytes > 0) || !(seconds > 0)) return null;
  return Math.round(remainingBytes / (bytes / seconds));
}

const FIELDS = ['container', 'codecs', 'width', 'height', 'frameRate', 'duration', 'bandwidth', 'bytes'];
const ORDER = ['manifest', 'header', 'probe', 'element'];

export function describeMedia(sources) {
  const details = {};
  for (const field of FIELDS) {
    const from = ORDER.find((name) => sources[name]?.[field] !== undefined && sources[name][field] !== null);
    details[field] = from ? { value: sources[from][field], from } : null;
  }
  return details;
}
