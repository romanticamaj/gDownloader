import { test } from 'node:test';
import assert from 'node:assert/strict';
import { assemblyRecipe, createTimelineGuard, summarizeAssembly } from '../../extension/src/core/assembly.mjs';

const track = (extra) => ({ kind: 'muxed', container: 'ts', units: 3, init: false, whole: false, info: {}, duration: 12, ...extra });

test('a plain file is joined as it is; everything else is rewrapped as MP4 without re-encoding', () => {
  assert.deepEqual(assemblyRecipe({ type: 'file', duration: null, tracks: [track({ container: 'webm', units: 4, whole: true })] }), { action: 'join', inputs: [0], container: 'webm', fallback: null });
  assert.deepEqual(assemblyRecipe({ type: 'hls', duration: 12, tracks: [track()] }), { action: 'remux', inputs: [0], container: 'mp4', audioOnly: false, fallback: null });
  assert.deepEqual(assemblyRecipe({ type: 'dash', duration: 12, tracks: [track({ kind: 'video', container: 'fmp4', init: true }), track({ kind: 'audio', container: 'fmp4', init: true })] }),
    { action: 'remux', inputs: [0, 1], container: 'mp4', audioOnly: false, fallback: null });
});

test('one fragmented-MP4 track can always be delivered: if rewrapping fails, its parts in order are already a playable file', () => {
  assert.deepEqual(assemblyRecipe({ type: 'hls', duration: 12, tracks: [track({ container: 'fmp4', init: true })] }).fallback, { action: 'join', inputs: [0], container: 'mp4' });
  assert.equal(assemblyRecipe({ type: 'hls', duration: 12, tracks: [track()] }).fallback, null, 'a transport stream is never handed over as it is');
  assert.equal(assemblyRecipe({ type: 'dash', duration: 12, tracks: [track({ kind: 'video', container: 'fmp4' }), track({ kind: 'audio', container: 'fmp4' })] }).fallback, null, 'two tracks need merging');
});

test('audio only: always rewrapped, as M4A, and only the audio track is read when it is separate', () => {
  assert.deepEqual(assemblyRecipe({ type: 'hls', duration: 12, tracks: [track()] }, { audioOnly: true }), { action: 'remux', inputs: [0], container: 'm4a', audioOnly: true, fallback: null });
  assert.deepEqual(assemblyRecipe({ type: 'dash', duration: 12, tracks: [track({ kind: 'video' }), track({ kind: 'audio' })] }, { audioOnly: true }).inputs, [1]);
  assert.deepEqual(assemblyRecipe({ type: 'file', duration: null, tracks: [track({ container: 'mp4', whole: true })] }, { audioOnly: true }), { action: 'remux', inputs: [0], container: 'm4a', audioOnly: true, fallback: null });
});

test('a layout with nothing in it, or of an unknown shape, is refused', () => {
  assert.throws(() => assemblyRecipe({ type: 'hls', tracks: [] }), /layout/);
  assert.throws(() => assemblyRecipe(null), /layout/);
  assert.throws(() => assemblyRecipe({ type: 'dash', tracks: [track({ kind: 'video' })] }, { audioOnly: true }), /audio/);
});

test('packets that would run the timeline backwards are left out and counted, with the largest step back', () => {
  const audio = createTimelineGuard();
  const kept = [0, 0.02, 0.04, 0.03, 0.035, 0.06, 0.08].filter((time) => audio.accept(time, 'key'));
  assert.deepEqual(kept, [0, 0.02, 0.04, 0.06, 0.08]);
  assert.deepEqual(audio.summary(), { packets: 5, dropped: 2, largestBack: 0.01 });

  // Video: within a group, frames are stored out of display order, which is not a step back.
  const video = createTimelineGuard();
  const frames = [[0, 'key'], [0.12, 'delta'], [0.04, 'delta'], [0.08, 'delta'], [0.16, 'key'], [0.28, 'delta'], [0.2, 'delta'],
    // A group that starts before the previous one ended: the whole group is left out, since its later frames need its first.
    [0.1, 'key'], [0.3, 'delta'], [0.14, 'delta'],
    [0.32, 'key'], [0.36, 'delta']];
  assert.deepEqual(frames.filter(([time, type]) => video.accept(time, type)).map(([time]) => time), [0, 0.12, 0.04, 0.08, 0.16, 0.28, 0.2, 0.32, 0.36]);
  assert.deepEqual(video.summary(), { packets: 9, dropped: 3, largestBack: 0.18 });

  const late = createTimelineGuard();
  assert.equal(late.accept(1, 'delta'), false, 'nothing can be shown before the first key frame');
  assert.equal(late.accept(1.1, 'key'), true);
  assert.deepEqual(late.summary(), { packets: 1, dropped: 1, largestBack: 0 });
});

test('the result is summed up: corrections by count and largest step, and whether the lengths agree', () => {
  const clean = summarizeAssembly({ expectedDuration: 12, tracks: [{ type: 'video', duration: 12.0, packets: 360, dropped: 0, largestBack: 0 }, { type: 'audio', duration: 12.03, packets: 564, dropped: 0, largestBack: 0 }] });
  assert.deepEqual(clean, { duration: 12.03, corrections: { count: 0, largestSeconds: 0 }, durationMatches: true, tracksAgree: true });
  const fixed = summarizeAssembly({ expectedDuration: 12, tracks: [{ type: 'video', duration: 11.86, packets: 360, dropped: 0, largestBack: 0 }, { type: 'audio', duration: 11.86, packets: 558, dropped: 9, largestBack: 0.03 }] });
  assert.deepEqual(fixed.corrections, { count: 9, largestSeconds: 0.03 });
  assert.equal(fixed.durationMatches, true, 'a fraction of a second on a playlist\'s rounded figure is not a mismatch');
  const short = summarizeAssembly({ expectedDuration: 3600, tracks: [{ type: 'video', duration: 3000, packets: 1, dropped: 0, largestBack: 0 }, { type: 'audio', duration: 3590, packets: 1, dropped: 0, largestBack: 0 }] });
  assert.deepEqual([short.durationMatches, short.tracksAgree], [true, false], 'the file is as long as promised, but its picture ends ten minutes early');
  assert.equal(summarizeAssembly({ expectedDuration: 3600, tracks: [{ type: 'video', duration: 3000, packets: 1, dropped: 0, largestBack: 0 }] }).durationMatches, false);
  assert.equal(summarizeAssembly({ expectedDuration: null, tracks: [{ type: 'audio', duration: 5, packets: 1, dropped: 0, largestBack: 0 }] }).durationMatches, null, 'nothing was promised');
});
