import { test } from 'node:test';
import assert from 'node:assert/strict';
import { describeManifest, mergeObserved, noteResponse, relevantResource, relevantResponse, resolveAll, resolveOptions, urlsToCheck } from '../../extension/src/core/observed.mjs';

const response = (extra = {}) => ({ url: 'https://cdn.example/v/list', type: 'xmlhttprequest', method: 'GET', statusCode: 200, contentType: '', contentLength: null, ...extra });
const MASTER = '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="en",URI="audio/en.m3u8"\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720,AUDIO="a"\nhi/index.m3u8\n#EXT-X-STREAM-INF:BANDWIDTH=2\nlow.m3u8\n';
const MEDIA = '#EXTM3U\n#EXTINF:4,\na.ts\n#EXTINF:4,\nb.ts\n#EXT-X-ENDLIST\n';

test('only responses that could be a playlist are remembered, judged by more than their name', () => {
  assert.equal(relevantResponse(response({ contentType: 'application/vnd.apple.mpegurl' })), 'manifest');
  assert.equal(relevantResponse(response({ contentType: 'Application/DASH+XML; charset=utf-8' })), 'manifest');
  assert.equal(relevantResponse(response({ url: 'https://cdn.example/v/a.M3U8?sig=1', contentType: 'text/html' })), 'manifest');
  assert.equal(relevantResponse(response({ url: 'https://cdn.example/v/a.mpd', contentType: 'video/mp4' })), 'manifest');
  for (const contentType of ['text/plain', 'application/octet-stream', 'binary/octet-stream', '', 'application/x-unknown', 'text/xml', 'application/xml']) {
    assert.equal(relevantResponse(response({ contentType })), 'possible', contentType);
  }
  for (const contentType of ['video/mp2t', 'video/mp4', 'audio/mp4', 'image/png', 'application/json', 'text/javascript', 'text/css', 'text/html', 'font/woff2']) {
    assert.equal(relevantResponse(response({ contentType })), null, contentType);
  }
  assert.equal(relevantResponse(response({ type: 'media', contentType: 'application/octet-stream' })), null, 'media fetched by the player itself is not a playlist');
  assert.equal(relevantResponse(response({ type: 'media', contentType: 'application/x-mpegURL' })), 'manifest');
  for (const type of ['image', 'script', 'stylesheet', 'font', 'main_frame', 'sub_frame', 'ping', 'websocket']) assert.equal(relevantResponse(response({ type, contentType: 'text/plain' })), null, type);
  assert.equal(relevantResponse(response({ method: 'POST' })), null);
  assert.equal(relevantResponse(response({ statusCode: 404, contentType: 'application/vnd.apple.mpegurl' })), null);
  assert.equal(relevantResponse(response({ contentLength: 64 * 1024 * 1024 })), null, 'too large to be a playlist');
  assert.equal(relevantResponse(response({ url: 'blob:https://x/1' })), null);
  assert.equal(relevantResponse(response({ url: 'https://cdn.example/' + 'a'.repeat(9000) })), null);
});

test('the per-tab memory is bounded, keeps one entry per address and document, and sheds guesses before playlists', () => {
  const entry = (n, hint = 'possible', documentId = 'd') => ({ url: `https://c.example/${n}`, documentId, frameId: 0, time: n, hint });
  let list = [];
  for (let n = 0; n < 5; n += 1) list = noteResponse(list, entry(n), { max: 4 });
  assert.deepEqual(list.map((item) => item.time), [1, 2, 3, 4]);
  list = noteResponse(list, { ...entry(3), time: 99 }, { max: 4 });
  assert.deepEqual(list.map((item) => item.time), [1, 2, 3, 4], 'a repeat is not stored again');
  list = noteResponse(list, entry(3, 'possible', 'other'), { max: 5 });
  assert.equal(list.length, 5, 'the same address in another document is a different observation');
  list = noteResponse(noteResponse([entry(1, 'manifest'), entry(2), entry(3)], entry(4, 'manifest'), { max: 3 }), entry(5), { max: 3 });
  assert.deepEqual(list.map((item) => [item.time, item.hint]), [[1, 'manifest'], [4, 'manifest'], [5, 'possible']]);
});

