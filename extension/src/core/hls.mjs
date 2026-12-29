// HLS playlists: text in, ordered resources out. Nothing here makes a request.
import { MAX_RANGE_BYTES, MAX_SEGMENTS } from './constants.mjs';
import { resolveUrl, unsupported } from './errors.mjs';
import { atOrBelow } from './select.mjs';
import { sniffManifest } from './sniff.mjs';

const lines = text => String(text).replace(/^\uFEFF/, '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
function attributes(line) {
  const result = {};
  for (const match of line.slice(line.indexOf(':') + 1).matchAll(/([A-Z0-9-]+)=("([^"]*)"|[^,]*)/g)) {
    result[match[1]] = match[3] !== undefined ? match[3] : match[2];
  }
  return result;
}

export function selectHls(text, url, { maxHeight } = {}) {
  const list = lines(text), variants = [], audio = [];
  list.forEach((line, i) => {
    if (line.startsWith('#EXT-X-MEDIA:')) {
      const a = attributes(line);
      if (a.TYPE === 'AUDIO') audio.push(a);
    } else if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const a = attributes(line), size = (a.RESOLUTION || '').match(/^(\d+)x(\d+)$/);
      if (!list[i + 1] || list[i + 1].startsWith('#')) throw unsupported('invalid-master');
      variants.push({ url: resolveUrl(list[i + 1], url), bandwidth: Number(a.BANDWIDTH) || 0,
        width: size ? Number(size[1]) : null, height: size ? Number(size[2]) : null,
        frameRate: Number(a['FRAME-RATE']) || null, codecs: a.CODECS || null, group: a.AUDIO || null });
    }
  });
  if (!variants.length) throw unsupported('invalid-master');
  const { group, ...video } = atOrBelow(variants, maxHeight);
  // The rendition that plays by default speaks for the group. One without an address is carried
  // inside the variant itself, and then no other rendition is fetched in its place.
  const renditions = audio.filter(a => a['GROUP-ID'] === group);
  const chosen = renditions.find(a => a.DEFAULT === 'YES') || renditions[0];
  return { video, audio: chosen?.URI ? { url: resolveUrl(chosen.URI, url), name: chosen.NAME || null } : null };
}

function byteRange(value) {
  const match = String(value || '').match(/^(\d+)(?:@(\d+))?$/);
  if (!match || !Number(match[1])) throw unsupported('byterange', 'invalid');
  return { length: Number(match[1]), offset: match[2] === undefined ? null : Number(match[2]) };
}

// A resource is a URL string, or { url, offset, length } when the playlist addresses
// part of a larger file. Contiguous parts of one file are merged up to maxRangeBytes.
export function hlsTrack(text, url, { maxRangeBytes = MAX_RANGE_BYTES } = {}) {
  const list = lines(text);
  if (list[0] !== '#EXTM3U') throw unsupported('not-hls');
  let init = null, duration = 0, pending = null, listed = 0;
  const segments = [], ends = new Map();
  for (const line of list) {
    if (/^#EXT-X-(SESSION-)?KEY:/.test(line)) { if (attributes(line).METHOD !== 'NONE') throw unsupported('encrypted'); }
    else if (line.startsWith('#EXT-X-BYTERANGE:')) pending = byteRange(line.slice(17));
    else if (line === '#EXT-X-DISCONTINUITY') throw unsupported('discontinuity');
    // Key frames alone, for scrubbing: the same file as the programme, but not the programme.
    else if (line === '#EXT-X-I-FRAMES-ONLY') throw unsupported('key-frames-only');
    else if (line.startsWith('#EXT-X-MAP:')) {
      const a = attributes(line), target = resolveUrl(a.URI, url), range = a.BYTERANGE ? byteRange(a.BYTERANGE) : null;
      const next = range ? { url: target, offset: range.offset ?? 0, length: range.length } : target;
      if (init && JSON.stringify(init) !== JSON.stringify(next)) throw unsupported('multiple-init');
      init = next;
    } else if (line.startsWith('#EXTINF:')) duration += parseFloat(line.slice(8));
    else if (!line.startsWith('#')) {
      // Checked per listed resource, before anything is resolved or stored.
      if ((listed += 1) > MAX_SEGMENTS) throw unsupported('too-many-segments');
      const target = resolveUrl(line, url);
      if (!pending) { segments.push(target); continue; }
      const offset = pending.offset ?? ends.get(target) ?? 0, last = segments.at(-1);
      ends.set(target, offset + pending.length);
      if (last && last.url === target && last.offset + last.length === offset && last.length + pending.length <= maxRangeBytes) last.length += pending.length;
      else segments.push({ url: target, offset, length: pending.length });
      pending = null;
    }
  }
  if (!list.includes('#EXT-X-ENDLIST')) throw unsupported('live');
  if (!segments.length) throw unsupported('empty');
  return { container: init ? 'fmp4' : 'ts', init, duration: Math.round(duration * 1000) / 1000, segments };
}

// What a playlist declares, for display before anything is downloaded. `features` are
// layouts the planner handles; `unsupported` are the ones it refuses.
const attribute = (line, name) => line.match(new RegExp('(?:[:,])' + name + '=("([^"]*)"|[^,]*)'))?.slice(1, 3)
  .reverse().find(value => value !== undefined);

export function describeHls(text) {
  const kind = sniffManifest(text);
  if (kind !== 'hls-master' && kind !== 'hls-media') return null;
  const list = String(text).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  const features = [], unsupported = [];
  const flag = (into, pattern, reason) => { if (list.some(line => pattern.test(line))) into.push(reason); };
  flag(features, /^#EXT-X-MAP:/, 'fmp4');
  flag(features, /^#EXT-X-MEDIA:.*TYPE=(AUDIO|VIDEO)/, 'separate-tracks');
  flag(features, /^#EXT-X-BYTERANGE:/, 'byterange');
  flag(unsupported, /^#EXT-X-(SESSION-)?KEY:(?!METHOD=NONE)/, 'encrypted');
  flag(unsupported, /^#EXT-X-DISCONTINUITY$/, 'discontinuity');
  flag(unsupported, /^#EXT-X-I-FRAMES-ONLY$/, 'key-frames-only');
  if (kind === 'hls-master') {
    const variants = [];
    list.forEach((line, i) => {
      if (!line.startsWith('#EXT-X-STREAM-INF:')) return;
      const size = attribute(line, 'RESOLUTION')?.match(/^(\d+)x(\d+)$/);
      const rate = Number(attribute(line, 'FRAME-RATE'));
      variants.push({ uri: list[i + 1], bandwidth: Number(attribute(line, 'BANDWIDTH')) || null,
        width: size ? Number(size[1]) : null, height: size ? Number(size[2]) : null,
        frameRate: rate || null, codecs: attribute(line, 'CODECS') || null });
    });
    return { kind, variants, features, unsupported };
  }
  const durations = list.filter(line => line.startsWith('#EXTINF:')).map(line => parseFloat(line.slice(8)));
  if (!list.includes('#EXT-X-ENDLIST')) unsupported.push('live');
  return { kind, segments: durations.length, features, unsupported,
    duration: Math.round(durations.reduce((sum, value) => sum + value, 0) * 1000) / 1000 };
}
