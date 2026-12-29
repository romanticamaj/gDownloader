// Survey of public demo pages with the extension itself (release gate R7). Not part of CI: it needs the
// network and pages that other people run, so its result is a record of one day, not a promise.
//
//   node test/survey/run.mjs [--only <name>] [--out report.json]
//
// For each page: open it in Playwright's Chromium with the unpacked extension (site access already given
// in a copy of the manifest, since the browser's permission question cannot be pressed by automation),
// try to start playback, open the panel for that tab and write down what it lists. Where the media is
// published for testing or openly licensed, the lowest quality offered is downloaded through the product,
// the saved file is probed and decoded in full, and then it is deleted. Nothing is signed in to, no cookie
// or media is kept, and addresses are recorded without their query strings.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { decodeErrors, hasFfmpeg, probe } from '../helpers/media-fixtures.mjs';
import { eventually, launchExtension, patched } from '../e2e/helpers/extension.mjs';

const MAX_BYTES = 400 * 1024 * 1024; // larger than this is listed, not downloaded
const click = (selector) => async (page) => { await page.locator(selector).first().click({ timeout: 8000 }); };

/** download: whether the media is published for testing or openly licensed, so that saving a copy for a check is in order. */
export const PAGES = [
  { name: 'hls-js-demo', type: 'Player demo: MediaSource + HLS (MPEG-TS), five qualities', url: 'https://hlsjs.video-dev.org/demo/', download: true },
  { name: 'vendor-hls-example', type: 'Vendor example page: HLS with byte ranges, alternate sound and key-frame playlists', url: 'https://developer.apple.com/streaming/examples/basic-stream-osx-ios5.html', download: true },
  { name: 'dash-reference', type: 'DASH reference player (after pressing Load)', url: 'https://reference.dashif.org/dash.js/latest/samples/dash-if-reference-player/index.html', download: true,
    prepare: async (page) => { await page.locator('button:has-text("Load")').first().click({ timeout: 20000 }); } },
  { name: 'standards-demo', type: 'Standards body demo: plain MP4 on another host than the page', url: 'https://www.w3.org/2010/05/video/mediaevents.html', download: true },
  { name: 'docs-iframe', type: 'Documentation page: example in a frame of another origin (WebM)', url: 'https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Elements/video', download: true },
  { name: 'tutorial-mp4', type: 'Tutorial page: plain MP4 with <source> children', url: 'https://www.w3schools.com/html/html5_video.asp', download: true },
  { name: 'media-wiki-file', type: 'Media wiki file page: player built on a click, transcoded WebM', url: 'https://commons.wikimedia.org/wiki/File:Big_Buck_Bunny_4K.webm', download: true,
    prepare: click('.mw-tmh-player, .mw-tmh-play, video') },
  { name: 'archive-item', type: 'Archive item page: MP4 inside shadow roots', url: 'https://archive.org/details/BigBuckBunny_124', download: true, waitMs: 900000 },
  { name: 'file-in-tab', type: 'A media file opened directly in a tab', url: 'https://media.w3.org/2010/05/sintel/trailer.mp4', download: true },
  { name: 'shaka-demo', type: 'Player demo: DASH chosen by address', url: 'https://shaka-player-demo.appspot.com/demo/#asset=https://storage.googleapis.com/shaka-demo-assets/angel-one/dash.mpd;play', download: true },
  { name: 'player-site', type: 'Player library home page (listing only)', url: 'https://videojs.com/', download: false, prepare: click('.vjs-big-play-button, video') },
  { name: 'platform-embed-a', type: 'Video platform embed (listing only)', url: 'https://player.vimeo.com/video/76979871', download: false, prepare: click('button[aria-label*="Play"], .play, [data-play-button]') },
  { name: 'platform-embed-b', type: 'Video platform embed with private addressing (listing only)', url: 'https://www.youtube.com/embed/aqz-KE-bpKQ', download: false, prepare: click('.ytp-large-play-button, button[aria-label*="Play"], video') },
];

const args = process.argv.slice(2);
const flag = (name) => { const at = args.indexOf(name); return at < 0 ? null : args[at + 1]; };
const only = flag('--only');
const out = flag('--out');
const bare = (address) => { try { const url = new URL(address); return `${url.host}${url.pathname}`; } catch { return null; } };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const log = (text) => process.stderr.write(`[survey] ${text}\n`);

async function playEverything(page) {
  for (const frame of page.frames()) {
    await frame.evaluate(() => {
      const all = [];
      const walk = (root) => { for (const node of root.querySelectorAll('*')) { if (node.tagName === 'VIDEO') all.push(node); if (node.shadowRoot) walk(node.shadowRoot); } };
      walk(document);
      for (const video of all) { video.muted = true; video.play().catch(() => {}); }
      return all.length;
    }).catch(() => 0);
  }
}