test('a playlist is described by its content: role, children, length and why it cannot be used', () => {
  assert.deepEqual(describeManifest(MASTER, 'https://cdn.example/v/master.txt'), { kind: 'hls', role: 'master', duration: null, unsupported: null,
    children: ['https://cdn.example/v/hi/index.m3u8', 'https://cdn.example/v/low.m3u8', 'https://cdn.example/v/audio/en.m3u8'] });
  assert.deepEqual(describeManifest(MEDIA, 'https://cdn.example/v/x'), { kind: 'hls', role: 'media', duration: 8, unsupported: null, children: [] });
  assert.equal(describeManifest(MEDIA.replace('#EXT-X-ENDLIST\n', ''), 'https://c.example/x').unsupported, 'live');
  assert.equal(describeManifest(MEDIA.replace('#EXTINF', '#EXT-X-KEY:METHOD=AES-128,URI="k"\n#EXTINF'), 'https://c.example/x').unsupported, 'encrypted');
  const mpd = (inner, attrs = 'type="static" mediaPresentationDuration="PT12S"') => `<?xml version="1.0"?><MPD xmlns="urn:mpeg:dash:schema:mpd:2011" ${attrs}><Period>${inner}</Period></MPD>`;
  const set = '<AdaptationSet mimeType="video/mp4"><SegmentTemplate duration="2" initialization="i.mp4" media="$Number$.m4s"/><Representation id="v" bandwidth="1"/></AdaptationSet>';
  assert.deepEqual(describeManifest(mpd(set), 'https://c.example/a.mpd'), { kind: 'dash', role: 'mpd', duration: 12, unsupported: null, children: [] });
  assert.equal(describeManifest(mpd(set.replace('<SegmentTemplate', '<ContentProtection schemeIdUri="urn:uuid:x"/><SegmentTemplate')), 'https://c.example/a.mpd').unsupported, 'protected');
  assert.equal(describeManifest(mpd(set, 'type="dynamic"'), 'https://c.example/a.mpd').unsupported, 'live');
  assert.equal(describeManifest('<html><body>#EXTM3U</body></html>', 'https://c.example/a.m3u8'), null);
  assert.equal(describeManifest('{"playlist":"#EXTM3U"}', 'https://c.example/a'), null);
  assert.equal(describeManifest(null, 'https://c.example/a'), null);
});

const candidate = (extra = {}) => ({ key: '0:d:v1:1', frameId: 0, documentId: 'd', id: 'v1', epoch: 1, startedAt: null, duration: null, declared: [],
  source: { kind: 'blob', url: null, state: 'needs-network', reason: null }, ...extra });
const seen = (url, time = 100, documentId = 'd') => ({ url, documentId, frameId: 0, time, hint: 'manifest' });
const master = (children) => ({ kind: 'hls', role: 'master', duration: null, unsupported: null, children });
const media = (duration = 600, unsupported = null) => ({ kind: 'hls', role: 'media', duration, unsupported, children: [] });
const states = (resolution) => [resolution.state, resolution.reason, resolution.options.map((option) => [option.url.split('/').pop(), option.kind, option.evidence])];

test('a player fed by the page is matched to the playlists its own page loaded', () => {
  const observed = [seen('https://c.example/m'), seen('https://c.example/hi'), seen('https://c.example/api'), seen('https://o.example/elsewhere', 100, 'other-doc')];
  const described = { 'https://c.example/m': master(['https://c.example/hi', 'https://c.example/lo']), 'https://c.example/hi': media(), 'https://c.example/api': null, 'https://o.example/elsewhere': media() };
  assert.deepEqual(states(resolveOptions(candidate(), observed, described)), ['ready', null, [['m', 'hls', 'observed']]], 'variants of a master are not separate choices');
  assert.deepEqual(states(resolveOptions(candidate(), [], {})), ['needs-playback', 'no-source', []]);
  assert.deepEqual(states(resolveOptions(candidate(), [seen('https://c.example/unchecked')], {})), ['needs-playback', 'no-source', []], 'an unconfirmed response is not offered');
});

