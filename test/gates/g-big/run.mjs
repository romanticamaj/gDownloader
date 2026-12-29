// G-big / E18: does the product itself — the extension's own engine, staging, converter and
// Downloads backend, loaded unpacked in Chromium — carry a 2 GB+ stream to a saved MP4, and does
// memory stay flat as the stream gets longer?
//
//   node test/gates/g-big/run.mjs [--hours 1,2,4] [--decode] [--directory-code] [--keep]
//
// Needs ffmpeg/ffprobe, Playwright's Chromium and about 15 GB of free space for the default lengths.
// Everything is synthetic and lives under GD_GATE_DIR (default: <os tmp>/gdownloader-gates/g-big).
// Not part of CI.
//
// What passes was decided before the first run:
//  - every length: the job completes; the file Chrome saved has the byte count of the receipt; its
//    index is at the head; duration within 0.5 s of the source; every video frame; audio present;
//    with --decode, a full decode without errors;
//  - the longest saved file is larger than 2^31 bytes;
//  - the largest renderer's peak resident size stays under 1,536 MB at every length, and from the
//    shortest to the longest length grows by less than a quarter of the bytes the input grew by.
//
// --directory-code additionally pushes a 2.5 GiB file through the chosen-folder writer into the
// browser's private file system. That shows how the writer behaves at size; it is NOT a save into
// a folder a user chose and does not pass G-dir or the chosen-folder half of this gate.
import { execFile, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BENCH, MOCK_HOSTS, launchExtension, patched } from '../../e2e/helpers/extension.mjs';
import { startSite } from '../../helpers/mock-site.mjs';

export const CRITERIA = { minLargestBytes: 2 ** 31, maxPeakRendererMB: 1536, maxGrowthShareOfInput: 0.25 };

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const lengths = option('--hours', '1,2,4').split(',').map(Number).filter((n) => n > 0).sort((a, b) => a - b);
const work = process.env.GD_GATE_DIR || path.join(os.tmpdir(), 'gdownloader-gates', 'g-big');
const data = path.join(work, 'data');
fs.mkdirSync(data, { recursive: true });

const ff = (bin, list) => execFileSync(bin, list, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26 });
const note = (text) => console.error(`[g-big] ${text}`);

