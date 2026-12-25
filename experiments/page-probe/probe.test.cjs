const { test } = require('node:test');
const assert = require('node:assert/strict');
const { sniffManifest, describeHls, classifyVideo, estimateSize } = require('./probe.js');

const MASTER = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,FRAME-RATE=25.000,CODECS="avc1.4d401e,mp4a.40.2"\nlow/index.m3u8\n' +
  '#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,FRAME-RATE=29.970,CODECS="avc1.64001f,mp4a.40.2"\nhigh/index.m3u8\n';
const MEDIA = '#EXTM3U\n#EXT-X-TARGETDURATION:4\n#EXTINF:4.0,\na.ts\n#EXTINF:4.0,\nb.ts\n#EXTINF:2.5,\nc.ts\n#EXT-X-ENDLIST\n';

test('manifests are recognized by content, whatever the filename or MIME label says', () => {
  assert.equal(sniffManifest(MASTER, 'text/plain'), 'hls-master');
  assert.equal(sniffManifest('\uFEFF' + MEDIA, 'image/png'), 'hls-media');
  assert.equal(sniffManifest('<?xml version="1.0"?>\n<MPD xmlns="urn:mpeg:dash:schema:mpd:2011"></MPD>', ''), 'dash');
  assert.equal(sniffManifest('<!doctype html><title>Sign in</title>', 'application/vnd.apple.mpegurl'), null);
  assert.equal(sniffManifest('', 'application/x-mpegURL'), null);
});

test('a master playlist yields per-variant details from its declared attributes', () => {
  const info = describeHls(MASTER);
  assert.equal(info.kind, 'hls-master');
  assert.deepEqual(info.variants, [
    { uri: 'low/index.m3u8', bandwidth: 800000, width: 640, height: 360, frameRate: 25, codecs: 'avc1.4d401e,mp4a.40.2' },
    { uri: 'high/index.m3u8', bandwidth: 2500000, width: 1280, height: 720, frameRate: 29.97, codecs: 'avc1.64001f,mp4a.40.2' }
  ]);
});

test('a media-only playlist reports duration and segments, and leaves undeclared details unknown', () => {
  const info = describeHls(MEDIA);
  assert.equal(info.kind, 'hls-media');
  assert.equal(info.segments, 3);
  assert.equal(info.duration, 10.5);
  assert.deepEqual(info.unsupported, []);
  assert.equal(info.variants, undefined);
});

test('layouts the first adapter cannot assemble are named, not silently accepted', () => {
  const reasons = text => describeHls(text).unsupported;
  assert.deepEqual(reasons(MEDIA.replace('#EXTINF', '#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXTINF')), ['encrypted']);
  assert.deepEqual(reasons(MEDIA.replace('#EXTINF', '#EXT-X-MAP:URI="init.mp4"\n#EXTINF')), ['fmp4']);
  assert.deepEqual(reasons(MEDIA.replace('#EXT-X-ENDLIST\n', '')), ['live']);
  assert.deepEqual(reasons(MASTER + '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="audio.m3u8"\n'), ['separate-tracks']);
  assert.deepEqual(reasons(MEDIA.replace('#EXTINF:2.5', '#EXT-X-DISCONTINUITY\n#EXTINF:2.5')), ['discontinuity']);
});

test('a Blob src beside a declared <source> manifest is MediaSource with a declared candidate', () => {
  const result = classifyVideo({ src: 'blob:https://a.example/1', currentSrc: 'blob:https://a.example/1',
    sources: [{ src: 'https://cdn.example/v/index.m3u8', type: 'application/x-mpegURL' }] });
  assert.equal(result.kind, 'media-source');
  assert.equal(result.state, 'candidate');
  assert.deepEqual(result.candidates, [{ url: 'https://cdn.example/v/index.m3u8', evidence: 'declared-source', hint: 'hls' }]);
});

test('each source kind gets its own honest state', () => {
  const state = input => { const r = classifyVideo({ sources: [], ...input }); return [r.kind, r.state]; };
  assert.deepEqual(state({ src: 'https://a.example/movie.mp4', currentSrc: 'https://a.example/movie.mp4' }), ['http', 'candidate']);
  assert.deepEqual(state({ src: 'blob:https://a.example/2', currentSrc: 'blob:https://a.example/2' }), ['blob', 'needs-source']);
  assert.deepEqual(state({ src: '', currentSrc: '', hasSrcObject: true }), ['media-stream', 'unsupported']);
  assert.deepEqual(state({ src: 'blob:https://a.example/3', currentSrc: 'blob:https://a.example/3', hasMediaKeys: true }), ['protected', 'unsupported']);
  assert.deepEqual(state({ src: '', currentSrc: '' }), ['empty', 'needs-source']);
});

test('observed manifest responses become candidates for a Blob video, marked as page-level evidence', () => {
  const result = classifyVideo({ src: 'blob:https://a.example/1', currentSrc: 'blob:https://a.example/1', sources: [] },
    [{ url: 'https://cdn.example/x/master.txt', kind: 'hls-master' }]);
  assert.equal(result.state, 'candidate');
  assert.deepEqual(result.candidates, [{ url: 'https://cdn.example/x/master.txt', evidence: 'observed-response', hint: 'hls' }]);
});

test('size estimate is a labelled range from spread samples, or unknown without evidence', () => {
  const est = estimateSize({ duration: 1000, samples: [{ duration: 2, bytes: 200000 }, { duration: 2, bytes: 300000 }, { duration: 2, bytes: 250000 }] });
  assert.equal(est.basis, 'samples');
  assert.equal(est.bytes, 125000000);
  assert.equal(est.low, 100000000);
  assert.equal(est.high, 150000000);
  assert.deepEqual(estimateSize({ duration: 100, bandwidth: 800000 }), { basis: 'declared-bitrate', bytes: 10000000, low: 10000000, high: 10000000 });
  assert.equal(estimateSize({ duration: 100, samples: [] }), null);
  assert.equal(estimateSize({ samples: [{ duration: 2, bytes: 1 }] }), null);
});

// Found in the 2026-12-25 site survey.
test('a file chosen from <source> children is credited to the declaration, not the src attribute', () => {
  const result = classifyVideo({ src: '', currentSrc: 'https://a.example/clip.mp4',
    sources: [{ src: 'https://a.example/clip.mp4', type: 'video/mp4' }, { src: 'https://a.example/clip.ogg', type: 'video/ogg' }] });
  assert.deepEqual(result.candidates, [{ url: 'https://a.example/clip.mp4', evidence: 'declared-source', hint: 'file' }]);
});

test('a DASH-only video is reported as unsupported with the reason, not as a ready candidate', () => {
  const result = classifyVideo({ src: 'blob:https://a.example/1', currentSrc: 'blob:https://a.example/1', sources: [] },
    [{ url: 'https://cdn.example/x/stream.mpd', kind: 'dash' }]);
  assert.equal(result.kind, 'media-source');
  assert.equal(result.state, 'unsupported');
  assert.equal(result.reason, 'dash');
  assert.equal(result.candidates.length, 1);
});
