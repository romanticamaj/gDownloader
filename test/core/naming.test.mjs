import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileName, reserveName, sanitizeTitle, suggestTitle } from '../../extension/src/core/naming.mjs';

const context = { date: '20261229', id: 'a1b2c3' };

test('a title tied to the video beats page-level titles, and provenance is kept', () => {
  const pick = suggestTitle([
    { from: 'page-title', value: 'Site — Home' },
    { from: 'og-title', value: 'Two talks' },
    { from: 'video-object', value: 'Talk B', matchesVideo: true },
    { from: 'video-object', value: 'Talk A', matchesVideo: false },
  ], context);
  assert.deepEqual(pick, { title: 'Talk B', from: 'video-object', confidence: 'high' });
  assert.deepEqual(suggestTitle([{ from: 'caption', value: ' Lecture 3 ' }, { from: 'og-title', value: 'Course' }], context),
    { title: 'Lecture 3', from: 'caption', confidence: 'medium' });
  assert.deepEqual(suggestTitle([{ from: 'page-title', value: 'Course' }], context),
    { title: 'Course', from: 'page-title', confidence: 'low' });
});

test('identifiers and empty values are not titles; the fallback is deterministic', () => {
  const fallback = { title: 'video-20261229-a1b2c3', from: 'fallback', confidence: 'none' };
  assert.deepEqual(suggestTitle([], context), fallback);
  assert.deepEqual(suggestTitle([{ from: 'url', value: '3f2b8c1e-9a4d-4c1b-8f6e-2d7a9b0c1e5f' },
    { from: 'url', value: 'index' }, { from: 'element-label', value: '   ' }, { from: 'url', value: 'nAKPh7686lQwErTy' }], context), fallback);
  assert.equal(suggestTitle([{ from: 'url', value: 'spring-concert-2026' }], context).title, 'spring-concert-2026');
});

test('titles are made safe for every supported filesystem while keeping readable Unicode', () => {
  assert.equal(sanitizeTitle('  第 3 課：介紹/總覽  '), '第 3 課：介紹 總覽');
  assert.equal(sanitizeTitle('../../etc/passwd'), 'etc passwd');
  assert.equal(sanitizeTitle('a<b>c:d"e|f?g*h\\i'), 'a b c d e f g h i');
  assert.equal(sanitizeTitle('line\u0000one\r\ntwo\u202Eevil'), 'lineone twoevil');
  assert.equal(sanitizeTitle('CON'), 'CON_');
  assert.equal(sanitizeTitle('lpt1.backup'), 'lpt1.backup_');
  assert.equal(sanitizeTitle('trailing dots... '), 'trailing dots');
  assert.equal(sanitizeTitle('...'), '');
  assert.equal([...sanitizeTitle('字'.repeat(300))].length, 120);
  assert.equal(sanitizeTitle('e\u0301'), '\u00e9');
});

test('the suffix comes from the output container, not from the title', () => {
  assert.equal(fileName('My talk', 'mp4', context), 'My talk.mp4');
  assert.equal(fileName('clip.m3u8', 'mp4', context), 'clip.mp4');
  assert.equal(fileName('song.MP4', 'm4a', context), 'song.m4a');
  assert.equal(fileName('v1.2 release notes', 'mp4', context), 'v1.2 release notes.mp4');
  assert.equal(fileName('///', 'ts', context), 'video-20261229-a1b2c3.ts');
  assert.throws(() => fileName('x', 'exe', context), /container/);
});

test('names are reserved across jobs and existing files without overwriting, ignoring case', () => {
  const taken = new Set(['Talk.mp4', 'talk (2).mp4']);
  assert.equal(reserveName('Other.mp4', taken), 'Other.mp4');
  assert.equal(reserveName('TALK.mp4', taken), 'TALK (3).mp4');
  assert.equal(reserveName('Talk.mp4', taken), 'Talk (4).mp4');
  assert.ok(taken.has('talk (4).mp4') || [...taken].some((n) => n.toLowerCase() === 'talk (4).mp4'));
});
