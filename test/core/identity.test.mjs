import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hasMedia, layoutOf, planKey, probeUnits, resumeDecision } from '../../extension/src/core/identity.mjs';

const track = (prefix, suffix = '') => ({ kind: 'muxed', container: 'ts', init: null, duration: 12,
  segments: [0, 1, 2].map((n) => `${prefix}seg-${n}.ts${suffix}`), info: { height: 720, bandwidth: 2000000 } });
const plan = (prefix, suffix) => ({ type: 'hls', duration: 12, tracks: [track(prefix, suffix)] });

test('layout identity ignores where the signature lives: query, host or any directory', () => {
  const base = planKey(plan('https://a.example/v/TOKEN1/720/'));
  assert.ok(typeof base === 'string' && base.includes('seg-0.ts'), 'the key describes the layout');
  assert.equal(planKey(plan('https://a.example/v/TOKEN2/720/')), base, 'directory above the rendition');
  assert.equal(planKey(plan('https://a.example/v/720/TOKEN3/')), base, 'directory directly above the segments');
  assert.equal(planKey(plan('https://b.example/v/TOKEN1/720/')), base, 'host');
  assert.equal(planKey(plan('https://a.example/v/TOKEN1/720/', '?sig=abc&exp=1')), base, 'query');
});

test('a different rendition, segment list, order, range or duration is a different layout', () => {
  const base = plan('https://a.example/v/t/');
  const key = planKey(base);
  const changed = (edit) => { const copy = structuredClone(base); edit(copy.tracks[0], copy); return planKey(copy); };
  assert.notEqual(changed((t) => { t.info.height = 1080; }), key);
  assert.notEqual(changed((t) => { t.segments.pop(); }), key);
  assert.notEqual(changed((t) => { t.segments.reverse(); }), key);
  assert.notEqual(changed((t) => { t.duration = 13; }), key);
  assert.notEqual(changed((t) => { t.container = 'fmp4'; t.init = 'https://a.example/v/t/init.mp4'; }), key);
  assert.notEqual(changed((t) => { t.segments = t.segments.map((url, i) => ({ url, offset: i * 10, length: 10 })); }), key);
});

test('byte-range and whole-file tracks have a layout too', () => {
  const ranged = { kind: 'video', container: 'fmp4', init: { url: 'https://a.example/t1/main.mp4', offset: 0, length: 100 },
    segments: [{ url: 'https://a.example/t1/main.mp4', offset: 100, length: 500 }] };
  assert.deepEqual(layoutOf(ranged), ['main.mp4@0+100', 'main.mp4@100+500']);
  assert.deepEqual(layoutOf({ kind: 'video', container: 'fmp4', file: 'https://a.example/x/t9/whole.mp4?s=1' }), ['whole.mp4']);
  assert.deepEqual(layoutOf(track('https://a.example/v/t/')), ['seg-0.ts', 'seg-1.ts', 'seg-2.ts']);
});

test('content probes compare media, the latest saved part first: a shared opening or a shared init segment proves nothing', () => {
  const two = { tracks: [track('https://a.example/v/'), track('https://a.example/a/')] };
  // One part per track within the budget: the highest saved one.
  assert.deepEqual(probeUnits(two, [[1, 2], [0]]), [{ track: 0, unit: 2 }, { track: 1, unit: 0 }]);
  assert.deepEqual(probeUnits(two, [[], [2]]), [{ track: 1, unit: 2 }]);
  assert.deepEqual(probeUnits(two, [[1], [0]], { budget: 1 }), [{ track: 0, unit: 1 }]);
  assert.deepEqual(probeUnits(two, [[], []]), []);
  // One track: the latest saved part and the earliest, so two videos that open alike are told apart.
  const one = { tracks: [track('https://a.example/v/')] };
  assert.deepEqual(probeUnits(one, { 0: [0, 1, 2, 5] }), [{ track: 0, unit: 5 }, { track: 0, unit: 0 }]);
  assert.deepEqual(probeUnits(one, { 0: [3] }), [{ track: 0, unit: 3 }]);
  // With an init segment, unit 0 is the init: it is not media and is passed over while media is saved.
  const mapped = { tracks: [{ ...track('https://a.example/v/'), init: 'https://a.example/v/init.mp4' }] };
  assert.deepEqual(probeUnits(mapped, { 0: [0, 1, 2, 3] }), [{ track: 0, unit: 3 }, { track: 0, unit: 1 }]);
  assert.deepEqual(probeUnits(mapped, { 0: [0, 2] }), [{ track: 0, unit: 2 }]);
  // Only the init saved: it is still compared, so a changed init is noticed, but it counts as no saved media.
  assert.deepEqual(probeUnits(mapped, { 0: [0] }), [{ track: 0, unit: 0 }]);
  assert.equal(hasMedia(mapped.tracks.map((item) => Boolean(item.init)), { 0: [0] }), false);
  assert.equal(hasMedia(mapped.tracks.map((item) => Boolean(item.init)), { 0: [0, 1] }), true);
  assert.equal(hasMedia([false], { 0: [0] }), true);
  assert.equal(hasMedia([false, true], { 0: [], 1: [0] }), false);
  assert.equal(hasMedia([false], {}), false);
  assert.equal(hasMedia(null, { 0: [0, 1] }), false, 'without knowing the layout nothing is taken for media');
});

test('committed work is reused only with an equal layout and a matching content probe', () => {
  assert.deepEqual(resumeDecision({ storedKey: 'k', freshKey: 'k', committed: 3, probes: [true] }), { action: 'resume' });
  assert.deepEqual(resumeDecision({ storedKey: 'k', freshKey: 'k', committed: 0, probes: [] }), { action: 'resume' });
  assert.deepEqual(resumeDecision({ storedKey: 'k', freshKey: 'other', committed: 3, probes: [true] }), { action: 'restart', reason: 'layout-changed' });
  assert.deepEqual(resumeDecision({ storedKey: 'k', freshKey: 'k', committed: 3, probes: [true, false] }), { action: 'restart', reason: 'content-changed' });
  assert.deepEqual(resumeDecision({ storedKey: 'k', freshKey: 'k', committed: 3, probes: [] }), { action: 'restart', reason: 'no-proof' });
});
