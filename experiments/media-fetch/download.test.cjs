const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawnSync } = require('node:child_process');
const { downloadTrack, downloadFile, resolve, mux } = require('./download.js');

async function server(t, handler) {
  const s = http.createServer(handler);
  await new Promise(r => s.listen(0, '127.0.0.1', r));
  t.after(() => new Promise(r => { s.closeAllConnections(); s.close(r); }));
  return 'http://127.0.0.1:' + s.address().port;
}
async function temp(t) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'media-fetch-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  return dir;
}
const unit = name => Buffer.from(name.padEnd(64, '.'));

async function trackFixture(t) {
  const state = { requests: [], failAt: null };
  const base = await server(t, (req, res) => {
    const name = req.url.split('/').pop().split('?')[0];
    state.requests.push(name);
    if (name === state.failAt) { res.writeHead(403); res.end(); return; }
    setTimeout(() => res.end(unit(name + (state.variant || ''))), name === 's0' ? 30 : 2);
  });
  const track = token => ({ container: 'fmp4', init: `${base}/${token}/init`, segments: [0, 1, 2, 3, 4, 5, 6].map(i => `${base}/${token}/s${i}`) });
  return { state, track, expected: Buffer.concat(['init', 's0', 's1', 's2', 's3', 's4', 's5', 's6'].map(unit)) };
}

test('a track is written as init followed by segments in playlist order', async t => {
  const f = await trackFixture(t), file = path.join(await temp(t), 'video.mp4');
  const result = await downloadTrack({ track: f.track('a'), file, concurrency: 3 });
  assert.deepEqual(await fs.readFile(file), f.expected);
  assert.deepEqual([result.units, result.bytes], [8, f.expected.length]);
});

test('an interrupted track resumes from its checkpoint under a refreshed token after one identity probe', async t => {
  const f = await trackFixture(t), file = path.join(await temp(t), 'video.mp4');
  f.state.failAt = 's5';
  await assert.rejects(downloadTrack({ track: f.track('a'), file, concurrency: 3, retryDelayMs: 1 }), /403/);
  f.state.failAt = null; f.state.requests = [];
  await downloadTrack({ track: f.track('b'), file, concurrency: 3 });
  assert.deepEqual(await fs.readFile(file), f.expected);
  // Windows of three committed init..s4; only the probe and the two missing segments are fetched.
  assert.deepEqual([...f.state.requests].sort(), ['init', 's5', 's6']);
});

test('a resumed track with different bytes is refused and the partial file is kept', async t => {
  const f = await trackFixture(t), file = path.join(await temp(t), 'video.mp4');
  f.state.failAt = 's5';
  await assert.rejects(downloadTrack({ track: f.track('a'), file, concurrency: 3, retryDelayMs: 1 }), /403/);
  const before = await fs.readFile(file);
  f.state.failAt = null; f.state.variant = '-other'; f.state.requests = [];
  await assert.rejects(downloadTrack({ track: f.track('b'), file, concurrency: 3 }), /different content/i);
  assert.deepEqual(f.state.requests, ['init']);
  assert.deepEqual(await fs.readFile(file), before);
});

