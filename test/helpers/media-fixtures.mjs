// Synthetic media for tests, generated once per machine with FFmpeg and cached
// outside the repository. Nothing here is downloaded or committed.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const VERSION = 'v5';
const SECONDS = 12;
const LONG_LOOPS = 54;
const run = (bin, args, cwd) => execFileSync(bin, args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 1 << 26 });

export function hasFfmpeg() {
  try { run('ffmpeg', ['-version']); run('ffprobe', ['-version']); return true; } catch { return false; }
}

export function probe(file) {
  const info = JSON.parse(run('ffprobe', ['-v', 'error', '-count_packets', '-show_entries',
    'format=duration,size,format_name:stream=codec_type,codec_name,nb_read_packets,width,height', '-of', 'json', file]));
  const stream = (type) => info.streams.find((entry) => entry.codec_type === type);
  return {
    seconds: Number(info.format.duration), bytes: Number(info.format.size), format: info.format.format_name,
    video: stream('video') ? { codec: stream('video').codec_name, packets: Number(stream('video').nb_read_packets), width: stream('video').width, height: stream('video').height } : null,
    audio: stream('audio') ? { codec: stream('audio').codec_name, packets: Number(stream('audio').nb_read_packets) } : null,
  };
}

export function decodeErrors(file) {
  try { return run('ffmpeg', ['-nostdin', '-v', 'error', '-i', file, '-f', 'null', '-']).trim().split('\n').filter(Boolean).length; }
  catch (error) { return String(error.stderr || error.message).trim().split('\n').length; }
}

// Where the `moov` index sits relative to the media data.
export function topLevelBoxes(file) {
  const boxes = [];
  const handle = fs.openSync(file, 'r');
  const header = Buffer.alloc(16);
  for (let offset = 0; boxes.length < 8; ) {
    if (fs.readSync(handle, header, 0, 16, offset) < 8) break;
    let size = header.readUInt32BE(0);
    if (size === 1) size = Number(header.readBigUInt64BE(8));
    boxes.push(header.toString('latin1', 4, 8));
    if (size < 8) break;
    offset += size;
  }
  fs.closeSync(handle);
  return boxes;
}

