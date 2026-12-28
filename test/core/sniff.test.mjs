import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sniffBytes, sniffManifest } from '../../extension/src/core/sniff.mjs';

test('manifests are recognized by content, whatever the name or MIME label says', () => {
  assert.equal(sniffManifest('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1\na.m3u8\n'), 'hls-master');
  assert.equal(sniffManifest('\uFEFF  #EXTM3U\n#EXTINF:2,\na.ts\n'), 'hls-media');
  assert.equal(sniffManifest('<?xml version="1.0"?>\n<!-- x -->\n<MPD xmlns="urn:mpeg:dash:schema:mpd:2011"></MPD>'), 'dash');
  assert.equal(sniffManifest('<!doctype html><title>Sign in</title>'), null);
  assert.equal(sniffManifest(''), null);
});

test('the first bytes of a response decide between a manifest and a media file', () => {
  const bytes = (text) => new TextEncoder().encode(text);
  assert.equal(sniffBytes(bytes('#EXTM3U\n#EXTINF:1,\na.ts\n')), 'hls-media');
  assert.equal(sniffBytes(bytes('<MPD type="static">')), 'dash');
  assert.equal(sniffBytes(new Uint8Array([0, 0, 0, 24, 0x66, 0x74, 0x79, 0x70])), null);
  assert.equal(sniffBytes(new Uint8Array([0x47, 0x40, 0x00, 0x10])), null);
  assert.equal(sniffBytes(new Uint8Array(0)), null);
});

test('a hostile prolog of many comments is rejected in linear time', () => {
  const body = '<?xml version="1.0"?>' + '<!-- x -->'.repeat(40000) + '<!-- unterminated';
  const started = performance.now();
  assert.equal(sniffManifest(body), null);
  assert.equal(sniffManifest('<!--a--><!--b-->\n<MPD>'), 'dash');
  assert.equal(sniffManifest('<?xml version="1.0"?><!--a--> <html>'), null);
  assert.ok(performance.now() - started < 250, `took ${Math.round(performance.now() - started)} ms`);
});
