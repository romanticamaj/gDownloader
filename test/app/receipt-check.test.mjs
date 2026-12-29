import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileState } from '../../extension/src/app/receipt-check.mjs';
import { fakeDirectory } from '../helpers/fake-opfs.mjs';

const downloads = (items, { granted = true } = {}) => ({ permissions: { contains: async () => granted },
  downloads: { search: async ({ id }) => (items[id] ? [{ id, ...items[id] }] : []) } });

test('a file Chrome saved is present, gone, or not known — never a failed download', async () => {
  const chrome = downloads({ 1: { exists: true, state: 'complete' }, 2: { exists: false, state: 'complete' } });
  const receipt = (downloadId) => ({ backend: 'downloads', downloadId, name: 'Talk.mp4', bytes: 10 });
  assert.equal(await fileState({ chrome }, receipt(1)), 'present');
  assert.equal(await fileState({ chrome }, receipt(2)), 'missing');
  assert.equal(await fileState({ chrome }, receipt(3)), 'unknown', 'Chrome no longer lists the download: nothing can be said');
  assert.equal(await fileState({ chrome: downloads({ 1: { exists: false } }, { granted: false }) }, receipt(1)), 'unknown', 'without the permission Chrome is not asked');
  assert.equal(await fileState({ chrome: { permissions: { contains: async () => true }, downloads: { search: async () => { throw new Error('gone'); } } } }, receipt(1)), 'unknown');
});

test('a file in a chosen folder is looked for only when the folder may be read; otherwise nothing is claimed', async () => {
  const dir = Object.assign(fakeDirectory(), { permission: 'granted', queryPermission: async () => dir.permission });
  dir.plant('Talk.mp4', [1, 2, 3]);
  const handles = { get: async (ref) => (ref === 'dir-1' ? dir : null) };
  const receipt = (name, ref = 'dir-1') => ({ backend: 'directory', ref, name, bytes: 3 });
  assert.equal(await fileState({ handles }, receipt('Talk.mp4')), 'present');
  assert.equal(await fileState({ handles }, receipt('Moved.mp4')), 'missing');
  assert.equal(await fileState({ handles }, receipt('Talk.mp4', 'dir-9')), 'unknown', 'the folder is no longer remembered');
  dir.permission = 'prompt';
  assert.equal(await fileState({ handles }, receipt('Moved.mp4')), 'unknown', 'asking would need a click; the list does not ask');
  assert.equal(await fileState({ handles }, null), 'unknown');
  assert.equal(await fileState({ handles }, { backend: 'test' }), 'unknown');
});
