// Container conversion without re-encoding, in a dedicated worker so OPFS can be
// read and written through synchronous access handles.
import {
  ALL_FORMATS, Conversion, CustomSource, EncodedAudioPacketSource, EncodedPacketSink,
  EncodedVideoPacketSource, Input, Mp4OutputFormat, Output, StreamTarget,
} from './mediabunny.min.mjs';

const CHUNK = 8 * 1024 * 1024;
const OPEN_PARTS = 6;
const pad = (n) => String(n).padStart(6, '0');

function partsSource(dir, size, handles, counters) {
  const part = (index) => {
    let pending = handles.get(index);
    if (!pending) {
      pending = dir.getFileHandle(`${pad(index)}.part`).then((handle) => handle.createSyncAccessHandle());
      handles.set(index, pending);
      if (handles.size > OPEN_PARTS) {
        const [oldest, old] = handles.entries().next().value;
        handles.delete(oldest);
        old.then((handle) => handle.close());
      }
    }
    return pending;
  };
  return new CustomSource({
    getSize: () => size,
    // Without read-ahead the MPEG-TS reader asks for one 188-byte packet at a time.
    prefetchProfile: 'fileSystem',
    read: async (start, end) => {
      counters.reads += 1;
      const out = new Uint8Array(end - start);
      let written = 0;
      for (let index = Math.floor(start / CHUNK); written < out.length; index += 1) {
        const from = Math.max(start, index * CHUNK) - index * CHUNK;
        const to = Math.min(end, (index + 1) * CHUNK) - index * CHUNK;
        (await part(index)).read(out.subarray(written, written + to - from), { at: from });
        written += to - from;
      }
      return out;
    },
  });
}

async function mergeTracks(inputs, output, fastStart) {
  const chosen = [];
  for (const input of inputs) {
    const video = await input.getPrimaryVideoTrack();
    const audio = await input.getPrimaryAudioTrack();
    if (video && !chosen.some((entry) => entry.video)) chosen.push({ track: video, video: true });
    if (audio && !chosen.some((entry) => !entry.video)) chosen.push({ track: audio, video: false });
  }
  for (const entry of chosen) {
    const codec = await entry.track.getCodec();
    entry.source = entry.video ? new EncodedVideoPacketSource(codec) : new EncodedAudioPacketSource(codec);
    const meta = {};
    if (fastStart === 'reserve') {
      const stats = await entry.track.computePacketStats(200);
      meta.maximumPacketCount = Math.ceil(stats.averagePacketRate * (await entry.track.computeDuration()) * 1.1) + 1000;
    }
    if (entry.video) output.addVideoTrack(entry.source, meta); else output.addAudioTrack(entry.source, meta);
  }
  await output.start();
  await Promise.all(chosen.map(async (entry) => {
    const decoderConfig = await entry.track.getDecoderConfig();
    let first = true;
    for await (const packet of new EncodedPacketSink(entry.track).packets()) {
      await entry.source.add(packet, first ? { decoderConfig } : undefined);
      first = false;
    }
    entry.source.close();
  }));
  await output.finalize();
  return { tracks: chosen.length };
}

onmessage = async ({ data: job }) => {
  const handles = [];
  let out;
  try {
    const root = await navigator.storage.getDirectory();
    const counters = { reads: 0, writes: 0 };
    const inputs = [];
    for (const item of job.inputs) {
      const map = new Map();
      handles.push(map);
      const dir = await root.getDirectoryHandle(item.name);
      inputs.push(new Input({ source: partsSource(dir, item.size, map, counters), formats: ALL_FORMATS }));
    }
    out = await (await root.getFileHandle(job.out, { create: true })).createSyncAccessHandle();
    out.truncate(0);
    const writable = new WritableStream({
      write(chunk) { counters.writes += 1; out.write(chunk.data, { at: chunk.position }); },
    });
    const output = new Output({
      format: new Mp4OutputFormat({ fastStart: job.fastStart }),
      target: new StreamTarget(writable, { chunked: true }),
    });
    const started = performance.now();
    let detail;
    if (inputs.length === 1) {
      const conversion = await Conversion.init({
        input: inputs[0], output, showWarnings: false,
        video: job.audioOnly ? { discard: true } : undefined,
      });
      if (!conversion.isValid) throw new Error(`Cannot convert: ${JSON.stringify(conversion.discardedTracks.map((t) => t.reason))}`);
      let last = 0;
      conversion.onProgress = (progress) => {
        if (performance.now() - last < 5000) return;
        last = performance.now();
        postMessage({ log: `progress ${progress.toFixed(3)}` });
      };
      await conversion.execute();
      detail = { discarded: conversion.discardedTracks.map((t) => t.reason) };
    } else {
      detail = await mergeTracks(inputs, output, job.fastStart);
    }
    out.flush();
    const bytes = out.getSize();
    postMessage({ ok: { out: job.out, bytes, seconds: (performance.now() - started) / 1000, ...counters, ...detail } });
  } catch (error) {
    postMessage({ error: String(error?.stack || error) });
  } finally {
    try { out?.close(); } catch { /* already closed */ }
    for (const map of handles) for (const pending of map.values()) {
      try { (await pending).close(); } catch { /* already closed */ }
    }
  }
};
