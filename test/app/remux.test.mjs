// Rewrapping without re-encoding, with the vendored library and synthetic media.
// The output is checked by FFmpeg, so these run only where it is installed (CI has it).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as lib from '../../extension/vendor/mediabunny/mediabunny.min.mjs';
import { remux } from '../../extension/src/app/remux.mjs';
import { decodeErrors, hasFfmpeg, mediaFixtures, probe, topLevelBoxes } from '../helpers/media-fixtures.mjs';

const skip = hasFfmpeg() ? false : 'needs ffmpeg and ffprobe';
const fx = skip ? null : mediaFixtures();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gdl-remux-'));
process.on('exit', () => fs.rmSync(tmp, { recursive: true, force: true }));
const ff = (args) => execFileSync('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...args], { stdio: ['ignore', 'pipe', 'pipe'] });

const joined = (dir, pattern, first = []) => Buffer.concat([...first.map((name) => fs.readFileSync(path.join(fx.root, dir, name))),
  ...fs.readdirSync(path.join(fx.root, dir)).filter((name) => pattern.test(name)).sort().map((name) => fs.readFileSync(path.join(fx.root, dir, name)))]);
const input = (buffer) => ({ size: buffer.length, read: async (start, end) => new Uint8Array(buffer.subarray(start, end)) });
function sink() {
  let data = Buffer.alloc(0);
  const self = { resets: 0, write(chunk, position) { const end = position + chunk.length; if (end > data.length) data = Buffer.concat([data, Buffer.alloc(end - data.length)]); Buffer.from(chunk).copy(data, position); },
    reset() { data = Buffer.alloc(0); self.resets += 1; }, save(name) { const file = path.join(tmp, name); fs.writeFileSync(file, data); return file; } };
  return self;
}
async function run(buffers, name, options = {}) {
  const out = sink();
  const report = await remux({ lib, inputs: buffers.map(input), sink: out, ...options });
  const file = out.save(name);
  return { report, file, out, info: probe(file), errors: decodeErrors(file), boxes: topLevelBoxes(file) };
}

test('a transport stream becomes an MP4 with every frame, its index at the head, and nothing re-encoded', { skip }, async () => {
  const r = await run([joined('hls-ts', /^seg-\d+\.ts$/)], 'ts.mp4', { expectedDuration: 12 });
  assert.deepEqual([r.info.video.codec, r.info.video.packets, r.info.audio.codec, r.info.audio.packets], ['h264', fx.reference.video.packets, 'aac', fx.reference.audio.packets]);
  assert.deepEqual([r.info.video.width, r.info.video.height, r.errors], [320, 180, 0]);
  assert.ok(r.boxes.indexOf('moov') < r.boxes.indexOf('mdat'), `index before media: ${r.boxes}`);
  assert.equal(r.report.layout, 'reserve');
  assert.deepEqual(r.report.tracks.map((track) => [track.type, track.codec, track.packets, track.dropped]), [['video', 'avc', 360, 0], ['audio', 'aac', 564, 0]]);
  assert.deepEqual([r.report.summary.corrections, r.report.summary.durationMatches, r.report.summary.tracksAgree], [{ count: 0, largestSeconds: 0 }, true, true]);
  assert.ok(Math.abs(r.info.seconds - 12) < 0.1);
});

test('separate picture and sound are merged into one MP4', { skip }, async () => {
  const r = await run([joined('hls-split', /^v-\d+\.m4s$/, ['v-init.mp4']), joined('hls-split', /^a-\d+\.m4s$/, ['a-init.mp4'])], 'merged.mp4', { expectedDuration: 12 });
  assert.deepEqual([r.info.video.packets, r.info.audio.packets, r.errors], [fx.reference.video.packets, fx.reference.audio.packets, 0]);
  assert.ok(r.boxes.indexOf('moov') < r.boxes.indexOf('mdat'));
  assert.equal(r.report.summary.tracksAgree, true);
});

test('fragmented MP4 parts become one ordinary MP4; sound alone becomes M4A', { skip }, async () => {
  const flat = await run([joined('hls-fmp4', /^seg-\d+\.m4s$/, ['init.mp4'])], 'flat.mp4');
  assert.deepEqual([flat.info.video.packets, flat.info.audio.packets, flat.errors, flat.boxes.includes('moof')], [360, 564, 0, false]);
  const sound = await run([joined('hls-ts', /^seg-\d+\.ts$/)], 'sound.m4a', { audioOnly: true });
  assert.deepEqual([sound.info.video, sound.info.audio.packets, sound.errors], [null, 564, 0]);
  assert.deepEqual(sound.report.tracks.map((track) => track.type), ['audio']);
});

test('a stream whose parts overlap slightly in time is still converted, and what was left out is counted', { skip }, async () => {
  // Each two-second part starts 30 ms before the previous one ended.
  const parts = [];
  for (let i = 0; i < 6; i += 1) {
    const file = path.join(tmp, `back-${i}.ts`);
    ff(['-ss', String(i * 2), '-t', '2', '-i', path.join(fx.root, 'file/clip.mp4'), '-c', 'copy', '-output_ts_offset', String(i * 2 - i * 0.03), '-muxdelay', '0', '-f', 'mpegts', file]);
    parts.push(fs.readFileSync(file));
  }
  const r = await run([Buffer.concat(parts)], 'back.mp4', { expectedDuration: 12 });
  assert.equal(r.errors, 0);
  assert.equal(r.info.video.packets, 360, 'no picture was lost');
  const audio = r.report.tracks.find((track) => track.type === 'audio');
  assert.ok(audio.dropped > 0 && audio.dropped <= 12, `a packet or two of sound per join, saw ${audio.dropped}`);
  assert.equal(r.info.audio.packets, audio.packets, 'the file holds exactly the packets that were kept');
  assert.deepEqual(r.report.summary.corrections, { count: audio.dropped, largestSeconds: audio.largestBack });
  assert.ok(audio.largestBack > 0.02 && audio.largestBack < 0.04, `about 30 ms, saw ${audio.largestBack}`);
  assert.equal(r.report.summary.durationMatches, true);
});

test('what cannot be put in an MP4 is refused by name, and bytes that are not media are refused as unreadable', { skip }, async () => {
  const old = path.join(tmp, 'old.ts');
  ff(['-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '2', '-c:v', 'mpeg2video', '-c:a', 'mp2', '-f', 'mpegts', old]);
  // The library does not list a track it cannot read. A picture that was promised and is not there must not turn into a sound-only file.
  const refused = await remux({ lib, inputs: [input(fs.readFileSync(old))], sink: sink(), expectVideo: true }).catch((error) => error);
  assert.deepEqual([refused.kind, refused.detail], ['unsupported-codec', 'video: not readable']);
  // Nobody promised a picture, but the stream's own table lists one: still not a sound-only result.
  const unpromised = await remux({ lib, inputs: [input(fs.readFileSync(old))], sink: sink() }).catch((error) => error);
  assert.deepEqual([unpromised.kind, unpromised.detail], ['unsupported-codec', 'video: stream type 2 is not readable']);
  // A stream that really is sound only is converted, and the report says what it was.
  const radio = path.join(tmp, 'radio.ts');
  ff(['-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '2', '-c:a', 'aac', '-f', 'mpegts', radio]);
  const sound = await remux({ lib, inputs: [input(fs.readFileSync(radio))], sink: sink() });
  assert.deepEqual(sound.tracks.map((track) => [track.type, track.codec]), [['audio', 'aac']]);
  const noise = Buffer.alloc(200000);
  for (let i = 0; i < noise.length; i += 1) noise[i] = (i * 2654435761) >>> 24;
  assert.equal((await remux({ lib, inputs: [input(noise)], sink: sink() }).catch((error) => error)).kind, 'unreadable');
  const silent = path.join(tmp, 'silent.ts');
  ff(['-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=25', '-t', '1', '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', '-f', 'mpegts', silent]);
  assert.equal((await remux({ lib, inputs: [input(fs.readFileSync(silent))], sink: sink(), audioOnly: true }).catch((error) => error)).kind, 'no-tracks');
});

test('when the room kept for the index turns out too small, the file is written again in the layout that needs none', { skip }, async () => {
  const r = await run([joined('hls-ts', /^seg-\d+\.ts$/)], 'again.mp4', { estimate: () => 20 });
  assert.equal(r.report.layout, 'fragmented');
  assert.equal(r.out.resets, 1, 'the first attempt was discarded, not patched');
  assert.deepEqual([r.info.video.packets, r.info.audio.packets, r.errors], [360, 564, 0]);
});

test('stopping in the middle stops, and says so', { skip }, async () => {
  const control = new AbortController();
  let seen = 0;
  const error = await remux({ lib, inputs: [input(joined('hls-ts', /^seg-\d+\.ts$/))], sink: sink(), signal: control.signal,
    onProgress: () => { seen += 1; if (seen === 3) control.abort(); } }).catch((caught) => caught);
  assert.equal(error.kind, 'aborted');
  assert.ok(seen >= 3 && seen < 60, `stopped soon after, saw ${seen} progress reports`);
});

test('E24: 324 staged parts, eight of them overlapping the part before, become one MP4 with few parts open and the corrections counted', { skip }, async () => {
  const { createPartsReader } = await import('../../extension/src/app/parts-reader.mjs');
  const dir = path.join(fx.root, 'hls-long');
  const names = fs.readdirSync(dir).filter((name) => /^seg-\d+\.ts$/.test(name)).sort();
  assert.equal(names.length, fx.long.parts);
  const state = { open: 0, most: 0 };
  const reader = createPartsReader({ sizes: names.map((name) => fs.statSync(path.join(dir, name)).size), maxOpen: 6, open: async (index) => {
    const fd = fs.openSync(path.join(dir, names[index]), 'r');
    state.open += 1; state.most = Math.max(state.most, state.open);
    return { read: (target, { at }) => fs.readSync(fd, target, 0, target.length, at), close() { fs.closeSync(fd); state.open -= 1; } };
  } });
  // What the playlist promises: the sum of its parts' lengths (looping the clip adds a little to each round).
  const promised = [...fs.readFileSync(path.join(dir, 'index.m3u8'), 'utf8').matchAll(/#EXTINF:([\d.]+)/g)].reduce((sum, match) => sum + Number(match[1]), 0);
  const out = sink();
  const report = await remux({ lib, inputs: [{ size: reader.size, read: reader.read }], sink: out, expectVideo: true, expectedDuration: promised });
  await reader.close();
  const file = out.save('long.mp4');
  const info = probe(file);
  assert.ok(state.most <= 6 && state.open === 0, `at most six parts open, saw ${state.most}`);
  assert.deepEqual([info.video.packets, decodeErrors(file)], [fx.long.videoPackets, 0]);
  assert.ok(Math.abs(info.seconds - promised) < 0.5 && promised > fx.long.seconds - 1, `length ${info.seconds}, promised ${promised}`);
  const { corrections, durationMatches, tracksAgree } = report.summary;
  assert.ok(corrections.count >= fx.long.overlaps && corrections.count <= fx.long.overlaps * 3, `a packet or two of sound per overlap, saw ${corrections.count}`);
  assert.ok(corrections.largestSeconds > 0.02 && corrections.largestSeconds < 0.04, `about 30 ms, saw ${corrections.largestSeconds}`);
  assert.deepEqual([durationMatches, tracksAgree, report.layout], [true, true, 'reserve']);
});

test('the room kept for the index is bounded by what the input could hold: a file that claims an absurd length is written in the layout that reserves nothing', { skip }, async () => {
  const data = joined('hls-ts', /^seg-\d+\.ts$/);
  const reserved = [];
  // A library whose tracks claim to last three thousand years.
  const lying = { ...lib, Input: class extends lib.Input {
    async getPrimaryVideoTrack() { const track = await super.getPrimaryVideoTrack(); track.computeDuration = async () => 1e11; return track; }
  }, Mp4OutputFormat: class extends lib.Mp4OutputFormat { constructor(options) { super(options); reserved.push(options.fastStart); } } };
  const out = sink();
  const report = await remux({ lib: lying, inputs: [input(data)], sink: out });
  assert.deepEqual([report.layout, reserved, out.resets], ['fragmented', ['reserve', 'fragmented'], 1]);
  const info = probe(out.save('bounded.mp4'));
  assert.deepEqual([info.video.packets, info.audio.packets], [360, 564]);
  assert.ok(info.bytes < data.length * 1.2, 'no space was set aside for packets that cannot exist');
});
