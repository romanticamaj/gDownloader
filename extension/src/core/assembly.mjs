// What to do with the staged parts of a finished download, and how to sum up the
// result. Carrying it out is the adapter's work (app/assemble.mjs and its worker).

const round = (value) => Math.round(value * 1e6) / 1e6;

/**
 * layout: what the engine noted when it resolved the source — { type, duration, tracks:
 * [{ kind, container, units, init, whole }] }. Returns { action, inputs, container, fallback }:
 * 'join' hands the parts over in order as one file; 'remux' rewraps without re-encoding.
 */
export function assemblyRecipe(layout, { audioOnly = false } = {}) {
  const tracks = layout?.tracks;
  if (!Array.isArray(tracks) || tracks.length === 0 || !['file', 'hls', 'dash'].includes(layout.type)) throw new Error('Unusable layout');
  if (audioOnly) {
    const separate = tracks.findIndex((track) => track.kind === 'audio');
    const muxed = tracks.findIndex((track) => track.kind === 'muxed');
    const from = separate >= 0 ? separate : muxed;
    if (from < 0) throw new Error('This source has no audio track');
    return { action: 'remux', inputs: [from], container: 'm4a', audioOnly: true, fallback: null };
  }
  if (layout.type === 'file' && tracks.length === 1) return { action: 'join', inputs: [0], container: tracks[0].container, fallback: null };
  const inputs = tracks.map((_, index) => index);
  // One fragmented-MP4 track is playable as its parts in order. A transport stream is not handed over unconverted.
  const fallback = tracks.length === 1 && tracks[0].container === 'fmp4' ? { action: 'join', inputs: [0], container: 'mp4' } : null;
  return { action: 'remux', inputs, container: 'mp4', audioOnly: false, fallback };
}

/**
 * The rule a container's timeline must obey when packets are copied in stored order:
 * a key packet may not start before anything already written, and a dependent packet
 * may not start before the group preceding its own. A packet that breaks it is left
 * out — with the rest of its group when it was the key — and counted. Leaving out,
 * rather than shifting what follows, keeps picture and sound aligned.
 */
export function createTimelineGuard() {
  let max = null;
  let beforeKey = null;
  let skipping = false;
  const stats = { packets: 0, dropped: 0, largestBack: 0 };
  return {
    accept(timestamp, type) {
      if (type === 'key') skipping = false;
      const floor = type === 'key' ? max : beforeKey;
      const fits = !skipping && (max === null ? type === 'key' : floor === null || timestamp >= floor);
      if (!fits) {
        stats.dropped += 1;
        if (!skipping && floor !== null) stats.largestBack = Math.max(stats.largestBack, floor - timestamp);
        if (type === 'key') skipping = true;
        return false;
      }
      if (type === 'key') beforeKey = max;
      max = max === null ? timestamp : Math.max(max, timestamp);
      stats.packets += 1;
      return true;
    },
    summary: () => ({ packets: stats.packets, dropped: stats.dropped, largestBack: round(stats.largestBack) }),
  };
}

// Lengths agree when they differ by no more than a second or one percent, whichever is larger:
// a playlist's figures are rounded, and sound and picture rarely end on the same instant.
const close = (a, b) => Math.abs(a - b) <= Math.max(1, 0.01 * Math.max(a, b));

/** tracks: [{ type, duration, packets, dropped, largestBack }] as written. */
export function summarizeAssembly({ expectedDuration = null, tracks }) {
  const duration = round(Math.max(0, ...tracks.map((track) => track.duration)));
  return {
    duration,
    corrections: { count: tracks.reduce((sum, track) => sum + track.dropped, 0), largestSeconds: round(Math.max(0, ...tracks.map((track) => track.largestBack))) },
    durationMatches: typeof expectedDuration === 'number' && expectedDuration > 0 ? close(duration, expectedDuration) : null,
    tracksAgree: tracks.every((track) => close(track.duration, duration)),
  };
}
