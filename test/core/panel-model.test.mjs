import { test } from 'node:test';
import assert from 'node:assert/strict';
import { panelVideo, panelVideos } from '../../extension/src/core/panel-model.mjs';

const fact = (value, from = 'manifest') => ({ value, from });
const details = (over = {}) => ({ container: fact('mp4'), codecs: null, width: fact(1280), height: fact(720), frameRate: fact(30), duration: fact(600), bandwidth: null, bytes: null, ...over });
const hls = { url: 'https://cdn.example/v/master.m3u8', kind: 'hls', evidence: 'observed', duration: 600, unsupported: null };
const file = { url: 'https://site.example/media/intro.mp4', kind: 'file', evidence: 'element', duration: null, unsupported: null };
const video = (over = {}) => ({ key: '0:DOC:v1:1', id: 'v1', state: 'ready', reason: null, options: [hls], width: 640, height: 360, duration: 600, visible: true,
  hints: { label: null, title: null, caption: null, pageTitle: 'Lesson 3 | Learn', ogTitle: null, videoObject: null }, ...over });
const described = (over = {}) => ({ variants: [{ id: '720', height: 720, width: 1280, frameRate: 30, bandwidth: 2400000 }, { id: '360', height: 360, width: 640, frameRate: null, bandwidth: 800000 }], variant: '720',
  details: details(), estimate: { bytes: 180000000, low: 170000000, high: 195000000, from: 'probe' }, unsupported: null, parts: 150, ...over });
const context = { date: '2026-12-29', videosOnPage: 1, available: 50e9 };

test('a ready video carries its facts, choices, a size range, a suggested name and whether it fits', () => {
  const item = panelVideo(video(), described(), context);
  assert.deepEqual([item.id, item.state, item.title, item.titleFrom, item.fileName], ['0:DOC:v1:1', 'ready', 'Lesson 3 Learn', 'page-title', 'Lesson 3 Learn.mp4']);
  assert.deepEqual(item.variants, [{ id: '720', height: 720, label: '720p, 30 fps' }, { id: '360', height: 360, label: '360p' }]);
  assert.equal(item.variant, '720');
  assert.deepEqual(item.estimate, { bytes: 180000000, low: 170000000, high: 195000000, from: 'probe' });
  assert.equal(item.details.height.value, 720);
  assert.equal(item.space, null, 'room to spare needs no remark');
  assert.deepEqual([item.url, item.kind, item.parts], [hls.url, 'hls', 150]);
});

test('an exact size is one number, and too little room is reported with both figures', () => {
  const exact = panelVideo(video({ options: [file] }), described({ variants: [], variant: null, estimate: { bytes: 842000000, low: 842000000, high: 842000000, from: 'header' } }), { ...context, available: 1e9 });
  assert.deepEqual(exact.estimate, { bytes: 842000000, low: null, high: null, from: 'header' });
  assert.deepEqual(exact.space, { needed: 1684000000, available: 1e9 }, 'the parts and the finished file both need room while it is put together');
  assert.equal(panelVideo(video(), described(), { ...context, available: null }).space, null, 'unknown room is not a warning');
  assert.equal(panelVideo(video(), described({ estimate: null }), context).estimate, null);
});

