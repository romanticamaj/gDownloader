/* Node-only transfer helpers for the media-fetch reference experiment. Not product code:
   the extension will use browser storage and its own scheduler. */
'use strict';
const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { selectHls, hlsTrack, dashTracks } = require('./plan.js');

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  const timer = setTimeout(resolve, ms);
  signal?.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
});
async function request(url, { fetchImpl = fetch, signal, headers, retries = 3, retryDelayMs = 500, timeoutMs = 45000 } = {}) {
  if (!/^https?:$/.test(new URL(url).protocol)) throw new Error('Only http(s) resources are fetched');
  for (let attempt = 0; ; attempt++) {
    signal?.throwIfAborted();
    try {
      const timeout = AbortSignal.timeout(timeoutMs);
      const response = await fetchImpl(url, { headers, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      if (response.ok) return response;
      await response.body?.cancel();
      throw Object.assign(new Error('HTTP ' + response.status), { status: response.status });
    } catch (error) {
      signal?.throwIfAborted();
      const final = error.status && error.status !== 408 && error.status !== 429 && error.status < 500;
      if (final || attempt >= retries - 1) throw error;
      await sleep(retryDelayMs * (attempt + 1), signal);
    }
  }
}
// Bodies are untrusted: count received bytes and stop at the limit instead of buffering everything.
async function capped(response, limit, label, first = []) {
  const parts = [...first];
  let size = parts.reduce((sum, part) => sum + part.length, 0);
  for await (const chunk of response.body) {
    if ((size += chunk.length) > limit) throw new Error(`${label} exceeds ${limit} bytes`);
    parts.push(Buffer.from(chunk));
  }
  return Buffer.concat(parts);
}
// A unit is a URL, or { url, offset, length } for part of a larger file.
async function bytesOf(unit, { maxSegmentBytes = 64 * 1024 * 1024, ...options } = {}) {
  if (typeof unit === 'string') return capped(await request(unit, options), maxSegmentBytes, 'Segment');
  if (unit.length > maxSegmentBytes) throw new Error(`Segment exceeds ${maxSegmentBytes} bytes`);
  const end = unit.offset + unit.length - 1;
  const response = await request(unit.url, { ...options, headers: { Range: `bytes=${unit.offset}-${end}` } });
  const range = (response.headers.get('content-range') || '').match(/^bytes (\d+)-(\d+)\//);
  // A 200 here would be the whole file; never store that as one segment.
  if (response.status !== 206 || !range || Number(range[1]) !== unit.offset || Number(range[2]) !== end) {
    await response.body?.cancel();
    throw new Error('Server did not honor the byte range ' + unit.offset + '-' + end);
  }
  const bytes = await capped(response, unit.length, 'Segment');
  if (bytes.length !== unit.length) throw new Error('Short byte-range response');
  return bytes;
}
const name = unit => typeof unit === 'string' ? new URL(unit).pathname.split('/').pop()
  : new URL(unit.url).pathname.split('/').pop() + '@' + unit.offset + '+' + unit.length;
const readJson = async file => { try { return JSON.parse(await fs.readFile(file, 'utf8')); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } };
const sizeOf = async file => { try { return (await fs.stat(file)).size; } catch (error) { if (error.code === 'ENOENT') return 0; throw error; } };

// Writes init + segments, in order, into one file. Checkpoints after each window.
async function downloadTrack({ track, file, concurrency = 3, onProgress = () => {}, ...options }) {
  const units = [track.init, ...track.segments].filter(Boolean), stateFile = file + '.progress.json';
  const key = crypto.createHash('sha256').update(JSON.stringify([track.container, units.map(name)])).digest('hex');
  let state = await readJson(stateFile);
  if (state && (state.key !== key || await sizeOf(file) < state.bytes)) throw new Error('Checkpoint does not match this track: ' + stateFile);
  if (state && state.done > 0) {
    // Same layout is not proof of the same media: compare the first unit with committed bytes.
    const fresh = await bytesOf(units[0], options), handle = await fs.open(file, 'r');
    const saved = Buffer.alloc(fresh.length);
    try { await handle.read(saved, 0, fresh.length, 0); } finally { await handle.close(); }
    if (!saved.equals(fresh)) throw new Error('Refreshed source has different content; the partial file was kept: ' + file);
    await fs.truncate(file, state.bytes);
  } else {
    state = { key, done: 0, bytes: 0 };
    await fs.writeFile(file, '');
  }
  const handle = await fs.open(file, 'a');
  try {
    while (state.done < units.length) {
      const settled = await Promise.allSettled(units.slice(state.done, state.done + concurrency).map(url => bytesOf(url, options)));
      const failed = settled.find(result => result.status === 'rejected');
      if (failed) throw failed.reason;
      for (const { value } of settled) { await handle.write(value); state.bytes += value.length; state.done++; }
      await handle.sync();
      await fs.writeFile(stateFile, JSON.stringify(state));
      onProgress({ done: state.done, total: units.length, bytes: state.bytes });
    }
  } finally { await handle.close(); }
  return { units: state.done, bytes: state.bytes };
}

// One HTTP file, streamed to disk. Appends only on a verified 206 for the stored validator.
async function downloadFile({ url, file, onProgress = () => {}, ...options }) {
  const stateFile = file + '.progress.json', state = await readJson(stateFile), have = await sizeOf(file);
  const canResume = state && state.validator && have > 0 && (!state.total || have < state.total);
  const response = await request(url, { ...options, headers: canResume ? { Range: `bytes=${have}-`, 'If-Range': state.validator } : undefined });
  let offset = 0, total = Number(response.headers.get('content-length')) || null;
  if (response.status === 206) {
    const range = (response.headers.get('content-range') || '').match(/^bytes (\d+)-(\d+)\/(\d+)$/);
    if (!canResume || !range || Number(range[1]) !== have) { await response.body.cancel(); throw new Error('Unexpected partial response; nothing was appended'); }
    offset = have; total = Number(range[3]);
  }
  const etag = response.headers.get('etag'), modified = response.headers.get('last-modified');
  const validator = etag && !etag.startsWith('W/') ? etag : modified || null;
  await fs.writeFile(stateFile, JSON.stringify({ validator, total }));
  const handle = await fs.open(file, offset ? 'a' : 'w');
  let written = offset;
  try {
    for await (const chunk of response.body) { await handle.write(chunk); written += chunk.length; onProgress({ bytes: written, total }); }
  } finally { await handle.sync().catch(() => {}); await handle.close(); }
  if (total && written !== total) throw new Error(`Incomplete file: ${written} of ${total} bytes`);
  return { bytes: written, total, resumedFrom: offset };
}

// Decide what a URL is from the first bytes of its body, then build the plan.
async function resolve(url, { maxHeight, maxManifestBytes = 16 * 1024 * 1024, ...options } = {}) {
  const response = await request(url, options), reader = response.body.getReader();
  const first = await reader.read(), head = Buffer.from(first.value || []);
  const start = head.toString('utf8', 0, 2048).replace(/^\uFEFF/, '').trimStart();
  const kind = start.startsWith('#EXTM3U') ? 'hls' : /^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<MPD[\s>]/.test(start) ? 'dash' : 'file';
  if (kind === 'file') {
    await reader.cancel();
    return { type: 'file', url, bytes: Number(response.headers.get('content-length')) || null, contentType: response.headers.get('content-type') };
  }
  reader.releaseLock();
  const text = (await capped(response, maxManifestBytes, 'Manifest', [head])).toString('utf8'), finalUrl = response.url || url;
  if (kind === 'dash') return { type: 'dash', ...dashTracks(text, finalUrl, { maxHeight }) };
  if (!text.includes('#EXT-X-STREAM-INF')) {
    const track = hlsTrack(text, finalUrl);
    return { type: 'hls', duration: track.duration, tracks: [{ kind: 'muxed', ...track, info: {} }] };
  }
  const pick = selectHls(text, finalUrl, { maxHeight }), tracks = [];
  const load = async target => hlsTrack((await capped(await request(target.url, options), maxManifestBytes, 'Manifest')).toString('utf8'), target.url);
  const { url: videoUrl, ...info } = pick.video;
  tracks.push({ kind: pick.audio ? 'video' : 'muxed', ...await load(pick.video), info });
  if (pick.audio) tracks.push({ kind: 'audio', ...await load(pick.audio), info: { name: pick.audio.name } });
  return { type: 'hls', duration: tracks[0].duration, tracks };
}

// Stream-copy the downloaded tracks into one MP4. Requires local FFmpeg. Each input is
// read only as its declared container and only from a local file, so downloaded bytes
// cannot make FFmpeg treat them as a playlist or script that names other files or URLs.
function mux({ inputs, output }) {
  const demuxer = { ts: 'mpegts', fmp4: 'mov' };
  return new Promise((resolve, reject) => {
    if (inputs.some(input => !demuxer[input.container])) throw new Error('Unknown input container');
    const child = spawn('ffmpeg', ['-nostdin', '-n', '-v', 'warning',
      ...inputs.flatMap(input => ['-protocol_whitelist', 'file', '-f', demuxer[input.container], '-i', input.file]),
      ...inputs.flatMap((_, i) => ['-map', String(i)]), '-c', 'copy', '-movflags', '+faststart', output]);
    let log = '';
    child.stderr.on('data', data => { log += data; });
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve({ warnings: log.trim().split('\n').filter(Boolean).length }) : reject(new Error('FFmpeg failed: ' + log.slice(-400))));
  });
}

module.exports = { downloadTrack, downloadFile, resolve, mux };
