import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeHls, hlsTrack, selectHls } from '../../extension/src/core/hls.mjs';

const reason = (fn) => { try { fn(); } catch (error) { return error.reason; } return 'no error'; };
const BASE = 'https://cdn.example/v/tok/';

test('HLS master: highest variant within the height limit plus its default audio rendition', () => {
  const master = '#EXTM3U\n' +
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="alt",DEFAULT=NO,URI="audio/alt.m3u8"\n' +
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="main",DEFAULT=YES,URI="audio/main.m3u8"\n' +
    '#EXT-X-MEDIA:TYPE=SUBTITLES,GROUP-ID="sub",NAME="en",URI="subs/en.m3u8"\n' +
    '#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360,AUDIO="aud"\nv360.m3u8\n' +
    '#EXT-X-STREAM-INF:BANDWIDTH=2800000,RESOLUTION=1280x720,FRAME-RATE=30.000,CODECS="avc1.64001f,mp4a.40.2",AUDIO="aud"\nv720.m3u8\n' +
    '#EXT-X-STREAM-INF:BANDWIDTH=6000000,RESOLUTION=1920x1080,AUDIO="aud"\nv1080.m3u8\n';
  const pick = selectHls(master, BASE + 'master.m3u8', { maxHeight: 720 });
  assert.equal(pick.video.url, BASE + 'v720.m3u8');
  assert.deepEqual([pick.video.width, pick.video.height, pick.video.frameRate, pick.video.bandwidth], [1280, 720, 30, 2800000]);
  assert.equal(pick.audio.url, BASE + 'audio/main.m3u8');
  assert.equal(selectHls(master, BASE + 'master.m3u8').video.height, 1080);
  assert.equal(selectHls(master.replace(/,AUDIO="aud"/g, ''), BASE + 'master.m3u8').audio, null);
});

test('HLS fMP4 media playlist yields an init section and ordered segments', () => {
  const track = hlsTrack('#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:4.0,\ns1.m4s?x=1\n#EXTINF:2.5,\n../other/s2.m4s\n#EXT-X-ENDLIST\n', BASE + 'v/index.m3u8');
  assert.deepEqual(track, { container: 'fmp4', init: BASE + 'v/init.mp4', duration: 6.5,
    segments: [BASE + 'v/s1.m4s?x=1', BASE + 'other/s2.m4s'] });
  assert.equal(hlsTrack('#EXTM3U\n#EXTINF:2,\na.ts\n#EXT-X-ENDLIST\n', BASE + 'i.m3u8').container, 'ts');
});

test('HLS layouts without an adapter fail with a named reason', () => {
  const media = extra => () => hlsTrack('#EXTM3U\n' + extra + '#EXTINF:2,\na.ts\n#EXT-X-ENDLIST\n', BASE + 'i.m3u8');
  assert.equal(reason(media('#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://k"\n')), 'encrypted');
  assert.equal(reason(media('#EXT-X-BYTERANGE:abc\n')), 'byterange');
  assert.equal(reason(media('#EXT-X-DISCONTINUITY\n')), 'discontinuity');
  assert.equal(reason(() => hlsTrack('#EXTM3U\n#EXTINF:2,\na.ts\n', BASE + 'i.m3u8')), 'live');
  assert.equal(reason(() => hlsTrack('#EXTM3U\n#EXT-X-MAP:URI="a.mp4"\n#EXTINF:2,\na.m4s\n#EXT-X-MAP:URI="b.mp4"\n#EXTINF:2,\nb.m4s\n#EXT-X-ENDLIST\n', BASE + 'i.m3u8')), 'multiple-init');
  assert.equal(media('#EXT-X-KEY:METHOD=NONE\n')().segments.length, 1);
});

const RANGED = '#EXTM3U\n#EXT-X-VERSION:7\n#EXT-X-MAP:URI="main.mp4",BYTERANGE="100@0"\n' +
  '#EXTINF:2,\n#EXT-X-BYTERANGE:200@100\nmain.mp4\n#EXTINF:2,\n#EXT-X-BYTERANGE:300\nmain.mp4\n' +
  '#EXTINF:2,\n#EXT-X-BYTERANGE:50@0\nb.mp4\n#EXT-X-ENDLIST\n';

