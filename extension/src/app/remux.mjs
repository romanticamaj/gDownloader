// Rewraps media into MP4 without re-encoding: a transport stream, fragmented MP4, or
// separate picture and sound become one file with its index at the head (ADR 0004).
// The media library is passed in (`lib`), as are where the bytes come from and go:
//   inputs: [{ size, read(start, end) -> Uint8Array }]   sink: { write(bytes, position), reset() }
// Packets are copied in stored order under the timeline rule of core/assembly.mjs; what
// that rule leaves out is counted. Nothing here decides whether to convert — that is the recipe.
import { createTimelineGuard, summarizeAssembly } from '../core/assembly.mjs';
import { tsStreams } from '../core/ts-probe.mjs';

const AHEAD_SECONDS = 5;
const REPORT_EVERY = 64;
const SAMPLE_PACKETS = 200;
// Bounds on the index space reserved at the head. A file states its own length and that statement is not trusted:
// a track cannot have more packets than its input has room for (taken as 16 bytes each), nor more than this many.
const MAX_RESERVED_PACKETS = 20_000_000;
const MIN_PACKET_BYTES = 16;

export const remuxError = (kind, detail = null) => Object.assign(new Error(detail ? `${kind}: ${detail}` : kind), { kind, detail });
const text = (error) => String(error?.message ?? error).slice(0, 200);

// Keeps the tracks roughly side by side in the output, so a player need not seek between them.
function pacer(count) {
  const at = new Array(count).fill(-Infinity);
  const waiting = [];
  const lowestOther = (index) => Math.min(...at.filter((_, other) => other !== index));
  const wake = () => { for (const entry of waiting.splice(0)) entry(); };
  return {
    async reached(index, time) {
      at[index] = time;
      wake();
      while (count > 1 && time - lowestOther(index) > AHEAD_SECONDS) await new Promise((resolve) => { waiting.push(resolve); });
    },
    done(index) { at[index] = Infinity; wake(); },
    lowest: () => Math.min(...at),
  };
}

const PROBE_BYTES = 2 * 1024 * 1024;