test('several playlists in one page are a choice for the user, never a silent pick', () => {
  const observed = [seen('https://c.example/ad'), seen('https://c.example/main')];
  const described = { 'https://c.example/ad': media(15), 'https://c.example/main': media(2712) };
  assert.deepEqual(states(resolveOptions(candidate(), observed, described)), ['ambiguous', null, [['main', 'hls', 'observed'], ['ad', 'hls', 'observed']]], 'longest first');
  const exact = resolveOptions(candidate({ duration: 2712.4 }), observed, described);
  assert.deepEqual([exact.state, exact.options[0].url], ['ready', 'https://c.example/main'], 'the player\'s own length settles it when exactly one playlist has it');
  assert.equal(exact.options.length, 2, 'the others stay available');
  assert.equal(resolveOptions(candidate({ duration: 900 }), observed, described).state, 'ambiguous');
});

test('a playlist seen before this load began belongs to whatever played before', () => {
  const observed = [seen('https://c.example/old', 1000), seen('https://c.example/new', 61000)];
  const described = { 'https://c.example/old': media(), 'https://c.example/new': media() };
  assert.deepEqual(states(resolveOptions(candidate({ startedAt: 60000 }), observed, described)), ['ready', null, [['new', 'hls', 'observed']]]);
  assert.deepEqual(states(resolveOptions(candidate({ startedAt: 60000 }), observed.slice(0, 1), described)), ['needs-playback', 'no-source', []], 'the new playlist has not arrived yet');
  assert.equal(resolveOptions(candidate({ startedAt: 5000 }), observed.slice(0, 1), described).state, 'ready', 'a playlist fetched shortly before the player attached still counts');
  assert.equal(resolveOptions(candidate({ startedAt: null }), observed, described).state, 'ambiguous', 'without a start time nothing is ruled out');
});

test('a direct address is checked too, and a file playing beside a playlist is not assumed to be the video', () => {
  const direct = candidate({ source: { kind: 'url', url: 'https://c.example/a.mp4', state: 'ready', reason: null } });
  assert.deepEqual(states(resolveOptions(direct, [], { 'https://c.example/a.mp4': null })), ['ready', null, [['a.mp4', 'file', 'element']]]);
  assert.deepEqual(states(resolveOptions(direct, [], {})), ['ready', null, [['a.mp4', 'file', 'element']]], 'unchecked: assumed a file, the planner looks again');
  assert.deepEqual(states(resolveOptions(direct, [], { 'https://c.example/a.mp4': media() })), ['ready', null, [['a.mp4', 'hls', 'element']]], 'the browser can play a playlist directly');
  assert.deepEqual(states(resolveOptions(direct, [seen('https://c.example/main', 1)], { 'https://c.example/a.mp4': null, 'https://c.example/main': media() })),
    ['ambiguous', null, [['main', 'hls', 'observed'], ['a.mp4', 'file', 'element']]], 'a pre-roll file does not hide the programme');
  const declared = candidate({ declared: ['https://c.example/d.m3u8', 'https://c.example/poster.mp4'] });
  assert.deepEqual(states(resolveOptions(declared, [], { 'https://c.example/d.m3u8': media(), 'https://c.example/poster.mp4': null })), ['ready', null, [['d.m3u8', 'hls', 'declared']]]);
});

test('a source that cannot be used keeps its reason', () => {
  assert.deepEqual(states(resolveOptions(candidate(), [seen('https://c.example/k')], { 'https://c.example/k': media(600, 'encrypted') })), ['unsupported', 'encrypted', [['k', 'hls', 'observed']]]);
  const mixed = resolveOptions(candidate(), [seen('https://c.example/k'), seen('https://c.example/ok')], { 'https://c.example/k': media(600, 'live'), 'https://c.example/ok': media(500) });
  assert.deepEqual([mixed.state, mixed.options.map((option) => option.unsupported)], ['ready', [null, 'live']], 'one usable source is enough');
  const stream = candidate({ source: { kind: 'stream', url: null, state: 'unsupported', reason: 'media-stream' } });
  assert.deepEqual(states(resolveOptions(stream, [seen('https://c.example/ok')], { 'https://c.example/ok': media() })), ['unsupported', 'media-stream', []]);
});

