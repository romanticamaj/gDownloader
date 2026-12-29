// Putting the file together in Chromium (task 3.4, G-mux in the product path): the real
// engine, stage, assembler and worker. Saving is task 3.5; here the finished file leaves
// the browser as an ordinary page download so that FFmpeg can check it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decodeErrors, hasFfmpeg, mediaFixtures, probe, topLevelBoxes } from '../helpers/media-fixtures.mjs';
import { startSite } from '../helpers/mock-site.mjs';
import { BENCH, MOCK_HOSTS, eventually, launchExtension } from './helpers/extension.mjs';

const skip = hasFfmpeg() ? false : 'needs ffmpeg and ffprobe';
const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const ENDED = (job) => ['completed', 'failed', 'waiting'].includes(job.state);

async function world() {
  const fx = mediaFixtures();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdl-assemble-'));
  const site = await startSite();
  site.page('watch', '<h1>Watch</h1>');
  const mounts = Object.fromEntries(['file', 'hls-ts', 'hls-fmp4', 'hls-split', 'hls-range', 'hls-long', 'dash-number', 'dash-timeline', 'dash-single', 'other'].map((name) => [name, site.mount(name, path.join(fx.root, name))]));
  const ext = await launchExtension({ hosts: MOCK_HOSTS });
  const app = await ext.open(BENCH);
  const waiting = new Map();
  const saved = (name) => { if (!waiting.has(name)) { let done; const promise = new Promise((resolve) => { done = resolve; }); waiting.set(name, { promise, done }); } return waiting.get(name); };
  app.on('download', async (download) => { const name = download.suggestedFilename(); await download.saveAs(path.join(dir, name)); saved(name).done(); });
  await app.exposeFunction('gdSaved', (name) => saved(name).promise);
  await app.evaluate(async () => {
    const { createEngine } = await import('/src/app/engine.mjs');
    const { createAssembler } = await import('/src/app/assemble.mjs');
    const { openJobStore } = await import('/src/app/job-store.mjs');
    const jobs = await openJobStore(chrome.storage.local);
    const root = await navigator.storage.getDirectory();
    const progress = {};
    const assemble = createAssembler({ spawn: () => new Worker('/src/app/assemble-worker.mjs', { type: 'module' }), onProgress: (id, value) => { (progress[id] ??= []).push(value); } });
    const deliver = async ({ job, artifact }) => {
      const url = URL.createObjectURL(artifact.blob);
      const link = Object.assign(document.createElement('a'), { href: url, download: job.fileName });
      document.body.append(link);
      link.click();
      link.remove();
      await window.gdSaved(job.fileName);
      URL.revokeObjectURL(url);
      return { backend: 'test', name: job.fileName, bytes: artifact.bytes, container: artifact.container, type: artifact.blob.type, assembly: artifact.report };
    };
    const engine = createEngine({ jobs, root, backends: ['test'], assemble, deliver, limits: { rangeBytes: 100000 }, contextsFor: () => [{ name: 'extension', fetch: (url, init) => fetch(url, init) }] });
    window.gd = { jobs, engine, root, assemble, progress };
    await engine.start();
  });
  const self = {
    fx, dir, site, mounts, ext, app,
    async download(tag, url, candidate = {}) {
      await app.evaluate(async ([t, u, c, page]) => window.gd.engine.enqueue({ title: t, pageUrl: page, videoKey: t, destination: { backend: 'test' }, details: { height: { value: 180 } },
        candidate: { url: u, kind: 'hls', evidence: 'observed', frameUrl: page, ...c } }), [tag, url, candidate, site.url('/p/watch')]);
      const job = await eventually(() => app.evaluate((t) => window.gd.jobs.list().find((item) => item.videoKey === t), tag), ENDED, 60000);
      return { job, file: path.join(dir, job.fileName) };
    },
    async close() { await ext.close(); await site.close(); fs.rmSync(dir, { recursive: true, force: true }); },
  };
  return self;
}
const checked = (file) => ({ info: probe(file), errors: decodeErrors(file), boxes: topLevelBoxes(file) });
const indexFirst = (boxes) => boxes.includes('moov') && boxes.indexOf('moov') < boxes.indexOf('mdat') && !boxes.includes('moof');