test('HLS byte ranges: explicit and implicit offsets, per-file continuation, init range', () => {
  const track = hlsTrack(RANGED, BASE + 'i.m3u8', { maxRangeBytes: 250 });
  assert.deepEqual(track.init, { url: BASE + 'main.mp4', offset: 0, length: 100 });
  assert.deepEqual(track.segments, [{ url: BASE + 'main.mp4', offset: 100, length: 200 },
    { url: BASE + 'main.mp4', offset: 300, length: 300 }, { url: BASE + 'b.mp4', offset: 0, length: 50 }]);
});

test('HLS byte ranges: contiguous ranges of one file are merged into fewer requests', () => {
  const track = hlsTrack(RANGED, BASE + 'i.m3u8');
  assert.deepEqual(track.segments, [{ url: BASE + 'main.mp4', offset: 100, length: 500 }, { url: BASE + 'b.mp4', offset: 0, length: 50 }]);
  assert.equal(track.duration, 6);
});

const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,FRAME-RATE=25.000,CODECS="avc1.4d401e,mp4a.40.2"\nlow/index.m3u8\n' +
  '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,FRAME-RATE=29.970,CODECS="avc1.64001f,mp4a.40.2"\nhigh/index.m3u8\n';
const MEDIA = '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.0,\na.ts\n#EXTINF:4.0,\nb.ts\n#EXTINF:2.5,\nc.ts\n#EXT-X-ENDLIST\n';

test('describeHls: a master playlist yields per-variant details from its declared attributes', () => {
  const info = describeHls(MASTER);
  assert.equal(info.kind, 'hls-master');
  assert.deepEqual(info.variants, [
    { uri: 'low/index.m3u8', bandwidth: 800000, width: 640, height: 360, frameRate: 25, codecs: 'avc1.4d401e,mp4a.40.2' },
    { uri: 'high/index.m3u8', bandwidth: 2500000, width: 1280, height: 720, frameRate: 29.97, codecs: 'avc1.64001f,mp4a.40.2' },
  ]);
});

test('describeHls: a media playlist reports duration and segments and leaves undeclared details unknown', () => {
  const info = describeHls(MEDIA);
  assert.deepEqual([info.kind, info.segments, info.duration, info.variants], ['hls-media', 3, 10.5, undefined]);
  assert.deepEqual([info.features, info.unsupported], [[], []]);
  assert.equal(describeHls('<html></html>'), null);
});

test('describeHls: layouts the planner handles are features; the ones it refuses are unsupported', () => {
  const of = (text) => { const info = describeHls(text); return [info.features, info.unsupported]; };
  assert.deepEqual(of(MEDIA.replace('#EXTINF', '#EXT-X-MAP:URI="init.mp4"\n#EXTINF')), [['fmp4'], []]);
  assert.deepEqual(of(MASTER + '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="audio.m3u8"\n'), [['separate-tracks'], []]);
  assert.deepEqual(of(MEDIA.replace('#EXTINF:2.5', '#EXT-X-BYTERANGE:10@0\n#EXTINF:2.5')), [['byterange'], []]);
  assert.deepEqual(of(MEDIA.replace('#EXTINF', '#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXTINF')), [[], ['encrypted']]);
  assert.deepEqual(of(MEDIA.replace('#EXT-X-ENDLIST\n', '')), [[], ['live']]);
  assert.deepEqual(of(MEDIA.replace('#EXTINF:2.5', '#EXT-X-DISCONTINUITY\n#EXTINF:2.5')), [[], ['discontinuity']]);
  assert.deepEqual(of(MEDIA.replace('#EXTINF', '#EXT-X-KEY:METHOD=NONE\n#EXTINF')), [[], []]);
});

