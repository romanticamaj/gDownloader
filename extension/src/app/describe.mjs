// What is known about one source before it is downloaded: the choices it offers,
// its resolution, frame rate and length with where each value came from, and its
// size. Size is never guessed: it is stated by the playlist or the server, or
// measured on a few parts spread across the video, or left unknown.
import { dashVariants } from '../core/dash.mjs';
import { unsupported } from '../core/errors.mjs';
import { describeMedia, estimateSize, sampleIndexes } from '../core/estimate.mjs';
import { describeHls } from '../core/hls.mjs';
import { buildPlan } from '../core/plan.mjs';
import { requestPolicy } from '../core/request-policy.mjs';
import { atOrBelow } from '../core/select.mjs';
import { playlistText, sizeOf } from './read.mjs';

const PROBES_PER_TRACK = 3;
const refused = (reason) => ({ variants: [], variant: null, details: describeMedia({}), estimate: null, unsupported: reason, parts: null });

/** One choice per height, best bitrate first. Sources that declare no heights offer no choice. */
function choices(list) {
  const byHeight = new Map();
  for (const item of list) {
    if (!item.height) continue;
    const held = byHeight.get(item.height);
    if (!held || (item.bandwidth ?? 0) > (held.bandwidth ?? 0)) byHeight.set(item.height, item);
  }
  return [...byHeight.values()].sort((a, b) => b.height - a.height)
    .map((item) => ({ id: String(item.height), height: item.height, width: item.width ?? null, frameRate: item.frameRate ?? null, bandwidth: item.bandwidth ?? null }));
}

const total = (parts) => parts.reduce((sum, part) => ({ bytes: sum.bytes + part.bytes, low: sum.low + part.low, high: sum.high + part.high }), { bytes: 0, low: 0, high: 0 });

async function trackSize(fetch, track, namedBy, parent) {
  const size = (resource) => sizeOf(fetch, resource, requestPolicy(typeof resource === 'string' ? resource : resource.url, { namedBy, parent, intent: 'describe' }));
  if (track.file) {
    const whole = await size(track.file);
    return whole ? { bytes: whole.bytes, low: whole.bytes, high: whole.bytes, from: 'header' } : null;
  }
  const { segments } = track;
  if (segments.every((segment) => typeof segment !== 'string')) {
    const bytes = segments.reduce((sum, segment) => sum + segment.length, 0) + (track.init && typeof track.init !== 'string' ? track.init.length : 0);
    return { bytes, low: bytes, high: bytes, from: 'manifest' };
  }
  const each = track.duration / segments.length;
  const measured = await Promise.all(sampleIndexes(segments.length, PROBES_PER_TRACK).map((index) => size(segments[index])));
  const samples = measured.filter(Boolean).map((sample) => ({ bytes: sample.bytes, duration: each }));
  const fromSamples = estimateSize({ duration: track.duration, samples });
  if (fromSamples) return { bytes: fromSamples.bytes, low: fromSamples.low, high: fromSamples.high, from: 'probe' };
  const declared = estimateSize({ duration: track.duration, bandwidth: track.info?.bandwidth });
  return declared ? { bytes: declared.bytes, low: declared.bytes, high: declared.bytes, from: 'manifest' } : null;
}

async function describeFile({ fetch, option, element, policy }) {
  const size = await sizeOf(fetch, option.url, policy);
  const type = size?.type ?? '';
  const named = /\.(mp4|m4v|webm|mov|mkv)([?#]|$)/i.exec(option.url)?.[1].toLowerCase();
  const container = /webm/.test(type) ? 'webm' : /mp4/.test(type) ? 'mp4' : named === 'm4v' ? 'mp4' : named ?? null;
  return { variants: [], variant: null, unsupported: null, parts: null,
    details: describeMedia({ header: { bytes: size?.bytes ?? null, container }, element }),
    estimate: size ? { bytes: size.bytes, low: size.bytes, high: size.bytes, from: 'header' } : null };
}

/**
 * option: one entry of a resolved video's `options`. element: { width, height, duration }
 * as the player reports them. frameUrl: the frame that holds the video. variant: a choice id.
 * preferHeight: the quality asked for in the settings, used when no choice was made.
 */
export async function describeOption({ fetch, option, element = {}, frameUrl, variant = null, preferHeight = null }) {
  // What a video element has itself loaded was fetched by the browser, though only the page says so (rule 4).
  const playing = option.evidence === 'element' && option.loaded === true;
  const policy = requestPolicy(option.url, { namedBy: frameUrl, observed: playing || option.evidence === 'observed', witness: playing ? 'page' : option.witness ?? 'browser' });
  if (!policy.allowed) return refused('unreadable');
  if (option.kind === 'file') return describeFile({ fetch, option, element, policy });
  const text = await playlistText(fetch, option.url, policy);
  if (text === null) return refused('unreadable');
  const variants = choices(option.kind === 'dash' ? dashVariants(text) : describeHls(text)?.variants ?? []);
  // What the user picked for this video; else the best at or under their preferred quality; else the best there is.
  const chosen = variants.find((item) => item.id === variant) ?? (preferHeight && variants.length ? atOrBelow(variants, preferHeight) : null) ?? variants[0] ?? null;
  let plan;
  // Each part is judged under the playlist that named it, as the engine does: a quality on another host is not
  // the master, and what it names gets neither the master's session nor the master's standing.
  const namers = [];
  try {
    plan = await buildPlan({ url: option.url, text, maxHeight: chosen?.height, loadText: async (url) => {
      const own = requestPolicy(url, { namedBy: option.url, parent: policy, intent: 'describe' });
      const child = await playlistText(fetch, url, own);
      if (child === null) throw unsupported('unreadable');
      namers.push({ url, policy: own });
      return child;
    } });
  } catch (error) {
    return refused(error?.reason ?? 'unreadable');
  }
  const info = plan.tracks[0].info ?? {};
  const sizes = await Promise.all(plan.tracks.map((track, index) => { const namer = namers[index] ?? { url: option.url, policy };
    return trackSize(fetch, { ...track, duration: track.duration ?? plan.duration }, namer.url, namer.policy); }));
  const sum = sizes.every(Boolean) ? total(sizes) : null;
  const from = sizes.every((size) => size?.from === 'manifest') ? 'manifest' : sizes.every((size) => size?.from === 'header') ? 'header' : 'probe';
  return { variants, variant: chosen?.id ?? null, unsupported: null,
    parts: plan.tracks.reduce((count, track) => count + (track.segments?.length ?? 1), 0),
    details: describeMedia({ manifest: { container: 'mp4', width: info.width, height: info.height, frameRate: info.frameRate, codecs: info.codecs, bandwidth: info.bandwidth, duration: plan.duration }, element }),
    estimate: sum ? { ...sum, from } : null };
}