async function attempt(layout, { lib, inputs, sink, audioOnly, expectVideo, expectedDuration, signal, onProgress, estimate }) {
  const stop = () => { if (signal?.aborted) throw remuxError('aborted'); };
  stop();
  const chosen = [];
  for (const source of inputs) {
    const input = new lib.Input({ formats: lib.ALL_FORMATS,
      // Without read-ahead a transport stream is read one 188-byte packet at a time.
      source: new lib.CustomSource({ getSize: () => source.size, read: (start, end) => source.read(start, end), prefetchProfile: 'fileSystem' }) });
    let video;
    let audio;
    try {
      video = audioOnly ? null : await input.getPrimaryVideoTrack();
      audio = await input.getPrimaryAudioTrack();
    } catch (error) {
      stop();
      throw remuxError('unreadable', text(error));
    }
    if (video && !chosen.some((entry) => entry.type === 'video')) chosen.push({ type: 'video', track: video });
    if (audio && !chosen.some((entry) => entry.type === 'audio')) chosen.push({ type: 'audio', track: audio });
  }
  if (chosen.length === 0) throw remuxError('no-tracks');
  // A track the library cannot read is simply absent from its list. A picture that was promised, or that the
  // stream's own table lists, must not quietly turn into a sound-only file.
  if (!audioOnly && !chosen.some((entry) => entry.type === 'video')) {
    if (expectVideo) throw remuxError('unsupported-codec', 'video: not readable');
    for (const source of inputs) {
      const declared = tsStreams(new Uint8Array(await source.read(0, Math.min(source.size, PROBE_BYTES))));
      if (declared?.video.length) throw remuxError('unsupported-codec', `video: stream type ${declared.video[0]} is not readable`);
    }
  }

  const format = new lib.Mp4OutputFormat({ fastStart: layout });
  let position = 0;
  const output = new lib.Output({ format, target: new lib.StreamTarget(new WritableStream({
    async write(chunk) { await sink.write(chunk.data, chunk.position); position = Math.max(position, chunk.position + chunk.data.byteLength); },
  }), { chunked: true }) });
  const supported = format.getSupportedCodecs();
  let base = Infinity;
  let longest = 0;
  for (const entry of chosen) {
    entry.codec = await entry.track.getCodec();
    if (!entry.codec || !supported.includes(entry.codec)) throw remuxError('unsupported-codec', `${entry.type}: ${entry.codec ?? 'unknown'}`);
    entry.source = entry.type === 'video' ? new lib.EncodedVideoPacketSource(entry.codec) : new lib.EncodedAudioPacketSource(entry.codec);
    base = Math.min(base, await entry.track.getFirstTimestamp());
    const duration = await entry.track.computeDuration();
    longest = Math.max(longest, duration);
    const meta = {};
    if (layout === 'reserve') {
      const rate = (await entry.track.computePacketStats(SAMPLE_PACKETS)).averagePacketRate;
      const room = estimate ? estimate(entry) : Math.ceil(rate * duration * 1.1) + 1000;
      // No figure to reserve by, or one the input could not possibly fill: use the layout that needs none.
      const most = Math.min(MAX_RESERVED_PACKETS, Math.ceil(inputs.reduce((sum, source) => sum + source.size, 0) / MIN_PACKET_BYTES));
      if (!Number.isFinite(room) || room <= 0 || room > most) throw remuxError('reserve-exceeded');
      meta.maximumPacketCount = room;
      entry.room = room;
    }
    if (entry.type === 'video') output.addVideoTrack(entry.source, meta); else output.addAudioTrack(entry.source, meta);
  }
  if (!Number.isFinite(base)) base = 0;
  stop();

  await output.start();
  const pace = pacer(chosen.length);
  let copied = 0;
  const pump = async (entry, index) => {
    const guard = createTimelineGuard();
    const first = { decoderConfig: (await entry.track.getDecoderConfig()) ?? undefined };
    let end = 0;
    for await (const packet of new lib.EncodedPacketSink(entry.track).packets()) {
      stop();
      const timestamp = packet.timestamp - base;
      if (!guard.accept(timestamp, packet.type)) continue;
      if (entry.room && guard.summary().packets > entry.room) throw remuxError('reserve-exceeded');
      await entry.source.add(packet.clone({ timestamp }), first);
      end = Math.max(end, timestamp + packet.duration);
      copied += 1;
      if (copied % REPORT_EVERY === 0) onProgress(longest > 0 ? Math.min(1, Math.max(0, Math.min(pace.lowest(), timestamp)) / longest) : 0);
      await pace.reached(index, timestamp);
    }
    entry.source.close();
    pace.done(index);
    entry.report = { type: entry.type, codec: entry.codec, duration: Math.round(end * 1e6) / 1e6, ...guard.summary() };
  };
  try {
    const pumps = chosen.map(pump);
    // The first failure ends the attempt; the other pumps see the abort or the closed output.
    await Promise.all(pumps.map((running, index) => running.catch((error) => { for (let other = 0; other < chosen.length; other += 1) if (other !== index) pace.done(other); throw error; })));
    await output.finalize();
  } catch (error) {
    await output.cancel?.().catch(() => {});
    if (error?.kind) throw error;
    stop();
    throw remuxError('failed', text(error));
  }
  const tracks = chosen.map((entry) => entry.report);
  return { layout, bytes: position, tracks, summary: summarizeAssembly({ expectedDuration, tracks }) };
}

/**
 * Resolves to { layout, bytes, tracks: [{ type, codec, duration, packets, dropped, largestBack }], summary }.
 * expectVideo: the source was promised to have a picture; a file without one is then a failure, not a result.
 * Rejects with remuxError kinds: unreadable, no-tracks, unsupported-codec, aborted, failed.
 */
export async function remux({ lib, inputs, sink, audioOnly = false, expectVideo = false, expectedDuration = null, signal, onProgress = () => {}, estimate = null }) {
  const options = { lib, inputs, sink, audioOnly, expectVideo, expectedDuration, signal, onProgress, estimate };
  try {
    return await attempt('reserve', options);
  } catch (error) {
    if (error.kind !== 'reserve-exceeded') throw error;
    // The room kept at the head for the index was too small. A fragmented file carries its index piecewise.
    await sink.reset();
    return attempt('fragmented', { ...options, estimate: null });
  }
}