test('content checks are few and go to the likeliest addresses first', () => {
  const list = urlsToCheck([candidate({ declared: ['https://c.example/declared'] }), candidate({ documentId: 'e', source: { kind: 'url', url: 'https://c.example/direct', state: 'ready', reason: null } })],
    [{ ...seen('https://c.example/guess-old', 1), hint: 'possible' }, { ...seen('https://c.example/guess-new', 9), hint: 'possible' }, seen('https://c.example/m-old', 2), seen('https://c.example/m-new', 8),
      seen('https://c.example/unrelated', 9, 'no-video-here'), seen('https://c.example/direct', 3, 'e')], { max: 5 });
  assert.deepEqual(list.map((url) => url.split('/').pop()), ['direct', 'declared', 'm-new', 'm-old', 'guess-new']);
});

test('when the same element starts another video, the previous video\'s playlist is not carried over', () => {
  const described = { 'https://c.example/old': media(), 'https://c.example/new': media() };
  const next = candidate({ epoch: 2, startedAt: 60000, previousStartedAt: 20000 });
  assert.deepEqual(states(resolveOptions(next, [seen('https://c.example/old', 59500)], described)), ['needs-playback', 'no-source', []],
    'fetched moments before the switch, but it was already the previous load\'s playlist');
  assert.deepEqual(states(resolveOptions(next, [seen('https://c.example/old', 59500), seen('https://c.example/new', 60400)], described)), ['ready', null, [['new', 'hls', 'observed']]]);
  const unknownPast = candidate({ epoch: 2, startedAt: 60000, previousStartedAt: 0 });
  assert.equal(resolveOptions(unknownPast, [seen('https://c.example/old', 59500)], described).state, 'needs-playback', 'an earlier load of unknown age counts too');
  const first = candidate({ startedAt: 60000, previousStartedAt: null });
  assert.equal(resolveOptions(first, [seen('https://c.example/new', 59500)], described).state, 'ready', 'a first load may fetch its playlist before attaching');
  assert.deepEqual(states(resolveOptions(first, [seen('https://c.example/old', 59500), seen('https://c.example/new', 60400)], described)), ['ready', null, [['new', 'hls', 'observed']]],
    'a playlist that arrived after the load began outranks earlier ones');
});

test('a playlist the element itself declares outranks what else the page loaded', () => {
  const declared = candidate({ declared: ['https://c.example/own.mpd'] });
  const result = resolveOptions(declared, [seen('https://c.example/other')], { 'https://c.example/own.mpd': { kind: 'dash', role: 'mpd', duration: 12, unsupported: null, children: [] }, 'https://c.example/other': media() });
  assert.deepEqual(states(result), ['ready', null, [['own.mpd', 'dash', 'declared'], ['other', 'hls', 'observed']]]);
});

test('a whole tab resolves together: a file beside a page-fed player is just a file', () => {
  const player = candidate();
  const file = candidate({ key: '0:d:v2:1', id: 'v2', source: { kind: 'url', url: 'https://c.example/clip.mp4', state: 'ready', reason: null } });
  const elsewhere = candidate({ key: '3:e:v1:1', documentId: 'e', frameId: 3, source: { kind: 'url', url: 'https://c.example/ad.mp4', state: 'ready', reason: null } });
  const observed = [seen('https://c.example/main'), seen('https://c.example/main2', 100, 'e')];
  const described = { 'https://c.example/main': media(), 'https://c.example/main2': media() };
  const [a, b, c] = resolveAll([player, file, elsewhere], observed, described);
  assert.deepEqual([a.key, a.state, a.options.length], ['0:d:v1:1', 'ready', 1]);
  assert.deepEqual(states(b), ['ready', null, [['clip.mp4', 'file', 'element']]], 'the playlist belongs to the player next to it');
  assert.deepEqual(states(c), ['ambiguous', null, [['main2', 'hls', 'observed'], ['ad.mp4', 'file', 'element']]], 'alone with a playlist, a file may be a pre-roll');
  assert.equal(b.source.url, 'https://c.example/clip.mp4', 'the candidate itself is kept');
});

