import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeOption } from '../../extension/src/app/describe.mjs';

// A fake origin: `files` maps address -> text or byte length. Counts every request.
function origin(files, { noLength = [], noRange = [] } = {}) {
  const calls = [];
  const fetch = async (url, options = {}) => {
    const range = options.headers?.Range ?? null;
    calls.push({ url, range });
    if (!(url in files)) return { ok: false, status: 404, headers: new Headers(), body: null };
    const body = typeof files[url] === 'string' ? new TextEncoder().encode(files[url]) : null;
    const size = body ? body.length : files[url];
    const match = /^bytes=(\d+)-(\d*)$/.exec(range ?? '');
    const partial = match && !noRange.includes(url);
    const end = partial ? Math.min(size - 1, match[2] === '' ? size - 1 : Number(match[2])) : size - 1;
    const headers = new Headers();
    if (partial) headers.set('Content-Range', `bytes 0-${end}/${noLength.includes(url) ? '*' : size}`);
    else if (!noLength.includes(url)) headers.set('Content-Length', String(size));
    const bytes = body ? body.subarray(0, end + 1) : new Uint8Array(Math.min(end + 1, 1024));
    let sent = false;
    return { ok: true, status: partial ? 206 : 200, headers, body: new ReadableStream({ pull(c) { if (sent) return c.close(); sent = true; c.enqueue(bytes); return undefined; }, cancel() {} }) };
  };
  return { fetch, calls, count: (pattern) => calls.filter((call) => pattern.test(call.url)).length };
}
const B = 'https://cdn.example/v/';
const media = (names, seconds = 4) => '#EXTM3U\n' + names.map((name) => `#EXTINF:${seconds},\n${name}\n`).join('') + '#EXT-X-ENDLIST\n';
const element = { width: 640, height: 360, duration: 99 };
const option = (url, kind) => ({ url: B + url, kind, evidence: 'observed', duration: null, unsupported: null });

test('a master playlist gives choices with their declared facts, and the size comes from measuring parts across the video', async () => {
  const names = Array.from({ length: 20 }, (_, i) => `hi-${i}.ts`);
  // The bitrate rises after the opening: the first part is small, later ones are large.
  const files = { [B + 'master.m3u8']: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720,FRAME-RATE=29.970,CODECS="avc1.64001f,mp4a.40.2"\nhi.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\nlow.m3u8\n',
    [B + 'hi.m3u8']: media(names), [B + 'low.m3u8']: media(['low-0.ts', 'low-1.ts']), [B + 'low-0.ts']: 300000, [B + 'low-1.ts']: 300000 };
  names.forEach((name, i) => { files[B + name] = i < 5 ? 200000 : 1000000; });
  const actual = names.reduce((sum, name) => sum + files[B + name], 0);
  const site = origin(files);
  const info = await describeOption({ fetch: site.fetch, option: option('master.m3u8', 'hls'), element });
  assert.deepEqual(info.variants, [{ id: '720', height: 720, width: 1280, frameRate: 29.97, bandwidth: 2400000 }, { id: '360', height: 360, width: 640, frameRate: null, bandwidth: 800000 }]);
  assert.equal(info.variant, '720');
  assert.deepEqual([info.details.width, info.details.height, info.details.frameRate, info.details.duration, info.details.container],
    [{ value: 1280, from: 'manifest' }, { value: 720, from: 'manifest' }, { value: 29.97, from: 'manifest' }, { value: 80, from: 'manifest' }, { value: 'mp4', from: 'manifest' }]);
  assert.equal(info.estimate.from, 'probe');
  assert.ok(info.estimate.low <= actual && actual <= info.estimate.high, `range ${info.estimate.low}..${info.estimate.high} contains ${actual}`);
  assert.equal(site.count(/hi-\d+\.ts$/), 3, 'three measurements, spread over the video');
  assert.deepEqual(site.calls.filter((call) => /hi-\d+\.ts$/.test(call.url)).map((call) => [call.url.match(/hi-(\d+)/)[1], call.range]), [['0', 'bytes=0-0'], ['10', 'bytes=0-0'], ['19', 'bytes=0-0']]);
  assert.equal(info.unsupported, null);

  const low = await describeOption({ fetch: site.fetch, option: option('master.m3u8', 'hls'), element, variant: '360' });
  assert.deepEqual([low.variant, low.details.height.value, low.details.frameRate, low.details.duration.value, low.estimate.bytes], ['360', 360, null, 8, 600000]);
});

