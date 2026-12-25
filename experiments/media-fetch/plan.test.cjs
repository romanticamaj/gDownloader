const { test } = require('node:test');
const assert = require('node:assert/strict');
const { selectHls, hlsTrack, dashTracks } = require('./plan.js');

const reason = fn => { try { fn(); } catch (error) { return error.reason; } return 'no error'; };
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

const mpd = body => '<?xml version="1.0"?>\n<!-- generated -->\n<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT1M10.5S">\n<Period>' + body + '</Period></MPD>';

test('DASH number template: segment count from duration, padding, start number and base URLs', () => {
  const plan = dashTracks(mpd(
    '<BaseURL>media/</BaseURL>' +
    '<AdaptationSet mimeType="video/mp4"><SegmentTemplate timescale="1000" duration="4000" startNumber="5" initialization="$RepresentationID$/init.mp4" media="$RepresentationID$/seg-$Number%04d$.m4s"/>' +
    '<Representation id="v1" bandwidth="500000" width="640" height="360" codecs="avc1.4d401e" frameRate="30000/1001"/>' +
    '<Representation id="v2" bandwidth="3000000" width="1920" height="1080" codecs="avc1.640028" frameRate="30"/></AdaptationSet>' +
    '<AdaptationSet contentType="audio"><Representation id="a1" bandwidth="128000" mimeType="audio/mp4" codecs="mp4a.40.2">' +
    '<SegmentTemplate timescale="48000" duration="192000" initialization="a-init.mp4" media="a-$Number$-$Bandwidth$.m4s"/></Representation></AdaptationSet>'),
    'https://cdn.example/x/manifest.mpd');
  assert.equal(plan.duration, 70.5);
  const [video, audio] = plan.tracks;
  assert.equal(video.kind, 'video');
  assert.deepEqual(video.info, { id: 'v2', bandwidth: 3000000, width: 1920, height: 1080, frameRate: 30, codecs: 'avc1.640028' });
  assert.equal(video.init, 'https://cdn.example/x/media/v2/init.mp4');
  assert.equal(video.segments.length, 18);
  assert.equal(video.segments[0], 'https://cdn.example/x/media/v2/seg-0005.m4s');
  assert.equal(video.segments.at(-1), 'https://cdn.example/x/media/v2/seg-0022.m4s');
  assert.equal(audio.kind, 'audio');
  assert.equal(audio.segments[0], 'https://cdn.example/x/media/a-1-128000.m4s');
  assert.equal(audio.segments.length, 18);
});

test('DASH height limit picks the best representation at or below it, with a fractional frame rate', () => {
  const plan = dashTracks(mpd('<AdaptationSet mimeType="video/mp4"><SegmentTemplate duration="2" initialization="i-$RepresentationID$.mp4" media="$RepresentationID$-$Number$.m4s"/>' +
    '<Representation id="lo" bandwidth="500000" width="640" height="360" frameRate="30000/1001"/><Representation id="hi" bandwidth="3000000" width="1920" height="1080"/></AdaptationSet>'),
    'https://cdn.example/m.mpd', { maxHeight: 720 });
  assert.equal(plan.tracks.length, 1);
  assert.equal(plan.tracks[0].info.id, 'lo');
  assert.equal(plan.tracks[0].info.frameRate, 29.97);
});

test('DASH timeline template expands repeats with $Time$ and $Number$', () => {
  const plan = dashTracks(mpd('<AdaptationSet mimeType="video/mp4"><Representation id="v" bandwidth="1">' +
    '<SegmentTemplate timescale="10" initialization="init.mp4" media="t$Time$-n$Number$.m4s"><SegmentTimeline><S t="100" d="20" r="2"/><S d="5"/></SegmentTimeline></SegmentTemplate>' +
    '</Representation></AdaptationSet>'), 'https://cdn.example/m.mpd');
  assert.deepEqual(plan.tracks[0].segments.map(u => u.split('/').pop()), ['t100-n1.m4s', 't120-n2.m4s', 't140-n3.m4s', 't160-n4.m4s']);
});