test('the length of a file that is playing says nothing about which playlist is the programme', () => {
  const playing = candidate({ duration: 600, source: { kind: 'url', url: 'https://c.example/ad.mp4', state: 'ready', reason: null } });
  const result = resolveOptions(playing, [seen('https://c.example/main')], { 'https://c.example/ad.mp4': null, 'https://c.example/main': media(600) });
  assert.equal(result.state, 'ambiguous');
});

test('a master playlist cannot make the description grow without bound', () => {
  const many = '#EXTM3U\n' + Array.from({ length: 5000 }, (_, i) => `#EXT-X-STREAM-INF:BANDWIDTH=1\nv${i % 3000}.m3u8\n`).join('');
  const described = describeManifest(many, 'https://cdn.example/m.m3u8');
  assert.equal(described.children.length, 256);
  assert.equal(new Set(described.children).size, 256, 'no repeats');
});

test('a loaded address is worth a look when it is named like a playlist or was fetched by script and is not plainly something else', () => {
  const kind = (url, type = 'fetch', status = 200) => relevantResource({ url, type, status });
  assert.equal(kind('https://cdn.example/v/master.m3u8?sig=1'), 'manifest');
  assert.equal(kind('https://cdn.example/v/a.MPD', 'video'), 'manifest');
  assert.equal(kind('https://cdn.example/v/list', 'xmlhttprequest'), 'possible');
  assert.equal(kind('https://cdn.example/v/list.txt'), 'possible');
  assert.equal(kind('https://cdn.example/play.php?id=3'), 'possible');
  for (const name of ['seg-1.ts', 'chunk.m4s', 'clip.mp4', 'a.m4a', 'a.aac', 'app.js', 'app.css', 'data.json', 'p.png', 'p.jpg', 'p.webp', 'f.woff2', 'index.html', 'subs.vtt', 'k.key', 'a.wasm', 'x.svg', 'x.gif', 'm.map', 'f.ico']) {
    assert.equal(kind(`https://cdn.example/${name}?v=2`), null, name);
  }
  for (const type of ['img', 'script', 'link', 'css', 'navigation', 'iframe', 'beacon', 'video', 'audio', 'other', '']) assert.equal(kind('https://cdn.example/v/list', type), null, type);
  assert.equal(kind('blob:https://site.example/1'), null);
  assert.equal(kind('https://cdn.example/' + 'a'.repeat(9000) + '.m3u8'), null);
  assert.equal(kind(42), null);
  assert.equal(kind('https://cdn.example/v/master.m3u8', 'fetch', 206), 'manifest');
  for (const status of [0, 404, 302, 500, undefined, '200']) assert.equal(relevantResource({ url: 'https://cdn.example/v/master.m3u8', type: 'fetch', status }), null, `an attempt is not a load: ${status}`);
});

test('what the page reports and what the browser observed are one list, without repeats and within the same bound', () => {
  const seenByBrowser = [{ url: 'https://site.example/own.m3u8', documentId: 'D', frameId: 0, time: 100, hint: 'manifest' }];
  const seenByPage = [{ url: 'https://site.example/own.m3u8', documentId: 'D', frameId: 0, time: 99, hint: 'manifest' }, { url: 'https://cdn.example/far.m3u8', documentId: 'D', frameId: 0, time: 120, hint: 'manifest' }];
  assert.deepEqual(mergeObserved(seenByBrowser, seenByPage).map((item) => [item.url, item.time]), [['https://site.example/own.m3u8', 100], ['https://cdn.example/far.m3u8', 120]]);
  const many = Array.from({ length: 100 }, (_, i) => ({ url: `https://cdn.example/${i}`, documentId: 'D', frameId: 0, time: i, hint: 'possible' }));
  const merged = mergeObserved(seenByBrowser, [...many, seenByPage[1]]);
  assert.equal(merged.length, 40);
  assert.ok(merged.some((item) => item.url === 'https://cdn.example/far.m3u8') && merged.some((item) => item.url === 'https://site.example/own.m3u8'), 'guesses are shed before playlists');
});

