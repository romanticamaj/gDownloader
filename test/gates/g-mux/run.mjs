// G-mux: can an extension page turn staged MPEG-TS (and separate fMP4 tracks)
// into MP4 without re-encoding, at multi-gigabyte sizes, and save the result?
//
//   node test/gates/g-mux/run.mjs [--hours 4] [--decode] [--keep]
//
// Needs ffmpeg/ffprobe and Playwright's Chromium. Everything is synthetic and
// lives under GD_GATE_DIR (default: <os tmp>/gdownloader-gates/g-mux).
import { execFile, execFileSync, execSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name, fallback) => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const hours = Number(option('--hours', '4'));
const work = process.env.GD_GATE_DIR || path.join(os.tmpdir(), 'gdownloader-gates', 'g-mux');
const data = path.join(work, 'data');
fs.mkdirSync(data, { recursive: true });

const ff = (bin, list) => execFileSync(bin, list, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26 });

function fixtures() {
  const clip = path.join(data, 'clip.ts');
  const ts = path.join(data, `source-${hours}h.ts`);
  const video = path.join(data, `video-${hours}h.mp4`);
  const audio = path.join(data, `audio-${hours}h.mp4`);
  if (!fs.existsSync(clip)) {
    ff('ffmpeg', ['-nostdin', '-v', 'error', '-y',
      '-f', 'lavfi', '-i', 'testsrc2=size=1280x720:rate=30,noise=alls=12:allf=t',
      '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '600',
      '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '1500k', '-maxrate', '1500k', '-bufsize', '3000k',
      '-g', '60', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '128k', '-f', 'mpegts', clip]);
  }
  const loops = Math.max(0, Math.round(hours * 6) - 1);
  if (!fs.existsSync(ts)) ff('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-stream_loop', String(loops), '-i', clip, '-c', 'copy', '-f', 'mpegts', ts]);
  // delay_moov: the AAC configuration only exists after the first ADTS packet is converted.
  const frag = ['-movflags', '+frag_keyframe+delay_moov+default_base_moof', '-f', 'mp4'];
  if (!fs.existsSync(video)) ff('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-i', ts, '-an', '-c', 'copy', ...frag, video]);
  if (!fs.existsSync(audio)) ff('ffmpeg', ['-nostdin', '-v', 'error', '-y', '-i', ts, '-vn', '-c', 'copy', '-bsf:a', 'aac_adtstoasc', ...frag, audio]);
  return { ts, video, audio };
}

function serve(files) {
  const server = http.createServer((request, response) => {
    response.setHeader('Access-Control-Allow-Origin', '*');
    response.setHeader('Access-Control-Allow-Headers', 'Range');
    if (request.method === 'OPTIONS') return response.end();
    const file = files[request.url.slice(1)];
    const match = /bytes=(\d+)-(\d+)/.exec(request.headers.range || '');
    if (!file || !match) { response.statusCode = 400; return response.end(); }
    const size = fs.statSync(file).size;
    const start = Number(match[1]);
    const end = Math.min(Number(match[2]), size - 1);
    response.writeHead(206, { 'Content-Range': `bytes ${start}-${end}/${size}`, 'Content-Length': end - start + 1 });
    fs.createReadStream(file, { start, end }).pipe(response);
  });
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server)));
}

function probe(file) {
  const info = JSON.parse(ff('ffprobe', ['-v', 'error', '-show_entries',
    'format=duration,size:stream=codec_type,codec_name,nb_frames,width,height', '-of', 'json', file]));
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
  return {
    seconds: Number(info.format.duration), bytes: Number(info.format.size), boxes,
    streams: info.streams.map((s) => ({ type: s.codec_type, codec: s.codec_name, frames: Number(s.nb_frames) || null })),
  };
}

const sourceFrames = (file) => Number(ff('ffprobe', ['-v', 'error', '-count_packets', '-select_streams', 'v:0',
  '-show_entries', 'stream=nb_read_packets', '-of', 'csv=p=0', file]).trim().split(/\s|,/)[0]);

const files = fixtures();
const sizes = Object.fromEntries(Object.entries(files).map(([key, file]) => [key, fs.statSync(file).size]));
const expected = { seconds: Number(ff('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', files.ts]).trim()), frames: sourceFrames(files.ts) };

const extension = path.join(work, 'extension');
fs.rmSync(extension, { recursive: true, force: true });
fs.cpSync(path.join(here, 'page'), extension, { recursive: true });
fs.copyFileSync(path.join(repo, 'extension/vendor/mediabunny/mediabunny.min.mjs'), path.join(extension, 'mediabunny.min.mjs'));

const profile = path.join(work, 'profile');
const downloads = path.join(work, 'downloads');
const saved = path.join(work, 'saved');
for (const dir of [profile, downloads, saved]) fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(saved);

