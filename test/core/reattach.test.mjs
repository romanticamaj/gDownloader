// Which of the sources a page shows now may be offered to a download that waits for its source (RESUME-02).
// Whether one is the same video is not decided here: the engine proves that against the saved parts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { offersFor, samePage } from '../../extension/src/core/reattach.mjs';

const job = (extra = {}) => ({ id: 'j1', pageUrl: 'https://site.example/watch?v=7#t=30', videoKey: '0:OLDDOC:v2:1',
  candidate: { url: 'https://cdn.example/sigOLD/a/index.m3u8', kind: 'hls', frameUrl: 'https://site.example/watch?v=7', tabId: 3, documentId: 'OLDDOC' }, ...extra });
const video = (key, options, extra = {}) => ({ key, frameUrl: 'https://site.example/watch?v=7', documentId: key.split(':')[1], state: options.length > 1 ? 'ambiguous' : 'ready', options, ...extra });
const hls = (url, extra = {}) => ({ url, kind: 'hls', evidence: 'observed', witness: 'browser', ...extra });

test('the same page is the same address without its fragment; a different query is a different page', () => {
  assert.equal(samePage('https://site.example/watch?v=7#t=30', 'https://site.example/watch?v=7'), true);
  assert.equal(samePage('https://site.example/watch?v=7', 'https://site.example/watch?v=8'), false);
  assert.equal(samePage('https://site.example/watch?v=7', 'https://other.example/watch?v=7'), false);
  assert.equal(samePage('https://site.example/watch?v=7', undefined), false);
  assert.equal(samePage('not an address', 'not an address'), false);
});

test('a source of the same kind seen on the page becomes an offer naming the tab and page load it was seen in', () => {
  const offers = offersFor(job(), [video('0:NEWDOC:v2:3', [hls('https://cdn.example/sigNEW/a/index.m3u8')])], 9);
  assert.deepEqual(offers, [{ url: 'https://cdn.example/sigNEW/a/index.m3u8', kind: 'hls', frameUrl: 'https://site.example/watch?v=7', evidence: 'observed', witness: 'browser', tabId: 9, documentId: 'NEWDOC' }]);
});

test('the address the job already has, another kind of source, and anything that is not a web address are not offers', () => {
  const offers = offersFor(job(), [video('0:NEWDOC:v2:1', [
    hls('https://cdn.example/sigOLD/a/index.m3u8'),
    { url: 'https://cdn.example/sigNEW/a/clip.mp4', kind: 'file', evidence: 'declared' },
    hls('blob:https://site.example/1234'),
    hls('https://cdn.example/sigNEW/a/index.m3u8'),
  ])], 9);
  assert.deepEqual(offers.map((offer) => offer.url), ['https://cdn.example/sigNEW/a/index.m3u8']);
  assert.deepEqual(offersFor(job(), [], 9), []);
  assert.deepEqual(offersFor(job(), [video('0:NEWDOC:v2:1', [], { state: 'unsupported' })], 9), []);
});

test('where a video sits on the page decides nothing: every candidate of the page is offered, each once, and the saved bytes choose', () => {
  // Measured in Chromium: after a reload the elements are numbered in the order they start playing, and a
  // playlist the page loaded is listed under every element it could belong to. Neither says which video is which.
  const page = [
    video('0:NEWDOC:v1:1', [hls('https://cdn.example/s/one.m3u8')]),
    video('0:NEWDOC:v2:4', [hls('https://cdn.example/s/two.m3u8'), hls('https://cdn.example/s/one.m3u8')]),
    video('1:FRAME:v2:1', [hls('https://cdn.example/s/framed.m3u8')]),
  ];
  const offers = offersFor(job(), page, 9);
  assert.deepEqual(offers.map((offer) => offer.url), ['https://cdn.example/s/one.m3u8', 'https://cdn.example/s/two.m3u8', 'https://cdn.example/s/framed.m3u8']);
  assert.ok(offers.every((offer) => !('place' in offer)));
  assert.deepEqual(offersFor(job({ videoKey: 'anything' }), page, 9), offers);
  const many = Array.from({ length: 30 }, (_, i) => video(`0:NEWDOC:v${10 + i}:1`, [hls(`https://cdn.example/s/${i}.m3u8`)]));
  assert.equal(offersFor(job(), many, 9).length, 16, 'a page with very many is cut off somewhere');
});
