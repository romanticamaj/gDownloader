import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadDestination, saveDestination } from '../../extension/src/app/destination-prefs.mjs';
import { fakeStorageArea } from '../helpers/fake-opfs.mjs';

test('the default place to save is Chrome\'s Downloads until the user chooses otherwise, and what is stored is checked on the way in and out', async () => {
  const storage = fakeStorageArea();
  assert.deepEqual(await loadDestination(storage), { backend: 'downloads', folder: '' });
  await saveDestination(storage, { backend: 'downloads', folder: 'Videos\\Talks' });
  assert.deepEqual(await loadDestination(storage), { backend: 'downloads', folder: 'Videos/Talks' });
  await saveDestination(storage, { backend: 'directory', ref: 'dir-1', path: '/Users/someone/Movies' });
  assert.deepEqual(await loadDestination(storage), { backend: 'directory', ref: 'dir-1' });
  assert.equal(JSON.stringify([...storage.data.values()]).includes('someone'), false, 'no path is stored');
  await assert.rejects(() => saveDestination(storage, { backend: 'downloads', folder: '../x' }), /folder/);
  assert.deepEqual(await loadDestination(storage), { backend: 'directory', ref: 'dir-1' }, 'a refused change leaves the setting as it was');
  await storage.set({ 'destination.default': { backend: 'downloads', folder: '/etc' } });
  assert.deepEqual(await loadDestination(storage), { backend: 'downloads', folder: '' }, 'a stored value that is not usable falls back to the default, not to an error');
});