test('HLS segment count is capped on listed resources, including byte ranges that merge', () => {
  const head = '#EXTM3U\n#EXT-X-MAP:URI="a.mp4",BYTERANGE="10@0"\n';
  const ranged = head + '#EXTINF:1,\n#EXT-X-BYTERANGE:1\na.mp4\n'.repeat(100001) + '#EXT-X-ENDLIST\n';
  assert.equal(reason(() => hlsTrack(ranged, BASE + 'i.m3u8')), 'too-many-segments');
  const plain = '#EXTM3U\n' + '#EXTINF:1,\ns.ts\n'.repeat(100001) + '#EXT-X-ENDLIST\n';
  assert.equal(reason(() => hlsTrack(plain, BASE + 'i.m3u8')), 'too-many-segments');
  const most = '#EXTM3U\n' + '#EXTINF:1,\ns.ts\n'.repeat(100000) + '#EXT-X-ENDLIST\n';
  assert.equal(hlsTrack(most, BASE + 'i.m3u8').segments.length, 100000);
  assert.equal(reason(() => hlsTrack('#EXTM3U\n#EXTINF:1,\n' + 'a'.repeat(9000) + '.ts\n#EXT-X-ENDLIST\n', BASE + 'i.m3u8')), 'url-too-long');
});

test('resolved HLS URLs are capped: segments, init section, variants and renditions', () => {
  const long = BASE + 'd/'.repeat(4200);
  assert.equal(reason(() => hlsTrack('#EXTM3U\n#EXTINF:1,\ns.ts\n#EXT-X-ENDLIST\n', long + 'i.m3u8')), 'url-too-long');
  assert.equal(reason(() => hlsTrack('#EXTM3U\n#EXT-X-MAP:URI="' + 'a'.repeat(9000) + '.mp4"\n#EXTINF:1,\ns.m4s\n#EXT-X-ENDLIST\n', BASE + 'i.m3u8')), 'url-too-long');
  assert.equal(reason(() => selectHls('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\n' + 'v'.repeat(9000) + '.m3u8\n', BASE + 'm.m3u8')), 'url-too-long');
  assert.equal(reason(() => selectHls('#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="' + 'a'.repeat(9000) + '"\n#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="a"\nv.m3u8\n', BASE + 'm.m3u8')), 'url-too-long');
});

// Found on a public vendor example (site survey, 2026-12-29): the default sound is inside the picture stream, and an alternate one has its own playlist.
test('HLS master: when the default sound rendition has no address it is inside the variant, and no other rendition is fetched in its place', () => {
  const master = '#EXTM3U\n' +
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Audio 1",AUTOSELECT=YES,DEFAULT=YES\n' +
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Audio 2",AUTOSELECT=NO,DEFAULT=NO,URI="alt/prog.m3u8"\n' +
    '#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360,CODECS="mp4a.40.2, avc1.4d401e",AUDIO="aud"\nv360.m3u8\n';
  assert.equal(selectHls(master, BASE + 'master.m3u8').audio, null);
  // No default named: the first of the group speaks for it, and here that one is in the variant too.
  assert.equal(selectHls(master.replace('DEFAULT=YES', 'DEFAULT=NO'), BASE + 'master.m3u8').audio, null);
  // The first has its own playlist: that is the sound.
  const apart = master.replace('AUTOSELECT=YES,DEFAULT=YES', 'AUTOSELECT=YES,DEFAULT=YES,URI="main/prog.m3u8"');
  assert.equal(selectHls(apart, BASE + 'master.m3u8').audio.url, BASE + 'main/prog.m3u8');
});

test('a playlist of key frames only is for scrubbing, not the programme: it is refused by name', () => {
  const frames = '#EXTM3U\n#EXT-X-VERSION:4\n#EXT-X-I-FRAMES-ONLY\n#EXTINF:3,\n#EXT-X-BYTERANGE:1000@376\nmain.ts\n#EXT-X-ENDLIST\n';
  assert.equal(reason(() => hlsTrack(frames, BASE + 'iframe_index.m3u8')), 'key-frames-only');
  assert.deepEqual(describeHls(frames).unsupported, ['key-frames-only']);
});
