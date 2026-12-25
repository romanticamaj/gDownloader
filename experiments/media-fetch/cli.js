#!/usr/bin/env node
/* Usage: node experiments/media-fetch/cli.js <url> <output-dir> [--max-height N] [--max-segments N]
   Downloads a direct file, clear HLS (TS or fMP4, optional separate audio) or the supported DASH subset.
   --max-segments keeps only the first N segments of each track: a labelled sample, not the whole video. */
'use strict';
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { downloadTrack, downloadFile, resolve, mux } = require('./download.js');

(async () => {
  const [url, out, ...rest] = process.argv.slice(2);
  const option = flag => { const i = rest.indexOf(flag); return i < 0 ? undefined : Number(rest[i + 1]); };
  if (!url || !out) throw new Error('usage: cli.js <url> <output-dir> [--max-height N] [--max-segments N]');
  await fs.mkdir(out, { recursive: true });
  const started = Date.now(), plan = await resolve(url, { maxHeight: option('--max-height') });
  let output, sample = false;
  if (plan.type === 'file') {
    console.log(JSON.stringify({ type: 'file', bytes: plan.bytes, contentType: plan.contentType }));
    output = path.join(out, path.basename(new URL(url).pathname) || 'download.bin');
    console.log(JSON.stringify(await downloadFile({ url, file: output })));
  } else {
    const limit = option('--max-segments'), files = [];
    for (const track of plan.tracks) {
      const file = path.join(out, track.kind + (track.container === 'ts' ? '.ts' : '.mp4'));
      if (track.file) {
        console.log(JSON.stringify({ type: plan.type, kind: track.kind, container: track.container, duration: plan.duration, wholeFile: true, ...track.info }));
        console.log(JSON.stringify(await downloadFile({ url: track.file, file })));
        files.push({ file, container: track.container });
        continue;
      }
      if (limit && track.segments.length > limit) { track.segments = track.segments.slice(0, limit); sample = true; }
      console.log(JSON.stringify({ type: plan.type, kind: track.kind, container: track.container, duration: plan.duration,
        segments: track.segments.length, byteRanges: typeof track.segments[0] !== 'string', sample, ...track.info }));
      console.log(JSON.stringify(await downloadTrack({ track, file })));
      files.push({ file, container: track.container });
    }
    output = path.join(out, 'output.mp4');
    await fs.rm(output, { force: true });
    console.log(JSON.stringify(await mux({ inputs: files, output })));
  }
  const probe = spawnSync('ffprobe', ['-v', 'error', '-protocol_whitelist', 'file', '-format_whitelist', 'mov,mpegts,matroska,webm', '-show_entries', 'stream=codec_type,codec_name,width,height,r_frame_rate:format=duration,size',
    '-of', 'json', output], { encoding: 'utf8' });
  const info = JSON.parse(probe.stdout || '{}');
  const decode = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-protocol_whitelist', 'file', '-format_whitelist', 'mov,mpegts,matroska,webm', '-i', output, '-f', 'null', '-'], { encoding: 'utf8' });
  console.log(JSON.stringify({ output, sample, seconds: (Date.now() - started) / 1000, format: info.format,
    streams: (info.streams || []).map(s => [s.codec_type, s.codec_name, s.width, s.height, s.r_frame_rate].filter(Boolean).join(' ')),
    decodeErrorLines: decode.stderr.trim() ? decode.stderr.trim().split('\n').length : 0 }));
})().catch(error => { console.error('FAILED: ' + error.message + (error.reason ? ' [' + error.reason + ']' : '')); process.exit(1); });
