import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dashTracks, dashVariants } from '../../extension/src/core/dash.mjs';

const reason = (fn) => { try { fn(); } catch (error) { return error.reason; } return 'no error'; };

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

test('DASH template padding width and expanded URL length are capped', () => {
  const number = (media) => mpd('<AdaptationSet mimeType="video/mp4"><Representation id="v" bandwidth="1"><SegmentTemplate duration="2" initialization="i.mp4" media="' + media + '"/></Representation></AdaptationSet>');
  const at = (xml) => () => dashTracks(xml, 'https://cdn.example/m.mpd');
  assert.equal(reason(at(number('$Number%0999999999d$.m4s'))), 'template');
  assert.equal(reason(at(number('$Number%021d$.m4s'))), 'template');
  assert.equal(reason(at(number('x'.repeat(9000) + '$Number$.m4s'))), 'template');
  assert.equal(dashTracks(number('$Number%05d$.m4s'), 'https://cdn.example/m.mpd').tracks[0].segments[0], 'https://cdn.example/00001.m4s');
});

test('resolved DASH URLs are capped: base URLs, identifiers and expanded templates', () => {
  const at = (xml, url = 'https://cdn.example/m.mpd') => () => dashTracks(xml, url);
  const rep = (id, extra = '') => mpd(extra + '<AdaptationSet mimeType="video/mp4"><Representation id="' + id + '" bandwidth="1"><SegmentTemplate duration="2" initialization="i-$RepresentationID$.mp4" media="$RepresentationID$-$Number$.m4s"/></Representation></AdaptationSet>');
  assert.equal(reason(at(rep('v'.repeat(9000)))), 'url-too-long');
  assert.equal(reason(at(rep('v', '<BaseURL>' + 'b/'.repeat(4200) + '</BaseURL>'))), 'url-too-long');
  assert.equal(reason(at(rep('v'), 'https://cdn.example/' + 'd/'.repeat(4200) + 'm.mpd')), 'url-too-long');
  assert.equal(reason(at(mpd('<AdaptationSet mimeType="video/mp4"><Representation id="v" bandwidth="1"><BaseURL>' + 'f'.repeat(9000) + '.mp4</BaseURL></Representation></AdaptationSet>'))), 'url-too-long');
});

test('unterminated comments, instructions and CDATA are refused in linear time', { timeout: 5000 }, () => {
  for (const open of ['<!--', '<?', '<![CDATA[']) {
    const started = Date.now();
    assert.equal(reason(() => dashTracks('<MPD type="static">' + open.repeat(150000), 'https://cdn.example/m.mpd')), 'template', open);
    assert.ok(Date.now() - started < 1500, `${open} took ${Date.now() - started} ms`);
  }
  assert.equal(reason(() => dashTracks('<MPD>' + '<a>'.repeat(5000), 'https://cdn.example/m.mpd')), 'template', 'absurd nesting is refused');
});

test('the video choices of a manifest can be listed without planning any of them', () => {
  const xml = mpd('<AdaptationSet mimeType="video/mp4" frameRate="30000/1001"><Representation id="a" bandwidth="1000" width="1280" height="720"/><Representation id="b" bandwidth="300" width="640" height="360" frameRate="25"/><Representation id="c" bandwidth="1"/></AdaptationSet>' +
    '<AdaptationSet mimeType="audio/mp4"><Representation id="x" bandwidth="96"/></AdaptationSet>');
  assert.deepEqual(dashVariants(xml), [{ height: 720, width: 1280, frameRate: 29.97, bandwidth: 1000 }, { height: 360, width: 640, frameRate: 25, bandwidth: 300 }, { height: null, width: null, frameRate: 29.97, bandwidth: 1 }]);
  assert.deepEqual(dashVariants('<html></html>'), []);
  assert.deepEqual(dashVariants(mpd('<AdaptationSet mimeType="audio/mp4"><Representation id="x" bandwidth="96"/></AdaptationSet>')), []);
});