function fileFixture(t, options = {}) {
  const body = Buffer.alloc(300000); for (let i = 0; i < body.length; i++) body[i] = (i * 7) % 251;
  const state = { requests: [], cut: options.cut, etag: '"v1"', ignoreRange: false };
  return server(t, (req, res) => {
    const range = req.headers.range, ifRange = req.headers['if-range'];
    state.requests.push(range || 'full');
    const headers = { 'Content-Type': 'video/mp4', ETag: state.etag, 'Accept-Ranges': 'bytes' };
    const start = range && !state.ignoreRange && (!ifRange || ifRange === state.etag) ? Number(range.match(/bytes=(\d+)-/)[1]) : 0;
    if (start) { res.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${body.length - 1}/${body.length}`, 'Content-Length': body.length - start }); }
    else res.writeHead(200, { ...headers, 'Content-Length': body.length });
    if (state.cut) { const n = state.cut; state.cut = null; res.write(body.subarray(start, start + n)); setTimeout(() => res.destroy(), 20); return; }
    res.end(body.subarray(start));
  }).then(base => ({ url: base + '/movie.mp4', body, state }));
}

test('a broken file transfer resumes with Range and If-Range and ends byte-identical', async t => {
  const f = await fileFixture(t, { cut: 100000 }), file = path.join(await temp(t), 'movie.mp4');
  await assert.rejects(downloadFile({ url: f.url, file }));
  const partial = (await fs.stat(file)).size;
  assert.ok(partial > 0 && partial < f.body.length, 'partial ' + partial);
  const result = await downloadFile({ url: f.url, file });
  assert.deepEqual(await fs.readFile(file), f.body);
  assert.equal(result.resumedFrom, partial);
  assert.deepEqual(f.state.requests, ['full', `bytes=${partial}-`]);
});

test('a 200 answer to a Range request restarts the file instead of appending', async t => {
  const f = await fileFixture(t, { cut: 100000 }), file = path.join(await temp(t), 'movie.mp4');
  await assert.rejects(downloadFile({ url: f.url, file }));
  f.state.ignoreRange = true;
  const result = await downloadFile({ url: f.url, file });
  assert.equal(result.resumedFrom, 0);
  assert.deepEqual(await fs.readFile(file), f.body);
});

test('a changed validator restarts the file instead of mixing two versions', async t => {
  const f = await fileFixture(t, { cut: 100000 }), file = path.join(await temp(t), 'movie.mp4');
  await assert.rejects(downloadFile({ url: f.url, file }));
  f.state.etag = '"v2"';
  const result = await downloadFile({ url: f.url, file });
  assert.equal(result.resumedFrom, 0);
  assert.deepEqual(await fs.readFile(file), f.body);
});

test('resolve classifies a source by its content, not its name or MIME label', async t => {
  const base = await server(t, (req, res) => {
    const name = req.url.split('/').pop();
    if (name === 'a.png') { res.writeHead(200, { 'Content-Type': 'image/png' }); res.end('#EXTM3U\n#EXTINF:2,\ns.ts\n#EXT-X-ENDLIST\n'); }
    else if (name === 'b.txt') { res.writeHead(200, { 'Content-Type': 'text/plain' }); res.end('<?xml version="1.0"?><MPD type="static" mediaPresentationDuration="PT4S"><Period><AdaptationSet mimeType="video/mp4"><Representation id="v" bandwidth="1" height="240"><SegmentTemplate duration="2" initialization="i.mp4" media="$Number$.m4s"/></Representation></AdaptationSet></Period></MPD>'); }
    else { res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Content-Length': 5000 }); res.end(Buffer.alloc(5000, 1)); }
  });
  const hls = await resolve(base + '/a.png');
  assert.deepEqual([hls.type, hls.tracks.length, hls.tracks[0].container, hls.tracks[0].segments[0]], ['hls', 1, 'ts', base + '/s.ts']);
  const dash = await resolve(base + '/b.txt');
  assert.deepEqual([dash.type, dash.duration, dash.tracks[0].segments.length], ['dash', 4, 2]);
  const file = await resolve(base + '/c.m3u8');
  assert.deepEqual([file.type, file.bytes], ['file', 5000]);
});

const tools = ['ffmpeg', 'ffprobe'].every(tool => spawnSync(tool, ['-version']).status === 0);
function generate(dir, args) {
  const made = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440',
    '-t', '4', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '25', '-pix_fmt', 'yuv420p', '-c:a', 'aac', ...args], { cwd: dir, encoding: 'utf8' });
  assert.equal(made.status, 0, made.stderr);
}
async function staticServer(t, dir) {
  return server(t, async (req, res) => {
    try { res.end(await fs.readFile(path.join(dir, decodeURIComponent(req.url.split('?')[0])))); } catch { res.writeHead(404); res.end(); }
  });
}
async function fetchAll(t, url) {
  const out = await temp(t), plan = await resolve(url), files = [];
  for (const track of plan.tracks) {
    const file = path.join(out, track.kind + (track.container === 'ts' ? '.ts' : '.mp4'));
    await downloadTrack({ track, file }); files.push(file);
  }
  const output = path.join(out, 'output.mp4');
  await mux({ inputs: files, output });
  const probe = JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_type:format=duration', '-of', 'json', output], { encoding: 'utf8' }).stdout);
  const decode = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-i', output, '-f', 'null', '-'], { encoding: 'utf8' });
  return { plan, types: probe.streams.map(s => s.codec_type).sort(), duration: Number(probe.format.duration), decodeErrors: decode.stderr.trim() };
}

test('generated DASH with separate tracks downloads, muxes and decodes', { skip: !tools && 'needs ffmpeg and ffprobe' }, async t => {
  const dir = await temp(t);
  generate(dir, ['-map', '0:v', '-map', '1:a', '-f', 'dash', '-seg_duration', '1', '-use_template', '1', '-use_timeline', '1', 'manifest.mpd']);
  const result = await fetchAll(t, await staticServer(t, dir) + '/manifest.mpd');
  assert.deepEqual([result.plan.type, result.plan.tracks.map(k => k.kind)], ['dash', ['video', 'audio']]);
  assert.deepEqual(result.types, ['audio', 'video']);
  assert.ok(Math.abs(result.duration - 4) < 0.3, 'duration ' + result.duration);
  assert.equal(result.decodeErrors, '');
});

test('generated fMP4 HLS with a separate audio rendition downloads, muxes and decodes', { skip: !tools && 'needs ffmpeg and ffprobe' }, async t => {
  const dir = await temp(t);
  generate(dir, ['-map', '0:v', '-map', '1:a', '-f', 'hls', '-hls_time', '1', '-hls_playlist_type', 'vod', '-hls_segment_type', 'fmp4',
    '-hls_fmp4_init_filename', 'init.mp4', '-master_pl_name', 'master.m3u8', '-var_stream_map', 'a:0,agroup:aud,default:yes v:0,agroup:aud', 'stream_%v/index.m3u8']);
  const result = await fetchAll(t, await staticServer(t, dir) + '/master.m3u8');
  assert.deepEqual([result.plan.type, result.plan.tracks.map(k => [k.kind, k.container])], ['hls', [['video', 'fmp4'], ['audio', 'fmp4']]]);
  assert.deepEqual(result.types, ['audio', 'video']);
  assert.ok(Math.abs(result.duration - 4) < 0.3, 'duration ' + result.duration);
  assert.equal(result.decodeErrors, '');
});
