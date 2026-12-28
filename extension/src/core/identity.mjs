// Is a freshly observed source the same media as the one a job already has bytes
// for? Signatures move between query, host and path directories, so identity is the
// shape of the plan, never the URL. An equal shape is still not proof of equal bytes:
// committed work is reused only after a freshly fetched unit matches what is on disk.

const urlOf = (resource) => (typeof resource === 'string' ? resource : resource.url);
const pathOf = (resource) => new URL(urlOf(resource)).pathname.split('/').filter(Boolean);

function resourcesOf(track) {
  return track.file ? [track.file] : [...(track.init ? [track.init] : []), ...(track.segments || [])];
}

// Each resource as its path below the directory all of the track's resources share,
// plus its byte range when it has one.
export function layoutOf(track) {
  const resources = resourcesOf(track);
  const paths = resources.map(pathOf);
  let shared = 0;
  const shortest = Math.min(...paths.map((parts) => parts.length - 1));
  while (shared < shortest && paths.every((parts) => parts[shared] === paths[0][shared])) shared += 1;
  return resources.map((resource, index) => {
    const name = paths[index].slice(shared).join('/');
    return typeof resource === 'string' ? name : `${name}@${resource.offset}+${resource.length}`;
  });
}

export function planKey(plan) {
  return JSON.stringify({
    type: plan.type,
    tracks: plan.tracks.map((track) => ({
      kind: track.kind, container: track.container, whole: Boolean(track.file), init: Boolean(track.init),
      duration: track.duration ?? null,
      height: track.info?.height ?? null, bandwidth: track.info?.bandwidth ?? null,
      codecs: track.info?.codecs ?? null, id: track.info?.id ?? null,
      layout: layoutOf(track),
    })),
  });
}

// Which committed units to fetch again for comparison: the first one of each track.
export function probeUnits(plan, committed, { budget = 2 } = {}) {
  const units = [];
  plan.tracks.forEach((_, track) => {
    const done = committed[track] || [];
    if (done.length && units.length < budget) units.push({ track, unit: Math.min(...done) });
  });
  return units;
}

export function resumeDecision({ storedKey, freshKey, committed, probes }) {
  if (storedKey !== freshKey) return { action: 'restart', reason: 'layout-changed' };
  if (!committed) return { action: 'resume' };
  if (!probes.length) return { action: 'restart', reason: 'no-proof' };
  if (probes.some((equal) => !equal)) return { action: 'restart', reason: 'content-changed' };
  return { action: 'resume' };
}