test('a playlist without attributes shows the player\'s own numbers, marked as such, and unknown stays unknown', async () => {
  const site = origin({ [B + 'plain.m3u8']: media(['a.ts', 'b.ts', 'c.ts']), [B + 'a.ts']: 500, [B + 'b.ts']: 500, [B + 'c.ts']: 500 }, { noLength: [B + 'a.ts', B + 'b.ts', B + 'c.ts'] });
  const info = await describeOption({ fetch: site.fetch, option: option('plain.m3u8', 'hls'), element });
  assert.deepEqual(info.variants, []);
  assert.deepEqual([info.details.height, info.details.duration, info.details.frameRate], [{ value: 360, from: 'element' }, { value: 12, from: 'manifest' }, null]);
  assert.equal(info.estimate, null, 'no size without evidence');
  const blank = await describeOption({ fetch: site.fetch, option: option('plain.m3u8', 'hls'), element: { width: null, height: null, duration: null } });
  assert.equal(blank.details.height, null);
});

test('a playlist that addresses byte ranges knows its size exactly, without measuring', async () => {
  const text = '#EXTM3U\n#EXT-X-MAP:URI="all.mp4",BYTERANGE="800@0"\n#EXTINF:4,\n#EXT-X-BYTERANGE:1000@800\nall.mp4\n#EXTINF:4,\n#EXT-X-BYTERANGE:1200@1800\nall.mp4\n#EXT-X-ENDLIST\n';
  const site = origin({ [B + 'range.m3u8']: text });
  const info = await describeOption({ fetch: site.fetch, option: option('range.m3u8', 'hls'), element });
  assert.deepEqual(info.estimate, { bytes: 3000, low: 3000, high: 3000, from: 'manifest' });
  assert.equal(site.calls.length, 1);
});

test('a file reports the size its server states, or unknown, after one tiny request', async () => {
  const files = { [B + 'movie.mp4']: 734003200, [B + 'stream.mp4']: 5000 };
  const site = origin(files, { noLength: [B + 'stream.mp4'], noRange: [B + 'stream.mp4'] });
  const known = await describeOption({ fetch: site.fetch, option: option('movie.mp4', 'file'), element });
  assert.deepEqual(known.estimate, { bytes: 734003200, low: 734003200, high: 734003200, from: 'header' });
  assert.deepEqual([known.details.bytes, known.details.height, known.details.duration, known.details.container], [{ value: 734003200, from: 'header' }, { value: 360, from: 'element' }, { value: 99, from: 'element' }, { value: 'mp4', from: 'header' }]);
  const unknown = await describeOption({ fetch: site.fetch, option: option('stream.mp4', 'file'), element });
  assert.equal(unknown.estimate, null);
  assert.deepEqual(site.calls.map((call) => call.range), ['bytes=0-0', 'bytes=0-0']);
});

