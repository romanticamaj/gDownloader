import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { launchExtension } from './helpers/extension.mjs';
import { hasFfmpeg, mediaFixtures } from '../helpers/media-fixtures.mjs';
import { startSite } from '../helpers/mock-site.mjs';

const skip = hasFfmpeg() ? false : 'needs ffmpeg and ffprobe';

test('Chromium plays the fixture from the mock site and the site records what was asked', { skip }, async () => {
  const fixtures = mediaFixtures();
  const site = await startSite();
  const ext = await launchExtension();
  try {
    const file = site.mount('file', path.join(fixtures.root, 'file'));
    const hls = site.mount('hls', path.join(fixtures.root, 'hls-ts'), { token: true });
    site.page('watch', `<h1>Lesson 3</h1><video id="v" muted src="${file.url('clip.mp4')}"></video>
      <video id="mse"><source src="${hls.url('master.m3u8')}" type="application/x-mpegURL"></video>
      <iframe src="${site.otherOrigin}/p/inner"></iframe>`, { title: 'Lesson 3 — Course' });
    site.page('inner', `<video id="inner" muted src="${file.url('clip.mp4', { host: site.otherOrigin })}"></video>`);
    const page = await ext.context.newPage();
    await page.goto(site.url('/p/watch'));
    await page.waitForFunction(() => document.getElementById('v').readyState >= 1);
    const info = await page.evaluate(() => { const v = document.getElementById('v'); return [v.videoWidth, v.videoHeight, Math.round(v.duration)]; });
    assert.deepEqual(info, [320, 180, 12]);
    assert.equal(page.frames().length, 2);
    assert.ok(site.requestsFor(/clip\.mp4$/).length >= 1);
    // Current Chromium plays HLS natively, so a declared playlist source is requested by the page itself.
    // Chromium 161 plays HLS natively: the page itself requests the playlist, a variant and segments.
    await page.waitForFunction(() => document.getElementById('mse').readyState >= 1);
    assert.ok(site.requestsFor(/master\.m3u8$/).length >= 1 && site.requestsFor(/\.ts$/).length >= 1);
    assert.match(await page.evaluate(() => document.getElementById('mse').currentSrc), /master\.m3u8$/);
    assert.deepEqual(ext.problems, []);
  } finally { await ext.close(); await site.close(); }
});
