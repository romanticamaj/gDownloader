import { test } from 'node:test';
import assert from 'node:assert/strict';
import { candidatesFromFrames, classifySource, isStale, normalizeSnapshot, resourcesFromFrames } from '../../extension/src/core/candidates.mjs';

const video = (extra = {}) => ({ id: 'v1', epoch: 1, currentSrc: '', src: '', sources: [], hasSrcObject: false, hasMediaKeys: false, readyState: 0,
  width: 1280, height: 720, duration: 60, rect: { x: 0, y: 0, width: 640, height: 360 }, visible: true, hints: {}, ...extra });
const frame = (videos, extra = {}) => ({ frameId: 0, result: { documentId: 'doc-a', url: 'https://site.example/watch', top: true, hints: { pageTitle: 'Watch' }, videos, ...extra } });

test('a source is classified by what it is, not by what its address looks like', () => {
  assert.deepEqual(classifySource(video({ currentSrc: 'https://cdn.example/a.mp4' })), { kind: 'url', url: 'https://cdn.example/a.mp4', state: 'ready', reason: null });
  assert.deepEqual(classifySource(video({ currentSrc: 'https://cdn.example/play?id=3' })), { kind: 'url', url: 'https://cdn.example/play?id=3', state: 'ready', reason: null });
  assert.deepEqual(classifySource(video({ currentSrc: 'blob:https://site.example/1b2c' })), { kind: 'blob', url: null, state: 'needs-network', reason: null },
    'a Blob URL says the page feeds the player itself; it is not a file to fetch');
  assert.deepEqual(classifySource(video({ hasSrcObject: true, currentSrc: '' })), { kind: 'stream', url: null, state: 'unsupported', reason: 'media-stream' });
  assert.deepEqual(classifySource(video({ hasMediaKeys: true, currentSrc: 'blob:https://site.example/1' })), { kind: 'blob', url: null, state: 'unsupported', reason: 'protected' });
  assert.deepEqual(classifySource(video()), { kind: 'none', url: null, state: 'needs-playback', reason: 'no-source' });
  assert.deepEqual(classifySource(video({ currentSrc: 'data:video/mp4;base64,AAAA' })), { kind: 'none', url: null, state: 'unsupported', reason: 'scheme' });
  assert.deepEqual(classifySource(video({ currentSrc: 'file:///etc/passwd' })), { kind: 'none', url: null, state: 'unsupported', reason: 'scheme' });
  assert.deepEqual(classifySource(video({ currentSrc: 'https://cdn.example/' + 'a'.repeat(9000) })), { kind: 'none', url: null, state: 'unsupported', reason: 'url-too-long' });
});

test('before playback starts, a declared source is used', () => {
  const sources = [{ src: 'blob:https://site.example/x', type: '' }, { src: 'https://cdn.example/v.m3u8', type: 'application/x-mpegURL' }, { src: 'https://cdn.example/v.mp4', type: 'video/mp4' }];
  assert.equal(classifySource(video({ sources })).url, 'https://cdn.example/v.m3u8');
  assert.equal(classifySource(video({ src: 'https://cdn.example/attr.mp4', sources })).url, 'https://cdn.example/attr.mp4');
  assert.equal(classifySource(video({ currentSrc: 'https://cdn.example/now.mp4', src: 'https://cdn.example/attr.mp4', sources })).url, 'https://cdn.example/now.mp4');
});