test('DASH representations are choices too, and a source that cannot be planned says why', async () => {
  const mpd = (inner) => `<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="static" mediaPresentationDuration="PT8S"><Period>${inner}</Period></MPD>`;
  const video = '<AdaptationSet mimeType="video/mp4"><SegmentTemplate duration="4" initialization="$RepresentationID$-i.mp4" media="$RepresentationID$-$Number$.m4s"/>' +
    '<Representation id="v1" bandwidth="1000000" width="1280" height="720" frameRate="30"/><Representation id="v2" bandwidth="300000" width="640" height="360"/></AdaptationSet>' +
    '<AdaptationSet mimeType="audio/mp4"><SegmentTemplate duration="4" initialization="$RepresentationID$-i.mp4" media="$RepresentationID$-$Number$.m4s"/><Representation id="a1" bandwidth="96000"/></AdaptationSet>';
  const files = { [B + 'a.mpd']: mpd(video), [B + 'drm.mpd']: mpd(video.replace('<SegmentTemplate', '<ContentProtection schemeIdUri="urn:uuid:x"/><SegmentTemplate')) };
  for (const id of ['v1', 'a1']) for (const n of ['i.mp4', '1.m4s', '2.m4s']) files[`${B}${id}-${n}`] = id === 'v1' ? 500000 : 48000;
  const site = origin(files);
  const info = await describeOption({ fetch: site.fetch, option: option('a.mpd', 'dash'), element });
  assert.deepEqual(info.variants.map((item) => [item.id, item.height]), [['720', 720], ['360', 360]]);
  assert.deepEqual([info.details.height.value, info.details.duration.value, info.estimate.from], [720, 8, 'probe']);
  assert.ok(info.estimate.low <= 1096000 + 548000 && info.estimate.high >= 1000000, `video and audio are both counted: ${JSON.stringify(info.estimate)}`);
  assert.ok(site.count(/\.m4s$/) <= 4, 'at most a few measurements per track');
  const refused = await describeOption({ fetch: site.fetch, option: option('drm.mpd', 'dash'), element });
  assert.deepEqual([refused.unsupported, refused.estimate, refused.variants], ['protected', null, []]);
  const gone = await describeOption({ fetch: site.fetch, option: option('missing.m3u8', 'hls'), element });
  assert.deepEqual([gone.unsupported, gone.estimate], ['unreadable', null]);
});

test('a source only the page vouches for keeps that mark when it is described: nothing is sent into the local network', async () => {
  const cam = 'http://192.168.0.1/cam.m3u8';
  const site = origin({ [cam]: media(['a.ts']), 'http://192.168.0.1/a.ts': 1000 });
  const reported = { url: cam, kind: 'hls', evidence: 'observed', witness: 'page', duration: null, unsupported: null };
  const info = await describeOption({ fetch: site.fetch, option: reported, element, frameUrl: 'https://site.example/watch' });
  assert.equal(info.unsupported, 'unreadable');
  assert.deepEqual(site.calls, [], 'no request at all');
  const neighbour = await describeOption({ fetch: site.fetch, option: reported, element, frameUrl: 'http://192.168.0.7/watch' });
  assert.equal(neighbour.unsupported, null, 'a page on the local network may point at its neighbours');
});

test('a preferred quality picks the best choice at or under it; the lowest when all are above; and a choice made by hand wins', async () => {
  const files = { [B + 'master.m3u8']: '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=5000000,RESOLUTION=1920x1080\nfhd.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2400000,RESOLUTION=1280x720\nhd.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360\nlow.m3u8\n' };
  for (const name of ['fhd', 'hd', 'low']) { files[B + `${name}.m3u8`] = media([`${name}-0.ts`]); files[B + `${name}-0.ts`] = 1000; }
  const pick = async (extra) => (await describeOption({ fetch: origin(files).fetch, option: option('master.m3u8', 'hls'), element, ...extra })).variant;
  assert.equal(await pick({}), '1080', 'no preference: the best');
  assert.equal(await pick({ preferHeight: 720 }), '720');
  assert.equal(await pick({ preferHeight: 480 }), '360', 'the best under the ceiling');
  assert.equal(await pick({ preferHeight: 1440 }), '1080');
  assert.equal(await pick({ preferHeight: 240 }), '360', 'nothing that low: the lowest there is');
  assert.equal(await pick({ preferHeight: 480, variant: '1080' }), '1080', 'what the user picked in the panel');
});
