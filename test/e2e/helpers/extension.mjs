// Loads the unpacked extension into Playwright's Chromium with a fresh profile.
// Extensions only load in a persistent context with the full `chromium` channel.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';

export const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const extensionDir = path.join(repoRoot, 'extension');

/** Host patterns for the mock site's two origins. */
// An extension page that runs no engine of its own. Tests that build an engine, write staged files or take the
// engine's lock by hand work here: on the downloads page they would be competing with the real engine.
export const BENCH = 'panel.html';
export const MOCK_HOSTS = ['http://127.0.0.1/*', 'http://localhost/*'];

// Chrome's permission prompt is browser UI that automation cannot press. To test what
// the extension does once a site is allowed, `hosts` loads a copy whose manifest already
// holds those host permissions. The prompt itself is on the owner's manual checklist.
// `without` drops install-time permissions from the copy, to measure what the browser does when one is absent.
export function patched({ hosts, without, add }) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdl-ext-'));
  fs.cpSync(extensionDir, dir, { recursive: true });
  const file = path.join(dir, 'manifest.json');
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (hosts) manifest.host_permissions = hosts;
  if (without) manifest.permissions = manifest.permissions.filter((name) => !without.includes(name));
  // `add` grants optional permissions up front: their prompt, like the one for sites, cannot be pressed by automation.
  if (add) manifest.permissions = [...new Set([...manifest.permissions, ...add])];
  fs.writeFileSync(file, JSON.stringify(manifest, null, 2));
  return dir;
}

// `dir` loads an already prepared copy: the extension's id comes from its path, so a test that restarts the
// browser and expects to find its storage again must load the same directory both times.
// `saveTo` makes Chrome itself name and place downloads, in that folder, as it does for a user. (Playwright
// otherwise has the browser save every download under a random name.) The folder is set as the profile's
// own download folder before the first start, so nothing lands in this machine's Downloads.
export async function launchExtension({ profile, downloadsPath, hosts, without, dir, saveTo, args = [] } = {}) {
  const ownsProfile = !profile;
  const userDataDir = profile || fs.mkdtempSync(path.join(os.tmpdir(), 'gdl-profile-'));
  const preferences = path.join(userDataDir, 'Default/Preferences');
  if (saveTo && !fs.existsSync(preferences)) {
    fs.mkdirSync(path.dirname(preferences), { recursive: true });
    fs.writeFileSync(preferences, JSON.stringify({ download: { default_directory: saveTo, prompt_for_download: false } }));
  }
  const copied = !dir && Boolean(hosts || without);
  const loaded = dir ?? (copied ? patched({ hosts, without }) : extensionDir);
  const context = await chromium.launchPersistentContext(userDataDir, {
    channel: 'chromium', headless: !process.env.GD_HEADED, acceptDownloads: true, downloadsPath,
    args: [`--disable-extensions-except=${loaded}`, `--load-extension=${loaded}`, ...args],
  });
  if (saveTo) await (await context.browser().newBrowserCDPSession()).send('Browser.setDownloadBehavior', { behavior: 'default' });
  const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
  const id = new URL(worker.url()).host;
  // The worker target exists before its module has finished registering listeners. A page opened
  // in that instant (only possible right after install) would have its first responses missed.
  for (let tries = 0; tries < 100; tries += 1) {
    if (await worker.evaluate(() => chrome.webRequest.onHeadersReceived.hasListeners()).catch(() => false)) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  // With site access, the page scripts are registered shortly after install; pages opened before that would lack them.
  for (let tries = 0; hosts && tries < 100; tries += 1) {
    if (await worker.evaluate(async () => (await chrome.scripting.getRegisteredContentScripts()).length > 0).catch(() => false)) break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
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
    /** Open one of the extension's pages and wait until its own script has drawn it, so a test never draws under it. */
    async open(file) {
      const page = await context.newPage();
      await page.goto(`chrome-extension://${id}/${file}`);
      await page.waitForFunction(() => { const root = document.querySelector('#app, #panel'); return !root || (root.dataset.ready === 'true' && root.dataset.settled !== 'false'); });
      return page;
    },
    /** Stop the service worker, as Chrome does when it has been idle. Resolves true once it is gone. */
    async stopWorker(app) {
      const cdp = await context.newCDPSession(app);
      const workers = async () => (await cdp.send('Target.getTargets')).targetInfos.filter((target) => target.type === 'service_worker' && target.url.includes(id));
      for (const target of await workers()) await cdp.send('Target.closeTarget', { targetId: target.targetId });
      for (let tries = 0; tries < 50 && (await workers()).length; tries += 1) await new Promise((r) => setTimeout(r, 100));
      const gone = (await workers()).length === 0;
      return { gone, running: async () => (await workers()).length > 0 };
    },
    /** Tab id of a web page, as the extension sees it. `app` is any open extension page. */
    async tabId(app, page) {
      await page.bringToFront();
      const id = await app.evaluate(async () => (await chrome.tabs.query({ active: true, lastFocusedWindow: true }))[0]?.id);
      return id;
    },
    async close() {
      await context.close();
      if (ownsProfile) fs.rmSync(userDataDir, { recursive: true, force: true });
      if (copied) fs.rmSync(loaded, { recursive: true, force: true });
    },
  };
}

/** Poll from the test's side until `check(value)` holds; returns the last value either way, for the assertion that follows. */
export async function eventually(read, check, ms = 8000) {
  let value;
  for (const end = Date.now() + ms; ;) {
    value = await read();
    if (check(value) || Date.now() > end) return value;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}