/** What the page's own players say, for comparing with what the extension lists. Addresses without their query strings. */
async function elementsOf(page) {
  const found = [];
  for (const frame of page.frames()) {
    const list = await frame.evaluate(() => {
      const all = [];
      const walk = (root) => { for (const node of root.querySelectorAll('*')) { if (node.tagName === 'VIDEO') all.push(node); if (node.shadowRoot) walk(node.shadowRoot); } };
      walk(document);
      return all.map((video) => ({ src: video.currentSrc, width: video.videoWidth, height: video.videoHeight, readyState: video.readyState, keys: video.mediaKeys !== null && video.mediaKeys !== undefined }));
    }).catch(() => []);
    for (const item of list) found.push({ ...item, src: item.src.startsWith('blob:') ? 'blob:' : (item.src.startsWith('data:') ? 'data:' : bare(item.src) ?? ''), top: frame === page.mainFrame() });
  }
  return found;
}

async function readPanel(panel) {
  await panel.locator('#panel[data-settled="true"]').waitFor({ timeout: 45000 }).catch(() => {});
  await eventually(() => panel.locator('[data-estimate="pending"]').count(), (count) => count === 0, 30000);
  return panel.evaluate(() => ({
    settled: document.getElementById('panel')?.dataset.settled === 'true',
    count: document.querySelector('.panel-count')?.textContent ?? null,
    message: document.querySelector('.panel-empty, .empty')?.textContent?.trim().slice(0, 200) ?? null,
    videos: [...document.querySelectorAll('.video')].map((node) => ({
      state: node.dataset.state,
      title: node.querySelector('h2')?.textContent?.slice(0, 80) ?? null,
      facts: node.querySelector('.facts')?.textContent?.replace(/\s+/g, ' ').trim() ?? null,
      choices: [...node.querySelectorAll('select[data-field="quality"] option')].map((option) => option.textContent),
      sources: [...node.querySelectorAll('input[type="radio"]')].map((input) => { try { const url = new URL(input.value); return `${url.host}${url.pathname}`; } catch { return input.value.slice(0, 40); } }),
      notes: [...node.querySelectorAll('.video-note')].map((note) => note.textContent.trim()),
      size: node.querySelector('[data-estimate]')?.textContent?.trim() ?? null,
      sizeFrom: node.querySelector('[data-estimate]')?.dataset.from ?? null,
      fileName: node.querySelector('input[data-field="name"]')?.value ?? null,
      canDownload: node.querySelector('button[data-action="download"]')?.disabled === false,
    })),
  }));
}