function fixture(hours) {
  const clip = path.join(data, 'clip.ts');
  if (!fs.existsSync(clip)) {
    note('making the 10-minute clip');
    ff('ffmpeg', ['-nostdin', '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30,noise=alls=12:allf=t',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '600',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '1500k', '-maxrate', '1500k', '-bufsize', '3000k',
      '-g', '60', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-f', 'mpegts', clip]);
  }
  const dir = path.join(data, `hls-${hours}h`);
  const list = path.join(dir, 'index.m3u8');
  const loops = Math.max(1, Math.round(hours * 6));
  if (!fs.existsSync(list)) {
    note(`cutting ${hours} h into parts`);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true });
    ff('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-stream_loop', String(loops - 1), '-i', clip, '-c', 'copy',
      '-f', 'hls', '-hls_time', '6', '-hls_list_size', '0', '-hls_segment_filename', path.join(dir, 'seg-%05d.ts'), list]);
  }
  const clipFrames = Number(ff('ffprobe', ['-v', 'error', '-count_packets', '-select_streams', 'v:0', '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', clip]).trim().split(/\s|,/)[0]);
  const text = fs.readFileSync(list, 'utf8');
  const parts = fs.readdirSync(dir).filter((name) => name.endsWith('.ts'));
  return { dir, parts: parts.length, bytes: parts.reduce((sum, name) => sum + fs.statSync(path.join(dir, name)).size, 0),
    seconds: [...text.matchAll(/#EXTINF:([\d.]+)/g)].reduce((sum, match) => sum + Number(match[1]), 0), frames: clipFrames * loops };
}

function probe(file) {
  const info = JSON.parse(ff('ffprobe', ['-v', 'error', '-show_entries', 'format=duration,size:stream=codec_type,codec_name,nb_frames', '-of', 'json', file]));
  const boxes = [];
  const handle = fs.openSync(file, 'r');
  const header = Buffer.alloc(16);
  for (let offset = 0; boxes.length < 4; ) {
    if (fs.readSync(handle, header, 0, 16, offset) < 8) break;
    let size = header.readUInt32BE(0);
    if (size === 1) size = Number(header.readBigUInt64BE(8));
    boxes.push(header.toString('latin1', 4, 8));
    if (size < 8) break;
    offset += size;
  }
  fs.closeSync(handle);
  return { seconds: Number(info.format.duration), bytes: fs.statSync(file).size, boxes,
    streams: info.streams.map((s) => ({ type: s.codec_type, codec: s.codec_name, frames: Number(s.nb_frames) || null })) };
}

const sha256 = (file) => new Promise((resolve, reject) => {
  const hash = crypto.createHash('sha256');
  fs.createReadStream(file).on('data', (chunk) => hash.update(chunk)).on('end', () => resolve(hash.digest('hex'))).on('error', reject);
});
const decodeErrors = (file) => new Promise((resolve) => {
  // Not execFileSync: a multi-minute decode must not block the loop that samples memory and talks to the browser.
  execFile('ffmpeg', ['-nostdin', '-v', 'error', '-i', file, '-f', 'null', '-'], { maxBuffer: 1 << 26 },
    (error, stdout, stderr) => resolve((error ? 1 : 0) + stderr.trim().split('\n').filter(Boolean).length));
});

// Peak resident size, in kB, of the largest process of each kind that belongs to this profile.
function sampler(profile) {
  const peak = {};
  const read = () => {
    let lines = [];
    try { lines = execFileSync('ps', ['-axo', 'rss=,command='], { maxBuffer: 1 << 26 }).toString().split('\n'); } catch { return; }
    for (const line of lines) {
      if (!line.includes(profile)) continue;
      const kind = /--type=([\w-]+)/.exec(line)?.[1] ?? 'browser';
      const label = kind === 'utility' ? `utility:${/--utility-sub-type=([\w.]+)/.exec(line)?.[1]?.split('.').pop() ?? 'other'}` : kind;
      peak[label] = Math.max(peak[label] ?? 0, Number(line.trim().split(/\s+/)[0]));
    }
  };
  const timer = setInterval(read, 500);
  return { stop() { clearInterval(timer); read(); return Object.fromEntries(Object.entries(peak).map(([label, kb]) => [label, Math.round(kb / 1024)])); } };
}

const TERMINAL = ['completed', 'failed', 'waiting', 'canceled'];

async function runLength(hours, site, copy) {
  const source = fixture(hours);
  const profile = path.join(work, `profile-${hours}h`);
  const saved = path.join(work, `saved-${hours}h`);
  for (const dir of [profile, saved]) fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(saved, { recursive: true });
  const mount = site.mount(`big${hours}`, source.dir);
  site.page(`watch${hours}`, '<h1>Watch</h1>');
  const result = { hours, source: { parts: source.parts, bytes: source.bytes, seconds: Number(source.seconds.toFixed(3)), frames: source.frames } };
  const ext = await launchExtension({ profile, dir: copy, saveTo: saved });
  const memory = sampler(profile);
  try {
    const app = await ext.open('app.html');
    const crashed = [];
    app.on('crash', () => crashed.push('the downloads page crashed'));
    const bench = await ext.open(BENCH);
    const page = site.url(`/p/watch${hours}`);
    const began = Date.now();
    const answer = await bench.evaluate((request) => chrome.runtime.sendMessage({ type: 'job-enqueue', request }),
      { title: `Gate ${hours} h`, pageUrl: page, videoKey: `gate-${hours}`, destination: { backend: 'downloads', folder: '' }, details: { container: { value: 'mp4', from: 'manifest' } },
        candidate: { url: mount.url('index.m3u8'), kind: 'hls', evidence: 'observed', frameUrl: page } });
    if (!answer?.ok) throw new Error(`the engine did not take the job: ${JSON.stringify(answer)}`);
    const id = answer.job.id;
    const seen = {};
    let job = null;
    for (;;) {
      job = await bench.evaluate(async (key) => (await chrome.storage.local.get(key))[key] ?? null, `job:${id}`);
      if (job && seen[job.state] === undefined) { seen[job.state] = Number(((Date.now() - began) / 1000).toFixed(1)); note(`${hours} h: ${job.state} at ${seen[job.state]} s`); }
      if (job && TERMINAL.includes(job.state)) break;
      if (crashed.length) throw new Error(crashed[0]);
      if (Date.now() - began > 45 * 60 * 1000) throw new Error('Timed out after 45 minutes');
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    result.secondsToState = seen;
    result.job = { state: job.state, reason: job.reason ?? null, detail: job.detail ?? null };
    result.requests = site.requestsFor(new RegExp(`^/m/big${hours}/seg-`)).length;
    result.problems = ext.problems.slice(0, 10);
    if (job.state !== 'completed') throw new Error(`the job ended as ${job.state} ${job.reason ?? ''} ${job.detail ?? ''}`.trim());
    result.peakMB = memory.stop();
    const file = path.join(saved, job.receipt.name);
    const check = probe(file);
    const video = check.streams.find((stream) => stream.type === 'video');
    result.saved = { name: job.receipt.name, receiptBytes: job.receipt.bytes, ...check, sha256: await sha256(file),
      bytesEqual: job.receipt.bytes === check.bytes,
      indexAtHead: check.boxes.indexOf('moov') >= 0 && check.boxes.indexOf('moov') < check.boxes.indexOf('mdat'),
      durationMatches: Math.abs(check.seconds - source.seconds) < 0.5,
      framesMatch: video?.frames === source.frames,
      hasAudio: check.streams.some((stream) => stream.type === 'audio'),
      assembly: job.receipt.assembly?.summary ?? null };
    if (flag('--decode')) { note(`${hours} h: decoding the saved file`); result.saved.decodeErrors = await decodeErrors(file); }
    result.pass = result.saved.bytesEqual && result.saved.indexAtHead && result.saved.durationMatches && result.saved.framesMatch
      && result.saved.hasAudio && (result.saved.decodeErrors ?? 0) === 0 && result.problems.length === 0;
  } catch (error) {
    result.peakMB ??= memory.stop();
    result.pass = false;
    result.error = String(error.message).split('\n')[0];
  } finally {
    await ext.close().catch(() => {});
    if (!flag('--keep')) for (const dir of [profile, saved]) fs.rmSync(dir, { recursive: true, force: true });
  }
  note(`${result.pass ? 'PASS' : 'FAIL'} ${hours} h${result.error ? `: ${result.error}` : ''}`);
  return result;
}

// The chosen-folder writer at size, into the browser's private file system. Not a chosen folder.
async function directoryCode(copy) {
  const profile = path.join(work, 'profile-directory');
  fs.rmSync(profile, { recursive: true, force: true });
  const ext = await launchExtension({ profile, dir: copy });
  const memory = sampler(profile);
  const result = { what: 'the chosen-folder writer, writing into the browser\'s private file system', standsFor: 'the writer\'s behaviour at size only; not a save into a folder a user chose' };
  try {
    const app = await ext.open('app.html');
    Object.assign(result, await app.evaluate(async (pieces) => {
      const { directoryBackend } = await import('/src/app/destinations.mjs');
      const root = await navigator.storage.getDirectory();
      const PIECE = 16 * 1024 * 1024;
      const source = await root.getFileHandle('gate-source.bin', { create: true });
      const writer = await source.createWritable();
      const piece = new Uint8Array(PIECE);
      for (let index = 0; index < PIECE; index += 1) piece[index] = (index * 31 + (index >> 11)) & 255;
      for (let n = 0; n < pieces; n += 1) { new DataView(piece.buffer).setUint32(0, n); await writer.write(piece); }
      await writer.close();
      const blob = await source.getFile();
      const dir = await root.getDirectoryHandle('stand-in', { create: true });
      const backend = directoryBackend({ handles: { get: async () => dir } });
      const began = performance.now();
      const receipt = await backend.deliver({ job: { id: 'big1', fileName: 'Big.mp4', destination: { backend: 'directory', ref: 'r' } },
        artifact: { blob, bytes: blob.size, container: 'mp4', report: {} }, stage: null, signal: new AbortController().signal });
      const seconds = (performance.now() - began) / 1000;
      const written = await (await dir.getFileHandle(receipt.name)).getFile();
      // Sixty-four windows of 1 MiB spread over the file, each compared with the source.
      let same = written.size === blob.size;
      for (let n = 0; same && n < 64; n += 1) {
        const at = Math.floor((blob.size - 1048576) * (n / 63));
        const [a, b] = await Promise.all([blob.slice(at, at + 1048576).arrayBuffer(), written.slice(at, at + 1048576).arrayBuffer()]);
        const [x, y] = [new Uint8Array(a), new Uint8Array(b)];
        for (let index = 0; index < x.length; index += 1) if (x[index] !== y[index]) { same = false; break; }
      }
      const names = [];
      for await (const [name] of dir.entries()) names.push(name);
      return { bytes: blob.size, writtenBytes: written.size, receiptBytes: receipt.bytes, name: receipt.name, seconds: Number(seconds.toFixed(1)), sampledWindowsEqual: same, entries: names };
    }, 160));
    result.peakMB = memory.stop();
    result.consistent = result.bytes === result.writtenBytes && result.receiptBytes === result.bytes && result.sampledWindowsEqual && result.entries.length === 1
      && result.bytes > CRITERIA.minLargestBytes && (result.peakMB.renderer ?? 0) < CRITERIA.maxPeakRendererMB;
  } catch (error) {
    result.peakMB ??= memory.stop();
    result.consistent = false;
    result.error = String(error.message).split('\n')[0];
  } finally {
    await ext.close().catch(() => {});
    fs.rmSync(profile, { recursive: true, force: true });
  }
  note(`${result.consistent ? 'consistent' : 'NOT consistent'}: chosen-folder writer at size${result.error ? `: ${result.error}` : ''}`);
  return result;
}

const site = await startSite();
const copy = patched({ hosts: MOCK_HOSTS, add: ['downloads'] });
const report = { gate: 'G-big', os: `${os.type()} ${os.release()} ${os.arch()}`, criteria: CRITERIA, decoded: flag('--decode'), runs: [] };
try {
  for (const hours of lengths) report.runs.push(await runLength(hours, site, copy));
  if (flag('--directory-code')) report.directoryCode = await directoryCode(copy);
} finally {
  await site.close();
  fs.rmSync(copy, { recursive: true, force: true });
}

const done = report.runs.filter((run) => run.saved);
const [first, last] = [done[0], done[done.length - 1]];
report.memory = done.length >= 2 ? {
  shortestPeakRendererMB: first.peakMB.renderer, longestPeakRendererMB: last.peakMB.renderer,
  inputGrewMB: Math.round((last.source.bytes - first.source.bytes) / 1048576),
  peakGrewMB: last.peakMB.renderer - first.peakMB.renderer,
} : null;
report.checks = {
  everyLengthPasses: report.runs.length > 0 && report.runs.every((run) => run.pass),
  largestOver2GiB: Boolean(last) && last.saved.bytes > CRITERIA.minLargestBytes,
  peakUnderLimit: done.length > 0 && done.every((run) => run.peakMB.renderer < CRITERIA.maxPeakRendererMB),
  memoryDoesNotFollowLength: report.memory ? report.memory.peakGrewMB < report.memory.inputGrewMB * CRITERIA.maxGrowthShareOfInput : null,
};
report.pass = report.checks.everyLengthPasses && report.checks.largestOver2GiB && report.checks.peakUnderLimit && report.checks.memoryDoesNotFollowLength === true;
fs.writeFileSync(path.join(work, 'report.json'), JSON.stringify(report, null, 2));
console.log(JSON.stringify(report, null, 2));
process.exit(report.pass ? 0 : 1);
