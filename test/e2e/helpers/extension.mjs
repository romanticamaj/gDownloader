// Loads the unpacked extension into Playwright's Chromium with a fresh profile.
// Extensions only load in a persistent context with the full `chromium` channel.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const extensionDir = path.join(repoRoot, 'extension');

export async function launchExtension({ profile, downloadsPath } = {}) {
  const ownsProfile = !profile;
  const userDataDir = profile || fs.mkdtempSync(path.join(os.tmpdir(), 'gdl-profile-'));
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium', headless: !process.env.GD_HEADED, acceptDownloads: true, downloadsPath,
    args: [`--disable-extensions-except=${extensionDir}`, `--load-extension=${extensionDir}`],
  });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const id = new URL(worker.url()).host;
  const problems = [];
  // Errors on the extension's own pages. Web pages under test may log whatever they like.
  const own = (page) => page.url().startsWith(`chrome-extension://${id}/`);
  const watch = (page) => {
    page.on('pageerror', (error) => { if (own(page)) problems.push(`pageerror: ${error.message}`); });
    page.on('console', (message) => { if (own(page) && message.type() === 'error') problems.push(`console: ${message.text()}`); });
  };
  worker.on('console', (message) => { if (message.type() === 'error') problems.push(`worker: ${message.text()}`); });
  context.on('page', watch);
  context.pages().forEach(watch);
  return {
    context, id, worker, problems, userDataDir,
    url: (file) => `chrome-extension://${id}/${file}`,
    async open(file) { const page = await context.newPage(); await page.goto(`chrome-extension://${id}/${file}`); return page; },
    async close() { await context.close(); if (ownsProfile) fs.rmSync(userDataDir, { recursive: true, force: true }); },
  };
}
