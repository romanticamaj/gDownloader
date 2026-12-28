import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hasFfmpeg, mediaFixtures, probe } from './media-fixtures.mjs';
import { startSite } from './mock-site.mjs';

const skip = hasFfmpeg() ? false : 'needs ffmpeg and ffprobe';

test('fixtures cover every layout the planner handles', { skip }, () => {
  const fixtures = mediaFixtures();
  for (const file of ['file/clip.mp4', 'hls-ts/master.m3u8', 'hls-ts/index.m3u8', 'hls-ts/seg-000.ts', 'hls-fmp4/init.mp4', 'hls-split/master.m3u8',
    'hls-range/index.m3u8', 'dash-number/manifest.mpd', 'dash-timeline/manifest.mpd', 'dash-single/manifest.mpd', 'other/index.m3u8']) {
    assert.ok(fs.existsSync(path.join(fixtures.root, file)), file);
  }
  assert.equal(fixtures.reference.video.packets, 360);
  assert.match(fs.readFileSync(path.join(fixtures.root, 'hls-range/index.m3u8'), 'utf8'), /#EXT-X-BYTERANGE/);
  assert.match(fs.readFileSync(path.join(fixtures.root, 'dash-timeline/manifest.mpd'), 'utf8'), /SegmentTimeline/);
  assert.equal(probe(path.join(fixtures.root, 'hls-ts/index.m3u8')).video.packets, 360);
});

test('ranges, validators and the no-range mode behave like real servers', { skip }, async () => {
  const fixtures = mediaFixtures();
  const site = await startSite();
  try {
    const media = site.mount('f', path.join(fixtures.root, 'file'));
    const size = fs.statSync(path.join(fixtures.root, 'file/clip.mp4')).size;
    const part = await fetch(media.url('clip.mp4'), { headers: { Range: 'bytes=100-199' } });
    assert.deepEqual([part.status, part.headers.get('content-range'), (await part.arrayBuffer()).byteLength], [206, `bytes 100-199/${size}`, 100]);
    const stale = await fetch(media.url('clip.mp4'), { headers: { Range: 'bytes=100-', 'If-Range': '"other"' } });
    assert.deepEqual([stale.status, (await stale.arrayBuffer()).byteLength], [200, size]);
    assert.equal((await fetch(media.url('clip.mp4'), { headers: { Range: `bytes=${size}-` } })).status, 416);
    media.set({ range: false });
    const whole = await fetch(media.url('clip.mp4'), { headers: { Range: 'bytes=100-199' } });
    assert.deepEqual([whole.status, whole.headers.get('accept-ranges')], [200, null]);
    await whole.arrayBuffer();
    assert.deepEqual(site.requestsFor(/clip/).map((entry) => entry.status), [206, 200, 416, 200]);
  } finally { await site.close(); }
});

test('signatures expire wherever they sit, sessions and referers are checked, faults fire once', { skip }, async () => {
  const fixtures = mediaFixtures();
  const site = await startSite();
  try {
    const dir = path.join(fixtures.root, 'hls-ts');
    for (const options of [{ token: true }, { token: true, tokenAt: 'above-segments' }, { queryToken: true }]) {
      const media = site.mount('t', dir, options);
      const before = media.url('seg-000.ts');
      assert.equal((await fetch(before)).status, 200);
      media.rotate();
      assert.equal((await fetch(before)).status, 403);
      assert.notEqual(media.url('seg-000.ts'), before);
      assert.equal((await fetch(media.url('seg-000.ts'))).status, 200);
    }
    assert.match(site.mount('t', dir, { token: true, tokenAt: 'above-segments' }).url('seg-000.ts'), /\/m\/t\/tok\d+\/seg-000\.ts$/);
    const closed = site.mount('c', dir, { requireCookie: true });
    assert.equal((await fetch(closed.url('index.m3u8'))).status, 401);
    assert.equal((await fetch(closed.url('index.m3u8'), { headers: { Cookie: 'session=ok' } })).status, 200);
    const picky = site.mount('r', dir, { requireReferer: site.origin });
    assert.equal((await fetch(picky.url('index.m3u8'))).status, 403);
    assert.equal((await fetch(picky.url('index.m3u8'), { headers: { Referer: site.origin + '/p/x' } })).status, 200);
    const flaky = site.mount('x', dir);
    flaky.fail(/seg-001/, { status: 503 });
    flaky.fail(/seg-002/, { cutAfter: 1000 });
    flaky.fail(/seg-003/, { status: 429, retryAfter: 2 });
    assert.deepEqual([(await fetch(flaky.url('seg-001.ts'))).status, (await fetch(flaky.url('seg-001.ts'))).status], [503, 200]);
    await assert.rejects(async () => (await fetch(flaky.url('seg-002.ts'))).arrayBuffer());
    assert.equal((await fetch(flaky.url('seg-003.ts'))).headers.get('retry-after'), '2');
    flaky.swap(path.join(fixtures.root, 'other'));
    const swapped = Buffer.from(await (await fetch(flaky.url('seg-000.ts'))).arrayBuffer());
    assert.notDeepEqual(swapped, fs.readFileSync(path.join(dir, 'seg-000.ts')));
  } finally { await site.close(); }
});

test('a mount can answer only one origin, and can demand that origin on the request', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gdl-mock-'));
  fs.writeFileSync(path.join(dir, 'a.bin'), Buffer.alloc(100, 1));
  const site = await startSite();
  try {
    const strict = site.mount('strict', dir, { allowOrigin: 'https://site.example', requireOrigin: 'https://site.example' });
    const from = (origin) => fetch(strict.url('a.bin'), { headers: origin ? { Origin: origin } : {} });
    const friend = await from('https://site.example');
    assert.deepEqual([friend.status, friend.headers.get('access-control-allow-origin')], [200, 'https://site.example']);
    const stranger = await from('chrome-extension://abc');
    assert.deepEqual([stranger.status, stranger.headers.get('access-control-allow-origin')], [403, null]);
    assert.equal((await from(null)).status, 403);
    const open = site.mount('open', dir);
    assert.equal((await fetch(open.url('a.bin'), { headers: { Origin: 'https://x.example' } })).headers.get('access-control-allow-origin'), 'https://x.example');
  } finally { await site.close(); fs.rmSync(dir, { recursive: true, force: true }); }
});
