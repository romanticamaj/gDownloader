import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanFolder, downloadsPath, exportFailure, isReceipt, normalizeDestination } from '../../extension/src/core/destination.mjs';

test('a subfolder of Downloads is a relative path of safe names, never a way out of Downloads', () => {
  assert.equal(cleanFolder('Videos/Talks'), 'Videos/Talks');
  assert.equal(cleanFolder('  Videos \\ Talks / '), 'Videos/Talks');
  assert.equal(cleanFolder(''), '');
  assert.equal(cleanFolder('./a//b/.'), 'a/b');
  assert.equal(cleanFolder('a:b/c?d*'), 'ab/cd');
  assert.equal(cleanFolder('CON/x'), '_CON/x', 'a name Windows reserves is made usable, not passed through');
  for (const bad of ['../x', 'a/../../b', '/etc', 'C:\\Users', '~/x', 'a/b/c/d/e', 'x'.repeat(200), '..', 'a/ .. /b']) assert.throws(() => cleanFolder(bad), /folder/, bad);
  assert.throws(() => cleanFolder(null), /folder/);
});

test('a destination is one of two kinds, and anything else stored or sent is refused', () => {
  assert.deepEqual(normalizeDestination({ backend: 'downloads', folder: 'Videos\\Talks', extra: 1 }), { backend: 'downloads', folder: 'Videos/Talks' });
  assert.deepEqual(normalizeDestination({ backend: 'downloads' }), { backend: 'downloads', folder: '' });
  assert.deepEqual(normalizeDestination({ backend: 'directory', ref: 'dir-1', path: '/Users/someone/Movies' }), { backend: 'directory', ref: 'dir-1' }, 'a reference, never a path');
  for (const bad of [null, {}, { backend: 'opfs' }, { backend: 'directory' }, { backend: 'directory', ref: '../x' }, { backend: 'downloads', folder: '../x' }, 'downloads']) assert.throws(() => normalizeDestination(bad), /destination|folder/, JSON.stringify(bad));
});

test('the name given to Chrome is the subfolder and the file name, with forward slashes', () => {
  assert.equal(downloadsPath({ backend: 'downloads', folder: '' }, 'Talk.mp4'), 'Talk.mp4');
  assert.equal(downloadsPath({ backend: 'downloads', folder: 'Videos/Talks' }, 'Talk.mp4'), 'Videos/Talks/Talk.mp4');
  assert.throws(() => downloadsPath({ backend: 'downloads', folder: '' }, 'a/b.mp4'), /name/);
  assert.throws(() => downloadsPath({ backend: 'downloads', folder: '' }, '..'), /name/);
});

test('a receipt is the destination\'s own word that the file is there: its kind, a name, the byte count, and its proof', () => {
  const job = { destination: { backend: 'downloads', folder: '' } };
  assert.equal(isReceipt({ backend: 'downloads', downloadId: 7, name: 'Talk.mp4', bytes: 10 }, job), true);
  assert.equal(isReceipt({ backend: 'downloads', name: 'Talk.mp4', bytes: 10 }, job), false, 'no download id');
  assert.equal(isReceipt({ backend: 'directory', ref: 'dir-1', name: 'Talk.mp4', bytes: 10 }, job), false, 'another destination than the job asked for');
  assert.equal(isReceipt({ backend: 'directory', ref: 'dir-1', name: 'Talk.mp4', bytes: 10 }, { destination: { backend: 'directory', ref: 'dir-1' } }), true);
  assert.equal(isReceipt({ backend: 'directory', ref: 'dir-2', name: 'Talk.mp4', bytes: 10 }, { destination: { backend: 'directory', ref: 'dir-1' } }), false);
  for (const bad of [null, { backend: 'downloads', downloadId: 7, name: '', bytes: 10 }, { backend: 'downloads', downloadId: 7, name: 'a', bytes: -1 }, { backend: 'downloads', downloadId: 7, name: 'a', bytes: 1.5 }]) assert.equal(isReceipt(bad, job), false);
});

test('why Chrome stopped a save decides what the job waits for', () => {
  assert.deepEqual(exportFailure('FILE_NO_SPACE'), { kind: 'quota', detail: 'disk' });
  assert.deepEqual(exportFailure('FILE_ACCESS_DENIED'), { kind: 'target', detail: 'access-denied' });
  assert.deepEqual(exportFailure('USER_CANCELED'), { kind: 'target', detail: 'canceled' });
  assert.deepEqual(exportFailure('FILE_NAME_TOO_LONG'), { kind: 'target', detail: 'name-too-long' });
  assert.deepEqual(exportFailure('FILE_VIRUS_INFECTED'), { kind: 'target', detail: 'blocked' });
  assert.deepEqual(exportFailure('CRASH'), { kind: 'target', detail: 'interrupted' });
  assert.deepEqual(exportFailure('SOMETHING_NEW'), { kind: 'target', detail: 'failed' });
  assert.deepEqual(exportFailure(undefined), { kind: 'target', detail: 'failed' });
});

test('where a file was saved is said in words the user can follow, with no path of this machine', async () => {
  const { receiptLabel } = await import('../../extension/src/core/destination.mjs');
  assert.equal(receiptLabel({ backend: 'downloads', downloadId: 3, name: 'Talk.mp4', folder: 'Videos/Talks', bytes: 1 }), 'Downloads/Videos/Talks/Talk.mp4');
  assert.equal(receiptLabel({ backend: 'downloads', downloadId: 3, name: 'Talk.mp4', folder: '', bytes: 1 }), 'Downloads/Talk.mp4');
  assert.equal(receiptLabel({ backend: 'directory', ref: 'dir-1', folderName: 'Movies', name: 'Talk.mp4', bytes: 1 }), 'Movies/Talk.mp4');
  assert.equal(receiptLabel({ backend: 'directory', ref: 'dir-1', name: 'Talk.mp4', bytes: 1 }), 'Talk.mp4');
  assert.equal(receiptLabel(null), null);
  assert.equal(receiptLabel({ backend: 'test' }), null);
});