async function surveyPage(ext, app, saved, entry) {
  const record = { name: entry.name, type: entry.type, page: bare(entry.url), opened: false, videos: [], download: null, problems: [] };
  const page = await ext.context.newPage();
  let panel = null;
  try {
    // Some pages keep loading for a long time; what matters is that the document arrived.
    const response = await page.goto(entry.url, { waitUntil: 'commit', timeout: 45000 });
    record.opened = true;
    record.status = response?.status() ?? null;
    await page.waitForLoadState('domcontentloaded', { timeout: 30000 }).catch(() => record.problems.push('the page was still loading after 30 s'));
    await sleep(4000);
    if (entry.prepare) await entry.prepare(page).catch((error) => record.problems.push(`prepare: ${String(error.message).split('\n')[0].slice(0, 120)}`));
    await playEverything(page);
    await sleep(7000);
    record.elements = await elementsOf(page);
    const tabId = await ext.tabId(app, page);
    panel = await ext.context.newPage();
    await panel.goto(ext.url(`panel.html?tab=${tabId}`));
    const seen = await readPanel(panel);
    Object.assign(record, { settled: seen.settled, count: seen.count, message: seen.message, videos: seen.videos });
    const index = seen.videos.findIndex((video) => video.state === 'ready' && video.canDownload);
    if (index < 0) { record.download = { done: false, why: seen.videos.length ? 'nothing listed as downloadable' : 'nothing listed' }; return record; }
    if (!entry.download) { record.download = { done: false, why: 'listing only: not media published for testing' }; return record; }

    const card = panel.locator('.video').nth(index);
    const quality = card.locator('select[data-field="quality"]');
    let chosen = null;
    if (await quality.count()) {
      const values = await quality.locator('option').evaluateAll((options) => options.map((option) => [option.value, option.textContent]));
      chosen = values.at(-1);
      await quality.selectOption(chosen[0]);
      await sleep(500);
      await eventually(() => panel.locator('[data-estimate="pending"]').count(), (count) => count === 0, 30000);
    }
    const estimate = card.locator('[data-estimate]').first();
    const sizeText = await estimate.textContent().catch(() => null);
    const high = Number(await estimate.getAttribute('data-high').catch(() => null)) || Number(await estimate.getAttribute('data-bytes').catch(() => null)) || null;
    const expected = high;
    if (expected !== null && expected > MAX_BYTES) { record.download = { done: false, why: `listed at ${sizeText}, above the survey's limit`, quality: chosen?.[1] ?? null }; return record; }
    const before = new Set(fs.readdirSync(saved));
    const started = Date.now();
    await card.locator('button[data-action="download"]').click();
    const jobs = () => app.evaluate(async () => Object.entries(await chrome.storage.local.get(null)).filter(([key]) => key.startsWith('job:')).map(([, job]) => job));
    const mine = (list) => list.filter((job) => job.createdAt >= started - 1000).at(-1);
    const job = mine(await eventually(jobs, (list) => ['completed', 'failed', 'waiting'].includes(mine(list)?.state), entry.waitMs ?? 240000));
    record.download = { done: job?.state === 'completed', quality: chosen?.[1] ?? null, listedSize: sizeText, state: job?.state ?? 'not-started', reason: job?.reason ?? null, detail: job?.detail ?? null,
      seconds: Math.round((Date.now() - started) / 100) / 10, kind: job?.candidate?.kind ?? null, source: job ? bare(job.candidate.url) : null, parts: job?.totals?.units ?? null, fetchedBytes: job?.totals?.bytes ?? null };
    if (job?.state === 'completed') {
      const name = fs.readdirSync(saved).find((file) => !before.has(file) && !file.endsWith('.crdownload'));
      const file = name ? path.join(saved, name) : null;
      if (!file) { record.download.done = false; record.download.why = 'the job says completed but no new file is in the folder'; return record; }
      const bytes = fs.statSync(file).size;
      let info = null;
      try { info = probe(file); } catch (error) { record.problems.push(`probe: ${String(error.message).slice(0, 120)}`); }
      Object.assign(record.download, { container: path.extname(name).slice(1), bytes, receiptBytes: job.receipt?.bytes ?? null, bytesEqual: bytes === job.receipt?.bytes,
        mediaSeconds: info ? Math.round(info.seconds * 10) / 10 : null, video: info?.video ? `${info.video.codec} ${info.video.width}x${info.video.height}, ${info.video.packets} frames` : null,
        audio: info?.audio ? `${info.audio.codec}, ${info.audio.packets} packets` : null, decodeErrors: info ? decodeErrors(file) : null });
      fs.rmSync(file, { force: true });
    }
    if (job && job.state !== 'completed') await app.evaluate((id) => chrome.runtime.sendMessage({ type: 'job-command', id, command: 'cancel' }), job.id).catch(() => {});
    return record;
  } catch (error) {
    record.problems.push(String(error.message).split('\n')[0].slice(0, 200));
    return record;
  } finally {
    await panel?.close().catch(() => {});
    await page.close().catch(() => {});
  }
}

async function main() {
  assert.ok(hasFfmpeg(), 'the survey checks saved files with ffprobe and ffmpeg');
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'gdl-survey-'));
  const saved = path.join(work, 'Downloads');
  fs.mkdirSync(saved);
  const copy = patched({ hosts: ['http://*/*', 'https://*/*'], add: ['downloads'] });
  const records = [];
  let version = null;
  try {
    for (const entry of PAGES.filter((item) => !only || item.name === only)) {
      // A browser and a profile of its own for every page: nothing one site left can reach the next.
      const ext = await launchExtension({ profile: path.join(work, `profile-${entry.name}`), dir: copy, saveTo: saved, args: ['--autoplay-policy=no-user-gesture-required'] });
      try {
        const app = await ext.open('app.html');
        await app.getByRole('button', { name: 'English' }).click();
        version ??= await app.evaluate(() => navigator.userAgent.match(/Chrome\/[\d.]+/)?.[0] ?? null);
        log(`${entry.name}: opening`);
        const record = await surveyPage(ext, app, saved, entry);
        record.extensionErrors = ext.problems.length;
        records.push(record);
        log(`${entry.name}: ${record.videos.length} listed (${record.videos.map((video) => video.state).join(', ') || 'none'}); download: ${record.download ? (record.download.done ? `saved ${record.download.bytes} B, decode errors ${record.download.decodeErrors}` : record.download.why ?? `${record.download.state} ${record.download.reason ?? ''}`) : 'not reached'}${record.problems.length ? `; problems: ${record.problems.join(' | ')}` : ''}`);
      } finally { await ext.close().catch(() => {}); }
    }
  } finally {
    fs.rmSync(copy, { recursive: true, force: true });
    fs.rmSync(work, { recursive: true, force: true });
  }
  const report = { date: new Date().toISOString().slice(0, 10), browser: version, platform: `${process.platform} ${process.arch}`, pages: records };
  if (out) fs.writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}

await main();