test('an option found only through the page\'s own list of loads says so; one the browser saw does not', () => {
  const candidate = { documentId: 'D', source: { kind: 'stream', state: 'ok' }, declared: [], startedAt: null, duration: null };
  const described = { 'https://cdn.example/a.m3u8': { kind: 'hls', duration: 10, unsupported: null, children: [] }, 'https://cdn.example/b.m3u8': { kind: 'hls', duration: 20, unsupported: null, children: [] } };
  const observed = [{ url: 'https://cdn.example/a.m3u8', documentId: 'D', time: 1, hint: 'manifest', witness: 'page', frameUrl: 'https://site.example/' },
    { url: 'https://cdn.example/b.m3u8', documentId: 'D', time: 2, hint: 'manifest' }];
  const { options } = resolveOptions(candidate, observed, described);
  assert.deepEqual(options.map((item) => [item.url.slice(-6), item.evidence, item.witness]).sort(), [['a.m3u8', 'observed', 'page'], ['b.m3u8', 'observed', 'browser']]);
});

// Found on a public vendor example (site survey, 2026-12-29): the player also loaded the key-frame playlist its master names,
// and because that one has a length, it was taken for the programme.
test('the key-frame playlists a master names are part of it, and one met alone is not offered as the video', () => {
  const text = '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1,RESOLUTION=1280x720\nhi/index.m3u8\n#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=1,URI="hi/iframe_index.m3u8"\n';
  const found = describeManifest(text, 'https://c.example/v/master.m3u8');
  assert.deepEqual(found.children, ['https://c.example/v/hi/index.m3u8', 'https://c.example/v/hi/iframe_index.m3u8']);
  const frames = describeManifest('#EXTM3U\n#EXT-X-I-FRAMES-ONLY\n#EXTINF:3,\n#EXT-X-BYTERANGE:1000@376\nmain.ts\n#EXT-X-ENDLIST\n', 'https://c.example/v/hi/iframe_index.m3u8');
  assert.equal(found.unsupported, null);
  assert.equal(frames.unsupported, 'key-frames-only');
  const observed = [seen('https://c.example/v/master.m3u8'), seen('https://c.example/v/hi/iframe_index.m3u8')];
  const resolved = resolveOptions(candidate({ duration: 3 }), observed, { 'https://c.example/v/master.m3u8': found, 'https://c.example/v/hi/iframe_index.m3u8': frames });
  assert.deepEqual([resolved.state, resolved.options.map((item) => item.url)], ['ready', ['https://c.example/v/master.m3u8']]);
});

// Found on a public player page (site survey, 2026-12-29): each fetch of the master signs its variants' addresses anew, in the query.
test('a variant the player loaded is still its master\'s when only the query differs from what the master says now', () => {
  const m = 'https://stream.example/abc.m3u8';
  const described = { [m]: master(['https://edge.example/tok1/rendition.m3u8?sig=fresh', 'https://edge.example/tok2/rendition.m3u8?sig=fresh']),
    'https://edge.example/tok1/rendition.m3u8?sig=old': media(), 'https://edge.example/tok2/rendition.m3u8?sig=old': media(), 'https://ads.example/tok1/rendition.m3u8?sig=old': media() };
  const observed = [seen(m), seen('https://edge.example/tok1/rendition.m3u8?sig=old'), seen('https://edge.example/tok2/rendition.m3u8?sig=old')];
  assert.deepEqual(states(resolveOptions(candidate(), observed, described)), ['ready', null, [['abc.m3u8', 'hls', 'observed']]]);
  // The same path on another host is someone else's, and stays a choice.
  assert.equal(resolveOptions(candidate(), [...observed, seen('https://ads.example/tok1/rendition.m3u8?sig=old')], described).state, 'ambiguous');
  // Where master and variants share one path and differ by query alone, the query is what tells them apart.
  const q = 'https://one.example/play.m3u8?id=7';
  const byQuery = { [q]: master(['https://one.example/play.m3u8?id=7&q=720']), 'https://one.example/play.m3u8?id=7&q=720': media(), 'https://one.example/play.m3u8?id=9': media() };
  assert.deepEqual(states(resolveOptions(candidate(), [seen(q), seen('https://one.example/play.m3u8?id=7&q=720')], byQuery)), ['ready', null, [['play.m3u8?id=7', 'hls', 'observed']]]);
  assert.equal(resolveOptions(candidate(), [seen(q), seen('https://one.example/play.m3u8?id=9')], byQuery).state, 'ambiguous', 'another query on that path is not a variant the master named');
});

