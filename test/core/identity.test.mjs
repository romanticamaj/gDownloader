import { test } from 'node:test';
import assert from 'node:assert/strict';
import { layoutOf, planKey, probeUnits, resumeDecision } from '../../extension/src/core/identity.mjs';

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

test('content probes pick the first committed unit of each track, within a budget', () => {
  const two = { tracks: [track('https://a.example/v/'), track('https://a.example/a/')] };
  assert.deepEqual(probeUnits(two, [[1, 2], [0]]), [{ track: 0, unit: 1 }, { track: 1, unit: 0 }]);
  assert.deepEqual(probeUnits(two, [[], [2]]), [{ track: 1, unit: 2 }]);
  assert.deepEqual(probeUnits(two, [[1], [0]], { budget: 1 }), [{ track: 0, unit: 1 }]);
  assert.deepEqual(probeUnits(two, [[], []]), []);
});

test('committed work is reused only with an equal layout and a matching content probe', () => {
  assert.deepEqual(resumeDecision({ storedKey: 'k', freshKey: 'k', committed: 3, probes: [true] }), { action: 'resume' });
  assert.deepEqual(resumeDecision({ storedKey: 'k', freshKey: 'k', committed: 0, probes: [] }), { action: 'resume' });
  assert.deepEqual(resumeDecision({ storedKey: 'k', freshKey: 'other', committed: 3, probes: [true] }), { action: 'restart', reason: 'layout-changed' });
  assert.deepEqual(resumeDecision({ storedKey: 'k', freshKey: 'k', committed: 3, probes: [true, false] }), { action: 'restart', reason: 'content-changed' });
  assert.deepEqual(resumeDecision({ storedKey: 'k', freshKey: 'k', committed: 3, probes: [] }), { action: 'restart', reason: 'no-proof' });
});