test('frames become one list, main video first, each bound to its frame, document and epoch', () => {
  const list = candidatesFromFrames([
    frame([video({ id: 'v1', currentSrc: 'https://cdn.example/ad.mp4', rect: { x: 0, y: 0, width: 300, height: 170 } }),
           video({ id: 'v2', epoch: 3, currentSrc: 'https://cdn.example/main.mp4' }), video({ id: 'v3', visible: false, currentSrc: 'https://cdn.example/hidden.mp4' })]),
    { frameId: 7, result: { documentId: 'doc-b', url: 'https://player.example/embed', top: false, hints: {}, videos: [video({ id: 'v1', currentSrc: 'https://cdn.example/embed.mp4', rect: { x: 0, y: 0, width: 900, height: 500 } })] } },
    { frameId: 9, result: null },
    { frameId: 11, error: 'Cannot access contents of the page' },
  ]);
  assert.deepEqual(list.map((item) => [item.key, item.source.url.split('/').pop(), item.frameId]),
    [['7:doc-b:v1:1', 'embed.mp4', 7], ['0:doc-a:v2:3', 'main.mp4', 0], ['0:doc-a:v1:1', 'ad.mp4', 0], ['0:doc-a:v3:1', 'hidden.mp4', 0]]);
  assert.deepEqual([list[1].pageUrl, list[1].frameUrl, list[0].pageUrl, list[0].frameUrl],
    ['https://site.example/watch', 'https://site.example/watch', 'https://site.example/watch', 'https://player.example/embed']);
  assert.equal(list[1].hints.pageTitle, 'Watch');
});

test('a candidate goes stale when its document, element or source changes', () => {
  const before = candidatesFromFrames([frame([video({ currentSrc: 'https://cdn.example/a.mp4' })])])[0];
  const now = (videos, extra) => candidatesFromFrames([frame(videos, extra)]);
  assert.equal(isStale(before, now([video({ currentSrc: 'https://cdn.example/a.mp4' })])), false);
  assert.equal(isStale(before, now([video({ epoch: 2, currentSrc: 'https://cdn.example/b.mp4' })])), true, 'same element, new source');
  assert.equal(isStale(before, now([video({ epoch: 2, currentSrc: 'https://cdn.example/a.mp4' })])), true, 'reloaded: the same address may now be different media');
  assert.equal(isStale(before, now([video({ id: 'v2', currentSrc: 'https://cdn.example/a.mp4' })])), true, 'element replaced');
  assert.equal(isStale(before, now([video({ currentSrc: 'https://cdn.example/a.mp4' })], { documentId: 'doc-z' })), true, 'navigated');
  assert.equal(isStale(before, []), true);
});

test('what a page reports is bounded and typed before anything else reads it', () => {
  const huge = 'x'.repeat(5000);
  const snapshot = normalizeSnapshot({ documentId: huge, url: 'https://site.example/' + huge, top: 'yes', hints: { pageTitle: huge, ogTitle: 7, extra: 'dropped', videoObject: ' Talk ' },
    videos: [...Array.from({ length: 100 }, (_, i) => ({ id: `v${i}`, epoch: 1 })), 'junk'] });
  assert.equal(snapshot.documentId.length, 64);
  assert.equal(snapshot.top, false);
  assert.deepEqual(Object.keys(snapshot.hints).sort(), ['ogTitle', 'pageTitle', 'videoObject']);
  assert.deepEqual([snapshot.hints.pageTitle.length, snapshot.hints.ogTitle, snapshot.hints.videoObject], [300, null, 'Talk']);
  assert.equal(snapshot.videos.length, 32);
  const one = normalizeSnapshot({ documentId: 'd', url: 'https://s.example/', top: true, hints: {}, videos: [{ id: 'v1', epoch: '2', currentSrc: 5, src: null, sources: Array.from({ length: 40 }, () => ({ src: 'https://c.example/a', type: huge })),
    hasSrcObject: 1, width: -4, height: Infinity, duration: NaN, rect: { x: 'a', y: 2, width: 3, height: 4 }, visible: 'true', hints: { label: huge, caption: {} }, readyState: 9.5 }] }).videos[0];
  assert.deepEqual([one.epoch, one.currentSrc, one.src, one.sources.length, one.sources[0].type.length, one.hasSrcObject, one.width, one.height, one.duration, one.rect, one.visible, one.hints.label.length, one.hints.caption],
    [0, '', '', 16, 100, true, null, null, null, { x: 0, y: 2, width: 3, height: 4 }, false, 300, null]);
  assert.equal(normalizeSnapshot(null), null);
  assert.equal(normalizeSnapshot({ videos: 'no' }), null);
});

