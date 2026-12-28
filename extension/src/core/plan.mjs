// Turn a manifest (or its absence) into a download plan. Child playlists are read
// through the injected `loadText`, which owns transport, size caps and credentials.
import { dashTracks } from './dash.mjs';
import { unsupported } from './errors.mjs';
import { hlsTrack, selectHls } from './hls.mjs';
import { sniffManifest } from './sniff.mjs';

const urlOf = (resource) => (typeof resource === 'string' ? resource : resource.url);

function assertWebOnly(tracks) {
  for (const track of tracks) {
    for (const resource of [track.init, track.file, ...(track.segments || [])]) {
      if (resource && !/^https?:/i.test(urlOf(resource))) throw unsupported('scheme');
    }
  }
}

export async function buildPlan({ url, text, loadText, maxHeight }) {
  const kind = text === null || text === undefined ? null : sniffManifest(text);
  if (!kind) return { type: 'file', url };
  let plan;
  if (kind === 'dash') {
    plan = { type: 'dash', ...dashTracks(text, url, { maxHeight }) };
  } else if (kind === 'hls-media') {
    const track = hlsTrack(text, url);
    plan = { type: 'hls', duration: track.duration, tracks: [{ kind: 'muxed', ...track, info: {} }] };
  } else {
    const pick = selectHls(text, url, { maxHeight });
    const load = async (target) => {
      if (!/^https?:/i.test(target.url)) throw unsupported('scheme');
      return hlsTrack(await loadText(target.url), target.url);
    };
    const { url: videoUrl, ...info } = pick.video;
    const tracks = [{ kind: pick.audio ? 'video' : 'muxed', ...await load(pick.video), info }];
    if (pick.audio) tracks.push({ kind: 'audio', ...await load(pick.audio), info: { name: pick.audio.name } });
    plan = { type: 'hls', duration: tracks[0].duration, tracks };
  }
  assertWebOnly(plan.tracks);
  return plan;
}