test('every kind of stream ends as one MP4 with all its frames and its index at the head; a plain file arrives byte for byte', { skip }, async () => {
  const w = await world();
  try {
    const ref = w.fx.reference;
    for (const [tag, url, candidate, sound = ref.audio.packets] of [
      ['ts', w.mounts['hls-ts'].url('index.m3u8'), {}],
      ['fmp4', w.mounts['hls-fmp4'].url('index.m3u8'), {}],
      ['split', w.mounts['hls-split'].url('master.m3u8'), {}],
      // FFmpeg's manifest promises 12.0 s in two-second parts, which is six; its seventh sound part (one packet, 21 ms) is addressed by nothing.
      ['dash', w.mounts['dash-number'].url('manifest.mpd'), { kind: 'dash' }, ref.audio.packets - 1],
      ['range', w.mounts['hls-range'].url('index.m3u8'), {}],
      // A timeline names every part, the short last one included.
      ['dash-timeline', w.mounts['dash-timeline'].url('manifest.mpd'), { kind: 'dash' }],
      ['dash-single', w.mounts['dash-single'].url('manifest.mpd'), { kind: 'dash' }],
    ]) {
      const { job, file } = await w.download(tag, url, candidate);
      assert.equal(job.state, 'completed', `${tag}: ${job.state} ${job.reason ?? ''} ${job.detail ?? ''}`);
      const { info, errors, boxes } = checked(file);
      assert.deepEqual([info.video.codec, info.video.packets, info.audio.codec, info.audio.packets, errors], ['h264', ref.video.packets, 'aac', sound, 0], tag);
      assert.ok(indexFirst(boxes), `${tag}: ${boxes}`);
      assert.ok(Math.abs(info.seconds - 12) < 0.1, `${tag}: ${info.seconds}`);
      assert.deepEqual([job.receipt.container, job.receipt.type, job.receipt.bytes, job.receipt.assembly.action, job.receipt.assembly.layout], ['mp4', 'video/mp4', info.bytes, 'remux', 'reserve'], tag);
      assert.deepEqual([job.receipt.assembly.summary.corrections.count, job.receipt.assembly.summary.durationMatches, job.receipt.assembly.summary.tracksAgree], [0, true, true], tag);
    }
    const plain = await w.download('plain', w.mounts.file.url('clip.mp4'), { kind: 'file' });
    assert.equal(plain.job.state, 'completed');
    assert.equal(sha(plain.file), sha(path.join(w.fx.root, 'file/clip.mp4')), 'fetched in five ranges and joined without touching a byte');
    assert.deepEqual([plain.job.totals.units, plain.job.receipt.assembly.action, plain.job.receipt.type], [5, 'join', 'video/mp4']);
    assert.deepEqual(w.ext.problems, []);
  } finally { await w.close(); }
});