test('names prefer what describes this video over what describes the page, and never trust the text', () => {
  const name = (hints, extra = {}, ctx = {}) => { const item = panelVideo(video({ hints: { ...video().hints, ...hints }, ...extra }), described(), { ...context, ...ctx }); return [item.title, item.titleFrom]; };
  assert.deepEqual(name({ label: 'Episode 4: Streams', videoObject: 'Structured name', ogTitle: 'OG' }), ['Structured name', 'video-object']);
  assert.deepEqual(name({ label: 'Episode 4: Streams', videoObject: 'Structured name' }, {}, { videosOnPage: 3 }), ['Episode 4 Streams', 'element-label'], 'page data names one video, not three');
  assert.deepEqual(name({ title: 'From the title attribute' }), ['From the title attribute', 'element-label']);
  assert.deepEqual(name({ caption: 'A caption', ogTitle: 'OG' }), ['A caption', 'caption']);
  assert.deepEqual(name({ ogTitle: 'OG title' }), ['OG title', 'og-title']);
  assert.deepEqual(name({ pageTitle: null }, { options: [file] }), ['intro', 'url']);
  assert.deepEqual(name({ pageTitle: null }), ['video-2026-12-29-v1', 'fallback'], 'a playlist address is not a name');
  const hostile = panelVideo(video({ hints: { ...video().hints, label: '../../etc/<script>alert(1)</script>\u202Egpj.exe' } }), described(), context);
  assert.ok(!/[<>/\\\u202E]/.test(hostile.fileName), hostile.fileName);
  assert.ok(hostile.fileName.endsWith('.mp4'));
});

test('several sources ask for a choice; choosing one makes it ready and the choice stays changeable', () => {
  const pre = { ...file, url: 'https://ads.example/pre-roll.mp4' };
  const ambiguous = video({ state: 'ambiguous', reason: 'several-sources', options: [hls, pre] });
  const asking = panelVideo(ambiguous, null, context);
  assert.deepEqual([asking.state, asking.choice, asking.estimate, asking.fileName], ['ambiguous', null, null, null]);
  assert.deepEqual(asking.sources, [{ url: hls.url, kind: 'hls', label: 'cdn.example/…/master.m3u8', duration: 600 }, { url: pre.url, kind: 'file', label: 'ads.example/pre-roll.mp4', duration: null }]);
  const chosen = panelVideo(ambiguous, described(), { ...context, choice: hls.url });
  assert.deepEqual([chosen.state, chosen.choice, chosen.url, chosen.sources.length, chosen.fileName], ['ready', hls.url, hls.url, 2, 'Lesson 3 Learn.mp4']);
  assert.equal(panelVideo(ambiguous, described(), { ...context, choice: 'https://evil.example/x' }).state, 'ambiguous', 'a choice that was not offered is no choice');
});

test('what cannot be downloaded says why, and waiting sources say what to do', () => {
  assert.deepEqual(pickState(panelVideo(video({ state: 'unsupported', reason: 'protected', options: [] }), null, context)), ['unsupported', 'protected']);
  assert.deepEqual(pickState(panelVideo(video({ state: 'needs-playback', reason: 'no-source-yet', options: [] }), null, context)), ['needs-playback', 'no-source-yet']);
  assert.deepEqual(pickState(panelVideo(video(), described({ unsupported: 'live', estimate: null, variants: [] }), context)), ['unsupported', 'live'], 'found on a closer look');
  assert.deepEqual(pickState(panelVideo(video(), described({ unsupported: 'unreadable', estimate: null, variants: [] }), context)), ['unsupported', 'unreadable']);
  const pending = panelVideo(video(), null, context);
  assert.deepEqual([pending.state, pending.pending, pending.details.height], ['ready', true, { value: 360, from: 'element' }], 'shown at once with the player\'s numbers while details load');
});
const pickState = (item) => [item.state, item.reason];

test('a list keeps page order, puts what can be downloaded first and gives same-named videos different file names', () => {
  const list = panelVideos([
    { video: video({ key: 'a', id: 'v1', state: 'unsupported', reason: 'protected', options: [] }), described: null },
    { video: video({ key: 'b', id: 'v2' }), described: described() },
    { video: video({ key: 'c', id: 'v3' }), described: described() },
    { video: video({ key: 'd', id: 'v4', visible: false, state: 'needs-playback', options: [] }), described: null },
  ], { date: '2026-12-29', available: null });
  assert.deepEqual(list.map((item) => [item.id, item.state, item.fileName]), [['b', 'ready', 'Lesson 3 Learn.mp4'], ['c', 'ready', 'Lesson 3 Learn (2).mp4'], ['d', 'needs-playback', null], ['a', 'unsupported', null]]);
});
