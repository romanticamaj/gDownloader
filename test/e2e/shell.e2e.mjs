import { test } from 'node:test';
import assert from 'node:assert/strict';
import { launchExtension } from './helpers/extension.mjs';

test('the unpacked extension loads with a running service worker and no errors', async () => {
  const ext = await launchExtension();
  try {
    assert.match(ext.id, /^[a-p]{32}$/);
    const app = await ext.open('app.html');
    await app.waitForSelector('#app[data-ready="true"]');
    const manifest = await app.evaluate(() => chrome.runtime.getManifest());
    assert.equal(manifest.manifest_version, 3);
    assert.deepEqual(manifest.host_permissions ?? [], [], 'no site access is requested at install');
    const panel = await ext.open('panel.html');
    await panel.waitForSelector('#panel[data-ready="true"]');
    assert.deepEqual(ext.problems, []);
  } finally { await ext.close(); }
});

const waitFor = async (check, ms = 5000) => {
  for (const end = Date.now() + ms; Date.now() < end; ) { if (check()) return; await new Promise((r) => setTimeout(r, 50)); }
  throw new Error('condition not met in time');
};

test('the panel opens the downloads page once and focuses it afterwards', async () => {
  const ext = await launchExtension();
  try {
    const panel = await ext.open('panel.html');
    const appTabs = () => ext.context.pages().filter((page) => page.url().startsWith(ext.url('app.html')));
    await panel.click('#open-app');
    await waitFor(() => appTabs().length === 1);
    await panel.bringToFront();
    await panel.click('#open-app');
    await panel.waitForTimeout(500);
    assert.equal(appTabs().length, 1);
    assert.deepEqual(ext.problems, []);
  } finally { await ext.close(); }
});