test('a playlist that addresses byte ranges, from a server that sends the whole file instead: refused by name, nothing saved, and the file is not fetched over and over', { skip }, async () => {
  const w = await world();
  try {
    const whole = w.site.mount('whole', path.join(w.fx.root, 'hls-range'), { range: false });
    const { job } = await w.download('norange', whole.url('index.m3u8'));
    assert.deepEqual([job.state, job.reason, job.detail], ['failed', 'invalid-response', 'range-ignored']);
    assert.deepEqual(fs.readdirSync(w.dir), [], 'no file was saved');
    const media = w.site.requestsFor(/^\/m\/whole\//).filter((entry) => entry.method === 'GET' && !/\.m3u8$/.test(entry.path));
    assert.ok(media.length >= 1 && media.length <= 3, `the whole file was asked for ${media.length} time(s), once per part in flight at most`);
    assert.deepEqual(w.ext.problems, []);
  } finally { await w.close(); }
});

test('sound alone is saved as M4A; a stream whose codecs an MP4 cannot hold fails with that reason and saves nothing', { skip }, async () => {
  const w = await world();
  try {
    const sound = await w.download('sound', w.mounts['hls-ts'].url('index.m3u8'), { audioOnly: true });
    assert.equal(sound.job.state, 'completed');
    assert.equal(path.extname(sound.file), '.m4a');
    const { info, errors } = checked(sound.file);
    assert.deepEqual([info.video, info.audio.codec, info.audio.packets, errors, sound.job.receipt.type], [null, 'aac', w.fx.reference.audio.packets, 0, 'audio/mp4']);

    const old = await w.download('old', w.mounts.other.url('old.m3u8'));
    assert.deepEqual([old.job.state, old.job.reason, old.job.detail], ['failed', 'assembly', 'unsupported-codec']);
    assert.equal(fs.existsSync(old.file), false, 'no file was produced, and in particular no sound-only file passed off as the video');
    assert.equal(await w.app.evaluate(async (id) => { const { openStage } = await import('/src/app/stage-store.mjs'); return (await (await openStage(window.gd.root, id)).reconcile()).kept; }, old.job.id), 2, 'the downloaded parts are kept');
  } finally { await w.close(); }
});

test('E24 in the browser: 324 parts with eight small overlaps become one MP4; stopping midway leaves nothing locked', { skip }, async () => {
  const w = await world();
  try {
    const { job, file } = await w.download('long', w.mounts['hls-long'].url('index.m3u8'));
    assert.equal(job.state, 'completed', `${job.state} ${job.reason ?? ''} ${job.detail ?? ''}`);
    const { info, errors, boxes } = checked(file);
    const { summary, tracks } = job.receipt.assembly;
    assert.deepEqual([job.totals.units, info.video.packets, errors, indexFirst(boxes)], [w.fx.long.parts, w.fx.long.videoPackets, 0, true]);
    assert.ok(summary.corrections.count >= w.fx.long.overlaps && summary.corrections.count <= w.fx.long.overlaps * 3, `corrections ${summary.corrections.count}`);
    assert.ok(summary.corrections.largestSeconds > 0.02 && summary.corrections.largestSeconds < 0.04, `largest ${summary.corrections.largestSeconds}`);
    assert.deepEqual([summary.durationMatches, summary.tracksAgree, tracks.find((track) => track.type === 'video').dropped], [true, true, 0]);
    assert.ok(Math.abs(info.seconds - summary.duration) < 0.5, `${info.seconds} against ${summary.duration}`);
    assert.ok((await w.app.evaluate((id) => window.gd.progress[id]?.length ?? 0, job.id)) >= 1, 'progress was reported while converting');

    // Stage the same parts again without the engine finishing, stop the worker in the middle, and convert again.
    const again = await w.app.evaluate(async (url) => {
      const { openStage } = await import('/src/app/stage-store.mjs');
      const stage = await openStage(window.gd.root, 'manual');
      await stage.begin({ epoch: 1, planKey: 'manual' });
      const names = [...(await (await fetch(url)).text()).matchAll(/^seg-\d+\.ts$/gm)].map((match) => match[0]).slice(0, 120);
      for (const [unit, name] of names.entries()) await stage.write({ track: 0, unit, epoch: 1 }, (await fetch(new URL(name, url))).body);
      const layout = { type: 'hls', duration: 240, tracks: [{ kind: 'muxed', container: 'ts', units: names.length, init: false, whole: false, info: {} }] };
      const job = { id: 'manual', candidate: {}, details: { height: 180 } };
      const control = new AbortController();
      const first = window.gd.assemble({ job, layout, stage, signal: control.signal }).catch((error) => error.kind);
      await new Promise((resolve) => setTimeout(resolve, 30));
      control.abort();
      const stopped = await first;
      const second = await window.gd.assemble({ job, layout, stage });
      return { stopped, bytes: second.bytes, packets: second.report.tracks.find((track) => track.type === 'video').packets };
    }, w.mounts['hls-long'].url('index.m3u8'));
    assert.deepEqual([again.stopped, again.packets], ['aborted', 120 * 60]);
    assert.ok(again.bytes > 1000000);
    assert.deepEqual(w.ext.problems, []);
  } finally { await w.close(); }
});
