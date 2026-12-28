import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildPlan } from '../../extension/src/core/plan.mjs';

const MEDIA = '#EXTM3U\n#EXTINF:4,\na.ts\n#EXTINF:2,\nb.ts\n#EXT-X-ENDLIST\n';
const never = async () => { throw new Error('unexpected load'); };

test('a media playlist becomes one muxed track without further requests', async () => {
  const plan = await buildPlan({ url: 'https://a.example/v/i.m3u8', text: MEDIA, loadText: never });
  assert.equal(plan.type, 'hls');
  assert.equal(plan.duration, 6);
  assert.deepEqual(plan.tracks.map((t) => [t.kind, t.container, t.segments.length]), [['muxed', 'ts', 2]]);
});

test('a master playlist loads the chosen variant and its audio rendition, resolving each against its own URL', async () => {
  const master = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="main",DEFAULT=YES,URI="audio/a.m3u8"\n' +
    '#EXT-X-STREAM-INF:BANDWIDTH=900000,RESOLUTION=640x360,AUDIO="a"\nlow/v.m3u8\n' +
    '#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080,AUDIO="a"\nhigh/v.m3u8\n';
  const loaded = [];
  const loadText = async (url) => { loaded.push(url); return '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:5,\ns1.m4s\n#EXT-X-ENDLIST\n'; };
  const plan = await buildPlan({ url: 'https://a.example/m.m3u8', text: master, loadText, maxHeight: 720 });
  assert.deepEqual(loaded, ['https://a.example/low/v.m3u8', 'https://a.example/audio/a.m3u8']);
  assert.deepEqual(plan.tracks.map((t) => [t.kind, t.container, t.init, t.segments[0]]), [
    ['video', 'fmp4', 'https://a.example/low/init.mp4', 'https://a.example/low/s1.m4s'],
    ['audio', 'fmp4', 'https://a.example/audio/init.mp4', 'https://a.example/audio/s1.m4s']]);
  assert.deepEqual([plan.tracks[0].info.height, plan.tracks[0].info.bandwidth, plan.tracks[1].info.name], [360, 900000, 'main']);
  assert.equal(plan.duration, 5);
});

test('a DASH manifest becomes its tracks; anything else is a plain file', async () => {
  const mpd = '<MPD type="static" mediaPresentationDuration="PT4S"><Period><AdaptationSet mimeType="video/mp4">' +
    '<Representation id="v" bandwidth="1"><BaseURL>one.mp4</BaseURL></Representation></AdaptationSet></Period></MPD>';
  const dash = await buildPlan({ url: 'https://a.example/x/m.mpd', text: mpd, loadText: never });
  assert.deepEqual([dash.type, dash.duration, dash.tracks[0].file], ['dash', 4, 'https://a.example/x/one.mp4']);
  assert.deepEqual(await buildPlan({ url: 'https://a.example/v.mp4', text: null, loadText: never }), { type: 'file', url: 'https://a.example/v.mp4' });
});

test('an unsupported child playlist rejects the whole plan with its reason', async () => {
  const master = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\nv.m3u8\n';
  const loadText = async () => '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXTINF:5,\ns1.ts\n#EXT-X-ENDLIST\n';
  await assert.rejects(buildPlan({ url: 'https://a.example/m.m3u8', text: master, loadText }), (error) => error.reason === 'encrypted');
});

test('only http and https resources are planned', async () => {
  const text = '#EXTM3U\n#EXTINF:4,\nfile:///etc/passwd\n#EXT-X-ENDLIST\n';
  await assert.rejects(buildPlan({ url: 'https://a.example/i.m3u8', text, loadText: never }), (error) => error.reason === 'scheme');
});