test('DASH layouts without an adapter fail with a named reason', () => {
  const set = inner => '<AdaptationSet mimeType="video/mp4">' + inner + '</AdaptationSet>';
  const template = '<SegmentTemplate duration="2" initialization="i.mp4" media="$Number$.m4s"/>';
  const at = xml => () => dashTracks(xml, 'https://cdn.example/m.mpd');
  assert.equal(reason(at(mpd(set('<ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"/>' + template + '<Representation id="v" bandwidth="1"/>')))), 'protected');
  assert.equal(reason(at(mpd(set(template + '<Representation id="v" bandwidth="1"/>')).replace('type="static"', 'type="dynamic"'))), 'live');
  assert.equal(reason(at(mpd(set('<Representation id="v" bandwidth="1"><SegmentList><SegmentURL media="a.m4s"/></SegmentList></Representation>')))), 'segment-list');
  assert.equal(reason(at(mpd(set('<Representation id="v" bandwidth="1"/>')))), 'no-addressing');
  assert.equal(reason(at(mpd(set(template + '<Representation id="v" bandwidth="1"/>')).replace('</Period>', '</Period><Period></Period>'))), 'multi-period');
  assert.equal(reason(at('<html></html>')), 'not-dash');
});

// Manifests are untrusted input: a few bytes must not expand into unbounded work.
test('DASH expansion is capped and rejects non-positive or non-numeric timing', () => {
  const timeline = s => mpd('<AdaptationSet mimeType="video/mp4"><Representation id="v" bandwidth="1"><SegmentTemplate timescale="10" initialization="i.mp4" media="$Time$.m4s">' +
    '<SegmentTimeline>' + s + '</SegmentTimeline></SegmentTemplate></Representation></AdaptationSet>');
  const number = attrs => mpd('<AdaptationSet mimeType="video/mp4"><Representation id="v" bandwidth="1"><SegmentTemplate ' + attrs + ' initialization="i.mp4" media="$Number$.m4s"/></Representation></AdaptationSet>');
  const at = xml => () => dashTracks(xml, 'https://cdn.example/m.mpd');
  assert.equal(reason(at(timeline('<S t="0" d="1" r="4000000000"/>'))), 'too-many-segments');
  assert.equal(reason(at(timeline('<S t="0" d="0" r="-1"/>'))), 'template');
  assert.equal(reason(at(timeline('<S t="0" d="abc"/>'))), 'template');
  assert.equal(reason(at(number('timescale="1000000" duration="1"'))), 'too-many-segments');
  assert.equal(reason(at(number('duration="-2"'))), 'template');
  assert.equal(reason(at(number('duration="2" timescale="0"'))), 'template');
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

test('DASH single-file representation becomes a whole-file track', () => {
  const plan = dashTracks(mpd('<AdaptationSet mimeType="video/mp4"><Representation id="v" bandwidth="900000" width="1280" height="720"><BaseURL>video/whole.mp4</BaseURL><SegmentBase indexRange="800-1200"><Initialization range="0-799"/></SegmentBase></Representation></AdaptationSet>' +
    '<AdaptationSet mimeType="audio/mp4"><Representation id="a" bandwidth="96000"><BaseURL>audio.mp4</BaseURL></Representation></AdaptationSet>'), 'https://cdn.example/x/m.mpd');
  assert.deepEqual(plan.tracks.map(t => [t.kind, t.container, t.file, t.segments]), [
    ['video', 'fmp4', 'https://cdn.example/x/video/whole.mp4', undefined], ['audio', 'fmp4', 'https://cdn.example/x/audio.mp4', undefined]]);
  assert.equal(plan.tracks[0].info.height, 720);
});

test('DASH segment list of byte ranges in one file is also a whole-file track', () => {
  const plan = dashTracks(mpd('<AdaptationSet mimeType="video/mp4"><Representation id="v" bandwidth="1"><BaseURL>one.mp4</BaseURL>' +
    '<SegmentList timescale="1000" duration="1000"><Initialization range="0-799"/><SegmentURL mediaRange="800-1999"/><SegmentURL mediaRange="2000-2999"/></SegmentList></Representation></AdaptationSet>'),
    'https://cdn.example/x/m.mpd');
  assert.equal(plan.tracks[0].file, 'https://cdn.example/x/one.mp4');
});