// Found on a public media wiki page (site survey, 2026-12-29): the player gives its element a source, fetches the
// playlist, and gives the element a source again a moment later. The playlist was listed under two idle elements
// of the page and not under the one playing it.
test('a playlist fetched during a start the player abandoned is this video\'s only on proof: its length is the length now playing', () => {
  const described = { 'https://c.example/v.mpd': media(634.6), 'https://c.example/old': media(600) };
  const restarted = (extra = {}) => candidate({ epoch: 2, startedAt: 60000, previousStartedAt: 59900, duration: 634.6, ...extra });
  assert.deepEqual(states(resolveOptions(restarted(), [seen('https://c.example/v.mpd', 59950)], described)), ['ready', null, [['v.mpd', 'hls', 'observed']]]);
  assert.equal(resolveOptions(restarted({ duration: null }), [seen('https://c.example/v.mpd', 59950)], described).state, 'needs-playback', 'no length yet: no proof');
  assert.equal(resolveOptions(restarted(), [seen('https://c.example/old', 59950)], described).state, 'needs-playback', 'another length: the previous video\'s');
  assert.equal(resolveOptions(restarted(), [seen('https://c.example/v.mpd', 40000)], described).state, 'needs-playback', 'long before: not looked at');
  // A master has no length of its own; a quality of it that was loaded has.
  const viaChild = { 'https://c.example/m': master(['https://c.example/hi?sig=2']), 'https://c.example/hi?sig=1': media(634.2) };
  assert.deepEqual(states(resolveOptions(restarted(), [seen('https://c.example/m', 59950), seen('https://c.example/hi?sig=1', 59960)], viaChild)), ['ready', null, [['m', 'hls', 'observed']]]);
  // What arrived after the start still outranks it.
  assert.deepEqual(states(resolveOptions(restarted(), [seen('https://c.example/v.mpd', 59950), seen('https://c.example/old', 60100)], described)), ['ready', null, [['old', 'hls', 'observed']]]);
});

test('an element that has loaded nothing does not take the playlist a playing element of the same page was matched with', () => {
  const described = { 'https://c.example/v.mpd': media(634.6), 'https://c.example/spare': media(60) };
  const playing = candidate({ id: 'v1', key: 'k1', epoch: 2, startedAt: 60000, previousStartedAt: 59900, duration: 634.6 });
  const idle = (id) => candidate({ id, key: id, source: { kind: 'none', url: null, state: 'needs-playback', reason: 'no-source' } });
  const [a, b, c] = resolveAll([playing, idle('v3'), idle('v4')], [seen('https://c.example/v.mpd', 59950)], described);
  assert.deepEqual([a, b, c].map((item) => [item.state, item.options.length]), [['ready', 1], ['needs-playback', 0], ['needs-playback', 0]]);
  // The qualities of a master that was taken go with it.
  const viaMaster = { 'https://c.example/m': master(['https://c.example/hi?sig=2']), 'https://c.example/hi?sig=1': media(634.6) };
  const both = resolveAll([playing, idle('v3')], [seen('https://c.example/m', 59950), seen('https://c.example/hi?sig=1', 59960)], viaMaster);
  assert.deepEqual(both.map((item) => [item.state, item.options.map((option) => option.url.split('/').pop())]), [['ready', ['m']], ['needs-playback', []]]);
  // With no playing element to own it, an idle one may still be offered what the page fetched ahead of playback.
  assert.equal(resolveAll([idle('v3')], [seen('https://c.example/v.mpd', 59950)], described)[0].state, 'ready');
  // And a playlist the playing element was not matched with stays available to it.
  const [, spare] = resolveAll([playing, idle('v3')], [seen('https://c.example/v.mpd', 59950), seen('https://c.example/spare', 100)], described);
  assert.deepEqual(states(spare), ['ready', null, [['spare', 'hls', 'observed']]]);
});