/** Returns the fixture directory, generating it on first use. */
export function mediaFixtures() {
  const root = process.env.GD_FIXTURE_DIR || path.join(os.tmpdir(), 'gdownloader-fixtures', VERSION);
  const done = path.join(root, 'ready.json');
  if (fs.existsSync(done)) return { root, ...JSON.parse(fs.readFileSync(done, 'utf8')) };
  fs.rmSync(root, { recursive: true, force: true });
  for (const dir of ['file', 'hls-ts', 'hls-fmp4', 'hls-split', 'hls-range', 'dash-number', 'dash-timeline', 'dash-single', 'hls-long', 'other']) fs.mkdirSync(path.join(root, dir), { recursive: true });
  const ff = (args, cwd = root) => run('ffmpeg', ['-nostdin', '-v', 'error', '-y', ...args], cwd);
  const encode = (size, rate, out) => ff(['-f', 'lavfi', '-i', `testsrc2=size=${size}:rate=30`, '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000',
    '-t', String(SECONDS), '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', rate, '-g', '60', '-keyint_min', '60', '-sc_threshold', '0',
    '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', out]);
  encode('320x180', '200k', 'file/clip.mp4');
  encode('160x90', '80k', 'other/low.mp4');
  // A different video with the same shape, for "same layout, different content".
  ff(['-f', 'lavfi', '-i', 'smptebars=size=320x180:rate=30', '-f', 'lavfi', '-i', 'sine=frequency=880:sample_rate=48000', '-t', String(SECONDS),
    '-c:v', 'libx264', '-preset', 'ultrafast', '-b:v', '200k', '-g', '60', '-keyint_min', '60', '-sc_threshold', '0', '-pix_fmt', 'yuv420p',
    '-c:a', 'aac', '-b:a', '64k', '-movflags', '+faststart', 'other/different.mp4']);
  const copy = ['-i', path.join(root, 'file/clip.mp4'), '-c', 'copy'];
  const hls = ['-f', 'hls', '-hls_time', '2', '-hls_playlist_type', 'vod', '-hls_list_size', '0'];
  ff([...copy, ...hls, '-hls_segment_filename', 'seg-%03d.ts', 'index.m3u8'], path.join(root, 'hls-ts'));
  ff(['-i', path.join(root, 'other/low.mp4'), '-c', 'copy', ...hls, '-hls_segment_filename', 'low-%03d.ts', 'low.m3u8'], path.join(root, 'hls-ts'));
  ff(['-i', path.join(root, 'other/different.mp4'), '-c', 'copy', ...hls, '-hls_segment_filename', 'seg-%03d.ts', 'index.m3u8'], path.join(root, 'other'));
  fs.writeFileSync(path.join(root, 'hls-ts/master.m3u8'), '#EXTM3U\n' +
    '#EXT-X-STREAM-INF:BANDWIDTH=160000,RESOLUTION=160x90,FRAME-RATE=30.000,CODECS="avc1.42c00a,mp4a.40.2"\nlow.m3u8\n' +
    '#EXT-X-STREAM-INF:BANDWIDTH=300000,RESOLUTION=320x180,FRAME-RATE=30.000,CODECS="avc1.42c00c,mp4a.40.2"\nindex.m3u8\n');
  ff([...copy, ...hls, '-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', 'init.mp4', '-hls_segment_filename', 'seg-%03d.m4s', 'index.m3u8'], path.join(root, 'hls-fmp4'));
  ff([...copy, '-an', ...hls, '-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', 'v-init.mp4', '-hls_segment_filename', 'v-%03d.m4s', 'video.m3u8'], path.join(root, 'hls-split'));
  ff([...copy, '-vn', ...hls, '-hls_segment_type', 'fmp4', '-hls_fmp4_init_filename', 'a-init.mp4', '-hls_segment_filename', 'a-%03d.m4s', 'audio.m3u8'], path.join(root, 'hls-split'));
  fs.writeFileSync(path.join(root, 'hls-split/master.m3u8'), '#EXTM3U\n#EXT-X-VERSION:7\n' +
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="main",DEFAULT=YES,AUTOSELECT=YES,URI="audio.m3u8"\n' +
    '#EXT-X-STREAM-INF:BANDWIDTH=300000,RESOLUTION=320x180,FRAME-RATE=30.000,CODECS="avc1.42c00c,mp4a.40.2",AUDIO="aud"\nvideo.m3u8\n');
  ff([...copy, ...hls, '-hls_segment_type', 'fmp4', '-hls_flags', 'single_file', 'index.m3u8'], path.join(root, 'hls-range'));
  const dash = ['-f', 'dash', '-seg_duration', '2', '-init_seg_name', 'init-$RepresentationID$.m4s'];
  ff([...copy, ...dash, '-use_template', '1', '-use_timeline', '0', '-media_seg_name', 'chunk-$RepresentationID$-$Number%05d$.m4s', 'manifest.mpd'], path.join(root, 'dash-number'));
  ff([...copy, ...dash, '-use_template', '1', '-use_timeline', '1', '-media_seg_name', 'chunk-$RepresentationID$-$Time$.m4s', 'manifest.mpd'], path.join(root, 'dash-timeline'));
  // FFmpeg names the first sound part by the time its priming samples start (-1024) while its own manifest says the
  // timeline starts at 0. The file is given the name the manifest addresses; its bytes are untouched.
  for (const name of fs.readdirSync(path.join(root, 'dash-timeline'))) {
    const odd = /^(chunk-\d+-)-\d+(\.m4s)$/.exec(name);
    if (odd) fs.renameSync(path.join(root, 'dash-timeline', name), path.join(root, 'dash-timeline', `${odd[1]}0${odd[2]}`));
  }
  ff([...copy, '-f', 'dash', '-seg_duration', '2', '-single_file', '1', 'manifest.mpd'], path.join(root, 'dash-single'));
  fs.writeFileSync(path.join(root, 'other/encrypted.m3u8'), '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXTINF:2,\nseg-000.ts\n#EXT-X-ENDLIST\n');
  fs.writeFileSync(path.join(root, 'other/live.m3u8'), '#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXT-X-MEDIA-SEQUENCE:7\n#EXTINF:2,\nseg-000.ts\n#EXTINF:2,\nseg-001.ts\n');
  fs.writeFileSync(path.join(root, 'other/protected.mpd'), '<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT12S"><Period>' +
    '<AdaptationSet mimeType="video/mp4"><ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"/>' +
    '<SegmentTemplate duration="2" initialization="i.mp4" media="$Number$.m4s"/><Representation id="v" bandwidth="1"/></AdaptationSet></Period></MPD>');
  fs.writeFileSync(path.join(root, 'other/multi-period.mpd'), '<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT12S">' +
    '<Period><AdaptationSet mimeType="video/mp4"><SegmentTemplate duration="2" initialization="i.mp4" media="$Number$.m4s"/><Representation id="v" bandwidth="1"/></AdaptationSet></Period><Period></Period></MPD>');
  // A long stream of 324 parts, eight of which start 30 ms before the part before them ended (ASM-01, E24).
  const long = path.join(root, 'hls-long');
  ff(['-stream_loop', String(LONG_LOOPS - 1), ...copy, ...hls, '-hls_segment_filename', 'seg-%03d.ts', 'index.m3u8'], long);
  for (let index = 40; index < LONG_LOOPS * 6; index += 40) {
    const name = path.join(long, `seg-${String(index).padStart(3, '0')}.ts`);
    const start = Number(JSON.parse(run('ffprobe', ['-v', 'error', '-show_entries', 'format=start_time', '-of', 'json', name])).format.start_time);
    ff(['-ss', String((index * 2) % SECONDS), '-t', '2', '-i', path.join(root, 'file/clip.mp4'), '-c', 'copy', '-output_ts_offset', String(start - 0.03), '-muxdelay', '0', '-f', 'mpegts', name]);
  }
  // Codecs an MP4 cannot hold and the converter does not read.
  ff(['-f', 'lavfi', '-i', 'testsrc2=size=160x90:rate=25', '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000', '-t', '4', '-c:v', 'mpeg2video', '-c:a', 'mp2',
    ...hls, '-hls_segment_filename', 'old-%03d.ts', 'old.m3u8'], path.join(root, 'other'));
  const reference = probe(path.join(root, 'file/clip.mp4'));
  const meta = { seconds: SECONDS, reference, long: { seconds: SECONDS * LONG_LOOPS, parts: LONG_LOOPS * 6, overlaps: Math.floor((LONG_LOOPS * 6 - 1) / 40), videoPackets: reference.video.packets * LONG_LOOPS } };
  fs.writeFileSync(done, JSON.stringify(meta));
  return { root, ...meta };
}