const server = await serve(files);
const origin = `http://127.0.0.1:${server.address().port}`;
const context = await chromium.launchPersistentContext(profile, {
  channel: 'chromium', headless: !flag('--headed'), acceptDownloads: true, downloadsPath: downloads,
  args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
});
const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
const page = await context.newPage();
const errors = [];
page.on('pageerror', (error) => errors.push(error.message));
page.on('crash', () => errors.push('page crashed'));
page.on('console', (message) => { if (flag('--verbose')) console.error('[page]', message.text()); });
await page.goto(`chrome-extension://${new URL(worker.url()).host}/gate.html`);
await page.waitForFunction(() => window.gate);

const rss = () => {
  let renderer = 0;
  for (const line of execSync('ps -axo rss=,command=').toString().split('\n')) {
    if (line.includes(profile) && line.includes('--type=renderer')) renderer = Math.max(renderer, Number(line.trim().split(/\s+/)[0]));
  }
  return renderer;
};

const report = {
  gate: 'G-mux', browser: await page.evaluate(() => navigator.userAgent), os: `${os.type()} ${os.release()} ${os.arch()}`,
  source: { ...expected, bytes: sizes }, quota: await page.evaluate(() => gate.estimate()), stage: [], cases: [], errors,
};

const staged = {};
for (const key of Object.keys(files)) {
  staged[key] = await page.evaluate(([name, url, size]) => gate.stage(name, url, size), [key, `${origin}/${key}`, sizes[key]]);
  report.stage.push(staged[key]);
}

const cases = [
  { id: 'ts-to-mp4-reserve', inputs: ['ts'], fastStart: 'reserve', out: 'ts-reserve.mp4', save: true, video: true },
  { id: 'ts-to-mp4-moov-last', inputs: ['ts'], fastStart: false, out: 'ts-last.mp4', video: true },
  { id: 'ts-to-mp4-fragmented', inputs: ['ts'], fastStart: 'fragmented', out: 'ts-frag.mp4', video: true },
  { id: 'separate-tracks-to-mp4', inputs: ['video', 'audio'], fastStart: 'reserve', out: 'merged.mp4', save: true, video: true },
  { id: 'audio-only-m4a', inputs: ['ts'], fastStart: 'reserve', out: 'audio.m4a', audioOnly: true, save: true, video: false },
];

for (const item of cases) {
  let peak = 0;
  const timer = setInterval(() => { peak = Math.max(peak, rss()); }, 500);
  const result = { id: item.id };
  try {
    const job = { inputs: item.inputs.map((key) => ({ name: key, size: sizes[key] })),
      out: item.out, fastStart: item.fastStart, audioOnly: Boolean(item.audioOnly) };
    Object.assign(result, await Promise.race([
      page.evaluate((value) => gate.run(value), job),
      new Promise((_, reject) => setTimeout(() => reject(new Error('Timed out after 15 minutes')), 15 * 60 * 1000)),
    ]));
    result.peakRendererRssMB = Math.round(peak / 1024);
    if (item.save) {
      const receipt = await page.evaluate((name) => gate.save(name), item.out);
      const kept = path.join(saved, item.out);
      fs.copyFileSync(receipt.file, kept);
      const check = probe(kept);
      const video = check.streams.find((s) => s.type === 'video');
      result.saved = {
        ...check, savedBytes: receipt.bytes, saveSeconds: receipt.seconds,
        indexAtHead: check.boxes.indexOf('moov') >= 0 && check.boxes.indexOf('moov') < check.boxes.indexOf('mdat'),
        durationMatches: Math.abs(check.seconds - expected.seconds) < 0.5,
        framesMatch: item.video ? video?.frames === expected.frames : !video,
        hasAudio: check.streams.some((s) => s.type === 'audio'),
      };
      if (flag('--decode')) {
        // Not execFileSync: a multi-minute decode must not block the event loop that talks to the browser.
        result.saved.decodeErrors = await new Promise((resolve) => {
          execFile('ffmpeg', ['-nostdin', '-v', 'error', '-i', kept, '-f', 'null', '-'], { maxBuffer: 1 << 26 },
            (error, stdout, stderr) => resolve((error ? 1 : 0) + stderr.trim().split('\n').filter(Boolean).length));
        });
      }
      result.pass = receipt.bytes === check.bytes && result.saved.indexAtHead && result.saved.durationMatches
        && result.saved.framesMatch && result.saved.hasAudio && (result.saved.decodeErrors ?? 0) === 0;
    } else {
      result.pass = result.bytes > 0;
    }
  } catch (error) {
    result.pass = false;
    result.error = error.message.split('\n')[0];
  }
  clearInterval(timer);
  report.cases.push(result);
  console.error(`${result.pass ? 'PASS' : 'FAIL'} ${item.id} ${result.seconds?.toFixed(1) ?? '-'}s`);
}

await context.close();
server.close();
if (!flag('--keep')) for (const dir of [profile, downloads, saved, extension]) fs.rmSync(dir, { recursive: true, force: true });
report.pass = report.cases.every((item) => item.pass) && errors.length === 0;
console.log(JSON.stringify(report, null, 2));
process.exit(report.pass ? 0 : 1);
