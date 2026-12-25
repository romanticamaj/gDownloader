const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const has = tool => spawnSync(tool, ['-version']).status === 0;
const tools = has('ffmpeg') && has('ffprobe') && spawnSync('python3', ['--version']).status === 0;

// A long video produces more grouped parts than a default 256 open-file limit.
test('merges 300 parts under a 256 open-file limit', { skip: !tools && 'needs python3, ffmpeg and ffprobe' }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'hls-merge-test-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const made = spawnSync('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25',
    '-f', 'lavfi', '-i', 'sine=frequency=440', '-t', '6', '-c:v', 'mpeg2video', '-b:v', '600k', '-c:a', 'mp2',
    '-f', 'mpegts', path.join(root, 'source.ts')]);
  assert.equal(made.status, 0, String(made.stderr));
  const source = await fs.readFile(path.join(root, 'source.ts'));
  const packets = source.length / 188, count = 300;
  assert.ok(Number.isInteger(packets) && packets >= count, 'fixture has too few packets: ' + packets);
  const completed = {};
  for (let i = 0; i < count; i++) {
    const bytes = source.subarray(Math.floor(i * packets / count) * 188, Math.floor((i + 1) * packets / count) * 188);
    await fs.writeFile(path.join(root, 'part-' + String(i + 1).padStart(5, '0') + '.ts'), bytes);
    completed[i] = { bytes: bytes.length };
  }
  await fs.writeFile(path.join(root, 'progress.json'), JSON.stringify({ schema: 1, groupSize: 1, segmentCount: count, completed }));
  await fs.rm(path.join(root, 'source.ts'));

  const merged = spawnSync('sh', ['-c', 'ulimit -n 256 && exec python3 "$0" "$1"',
    path.join(__dirname, 'merge_parts.py'), root], { encoding: 'utf8' });
  const log = await fs.readFile(path.join(root, 'ffmpeg.log'), 'utf8').catch(() => '');
  assert.equal(merged.status, 0, (merged.stderr + log).slice(-300));
  const info = JSON.parse(await fs.readFile(path.join(root, 'verification.json'), 'utf8'));
  assert.deepEqual(info.streams.map(s => s.codec_type).sort(), ['audio', 'video']);
  assert.ok(Math.abs(Number(info.format.duration) - 6) < 0.5, 'duration ' + info.format.duration);
});