test('a candidate carries what the network side needs: the browser\'s document id, declared sources and when the load began', () => {
  const sources = [{ src: 'https://cdn.example/v.m3u8', type: '' }, { src: 'blob:https://site.example/x', type: '' }, { src: 'https://cdn.example/v.m3u8', type: '' }, { src: 'https://cdn.example/' + 'a'.repeat(9000), type: '' }];
  const [blob, direct] = candidatesFromFrames([{ frameId: 0, documentId: 'CHROME-DOC', result: { documentId: 'own', url: 'https://site.example/', top: true, hints: {},
    videos: [video({ id: 'v1', currentSrc: 'blob:https://site.example/1', src: 'blob:https://site.example/1', sources, startedAt: 1234.5 }),
      video({ id: 'v2', currentSrc: 'https://cdn.example/a.mp4', sources: [{ src: 'https://cdn.example/a.mp4', type: '' }, { src: 'https://cdn.example/a.webm', type: '' }], startedAt: 'soon' })] } }]);
  assert.deepEqual([blob.documentId, blob.key, blob.declared, blob.startedAt], ['CHROME-DOC', '0:CHROME-DOC:v1:1', ['https://cdn.example/v.m3u8'], 1234.5]);
  assert.deepEqual([direct.declared, direct.startedAt], [['https://cdn.example/a.webm'], null]);
});

test('what a page loaded is reported too, bounded and typed, and bound to the browser\'s id for that page', () => {
  const junk = Array.from({ length: 300 }, (_, i) => ({ url: `https://cdn.example/x/${i}`, type: 'fetch', time: 1000 + i }));
  const snapshot = normalizeSnapshot({ documentId: 'own', url: 'https://site.example/', top: true, hints: {}, videos: [],
    resources: [{ url: 'https://cdn.example/v/master.m3u8', type: 'fetch', time: 1700000000000.4, status: 200 }, { url: 7, type: 'fetch', time: 1 }, { url: 'https://cdn.example/a', type: {}, time: 'soon', status: '200' }, null, ...junk] });
  assert.equal(snapshot.resources.length, 64);
  assert.deepEqual(snapshot.resources[0], { url: 'https://cdn.example/v/master.m3u8', type: 'fetch', time: 1700000000000.4, status: 200 });
  assert.deepEqual(snapshot.resources[1], { url: 'https://cdn.example/a', type: '', time: 0, status: 0 });
  assert.deepEqual(normalizeSnapshot({ documentId: 'own', url: 'https://site.example/', videos: [] }).resources, [], 'an older sensor reports none');

  const frames = [
    { frameId: 0, documentId: 'CHROME-TOP', result: { documentId: 'own', url: 'https://site.example/watch', top: true, hints: {}, videos: [], resources: [
      { url: 'https://cdn.example/v/master.m3u8', type: 'fetch', time: 5000, status: 200 }, { url: 'https://cdn.example/v/seg-1.ts', type: 'fetch', time: 5100, status: 200 },
      { url: 'https://cdn.example/api/config', type: 'xmlhttprequest', time: 4000, status: 200 }, { url: 'https://site.example/logo.png', type: 'img', time: 100, status: 200 },
      { url: 'http://192.168.0.1/admin.m3u8', type: 'fetch', time: 4500, status: 0 }] } },
    { frameId: 4, documentId: 'CHROME-INNER', result: { documentId: 'own2', url: 'https://embed.example/p', top: false, hints: {}, videos: [], resources: [{ url: 'https://embed.example/v.mpd', type: 'other', time: 6000, status: 206 }] } },
    { frameId: 9, result: null },
  ];
  assert.deepEqual(resourcesFromFrames(frames), [
    { url: 'https://cdn.example/v/master.m3u8', documentId: 'CHROME-TOP', frameId: 0, time: 5000, hint: 'manifest', witness: 'page', frameUrl: 'https://site.example/watch' },
    { url: 'https://cdn.example/api/config', documentId: 'CHROME-TOP', frameId: 0, time: 4000, hint: 'possible', witness: 'page', frameUrl: 'https://site.example/watch' },
    { url: 'https://embed.example/v.mpd', documentId: 'CHROME-INNER', frameId: 4, time: 6000, hint: 'manifest', witness: 'page', frameUrl: 'https://embed.example/p' },
  ]);
});
