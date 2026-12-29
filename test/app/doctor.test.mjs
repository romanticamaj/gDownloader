// The Doctor's seven checks (task 4.4): each has a case where it passes and one where it does not.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CHECKS, browserFacts, createDoctor } from '../../extension/src/app/doctor.mjs';
import { listStages, openStage } from '../../extension/src/app/stage-store.mjs';
import { fakeDirectory } from '../helpers/fake-opfs.mjs';
import * as lib from '../../extension/vendor/mediabunny/mediabunny.min.mjs';
import { remux } from '../../extension/src/app/remux.mjs';
import { SAMPLE_SECONDS, sampleBytes } from '../../extension/src/app/doctor-sample.mjs';
import { tsStreams } from '../../extension/src/core/ts-probe.mjs';

const GB = 1024 ** 3;
async function* one(bytes) { yield bytes; }
const goodArtifact = { bytes: 5000, container: 'mp4', report: { tracks: [{ type: 'video', codec: 'avc' }, { type: 'audio', codec: 'aac' }] } };

// A world in which every check passes; each test breaks one thing.
function world(change = {}) {
  const root = change.root ?? fakeDirectory();
  const origins = change.origins ?? ['https://learn.example/*'];
  const registered = change.registered ?? (origins.length ? [{ id: 'gdl-page', matches: origins }] : []);
  const chrome = {
    permissions: { getAll: async () => ({ origins, permissions: change.permissions ?? ['downloads'] }), contains: async ({ permissions }) => permissions.every((name) => (change.permissions ?? ['downloads']).includes(name)) },
    scripting: { getRegisteredContentScripts: async () => registered },
    storage: { local: { get: async () => ({ 'destination.default': change.destination ?? { backend: 'downloads', folder: 'Videos' } }) } },
  };
  const env = { root, chrome, estimate: change.estimate ?? (async () => ({ quota: 60 * GB, usage: 10 * GB })),
    handles: { get: async (ref) => (change.handles ?? {})[ref] ?? null },
    jobs: { list: () => change.jobs ?? [] },
    assemble: change.assemble ?? (async () => goodArtifact),
    browser: change.browser ?? { chromium: 131, minimum: 122, missing: [] }, now: (() => { let t = 0; return () => (t += 40); })() };
  return { env, root, doctor: createDoctor(env) };
}
const only = async (w, id) => (await w.doctor.run()).find((check) => check.id === id);
const brief = (check) => [check.result, check.detail?.key ?? null];

test('with nothing wrong every check passes, in order, and each step is reported as it finishes', async () => {
  const w = world();
  const steps = [];
  const checks = await w.doctor.run((list) => steps.push(list.map((check) => check.result).join(' ')));
  assert.deepEqual(checks.map((check) => check.id), CHECKS);
  assert.deepEqual(checks.map((check) => check.result), ['ok', 'ok', 'ok', 'ok', 'ok', 'ok', 'ok'], JSON.stringify(checks));
  assert.equal(steps[0], 'running pending pending pending pending pending pending');
  assert.equal(steps.at(-1), 'ok ok ok ok ok ok ok');
  assert.equal(steps.length, 14, 'one report when a check starts and one when it ends');
  assert.deepEqual(await listStages(w.root), [], 'the self-test leaves nothing staged');
});

test('d1 temporary storage: written and read back, or the reason it could not be', async () => {
  assert.deepEqual(brief(await only(world(), 'd1')), ['ok', null]);
  assert.deepEqual(brief(await only(world({ root: fakeDirectory({ quota: 10 }) }), 'd1')), ['fail', 'doctor.d1.full']);
  const broken = fakeDirectory();
  broken.getDirectoryHandle = async () => { throw new DOMException('no', 'SecurityError'); };
  const check = await only(world({ root: broken }), 'd1');
  assert.deepEqual([brief(check), check.detail.values], [['fail', 'doctor.d1.failed'], { error: 'SecurityError' }]);
});

test('d2 free space: enough, little, almost none, or not known', async () => {
  const at = (free) => only(world({ estimate: async () => ({ quota: 50 * GB, usage: 50 * GB - free }) }), 'd2');
  assert.deepEqual([brief(await at(20 * GB)), (await at(20 * GB)).detail.values], [['ok', 'doctor.d2.free'], { free: 20 * GB }]);
  assert.deepEqual(brief(await at(1.5 * GB)), ['warn', 'doctor.d2.low']);
  assert.deepEqual(brief(await at(50 * 1024 ** 2)), ['fail', 'doctor.d2.none']);
  assert.deepEqual(brief(await only(world({ estimate: async () => ({}) }), 'd2')), ['warn', 'doctor.d2.unknown']);
  assert.deepEqual(brief(await only(world({ estimate: async () => { throw new Error('x'); } }), 'd2')), ['warn', 'doctor.d2.unknown']);
});

test('d3 save location: Downloads with or without leave to save there; a chosen folder that can be written, must be allowed again, or was forgotten', async () => {
  const allowed = await only(world(), 'd3');
  assert.deepEqual([brief(allowed), allowed.detail.values], [['ok', 'doctor.d3.downloads'], { place: 'Downloads/Videos' }]);
  assert.deepEqual(brief(await only(world({ permissions: [] }), 'd3')), ['warn', 'doctor.d3.downloadsAsk']);
  const folder = (state) => ({ name: 'Courses', queryPermission: async () => state });
  const chosen = { destination: { backend: 'directory', ref: 'f1' } };
  const granted = await only(world({ ...chosen, handles: { f1: folder('granted') } }), 'd3');
  assert.deepEqual([brief(granted), granted.detail.values], [['ok', 'doctor.d3.folder'], { name: 'Courses' }]);
  assert.deepEqual(brief(await only(world({ ...chosen, handles: { f1: folder('prompt') } }), 'd3')), ['warn', 'doctor.d3.folderAsk']);
  assert.deepEqual(brief(await only(world({ ...chosen, handles: {} }), 'd3')), ['fail', 'doctor.d3.folderGone']);
});

test('d4 conversion self-test: a small built-in sample goes through the real conversion path; a failure or a wrong result is reported, and nothing is left behind', async () => {
  const seen = [];
  const w = world({ assemble: async ({ layout, stage }) => { seen.push([layout.type, layout.tracks.map((track) => [track.kind, track.container, track.units]), (await stage.read(0, 0)).size]); return goodArtifact; } });
  const ok = await only(w, 'd4');
  assert.deepEqual([brief(ok), ok.detail.values], [['ok', 'doctor.d4.ok'], { ms: 40 }]);
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].slice(0, 2), ['hls', [['muxed', 'ts', 1]]]);
  assert.ok(seen[0][2] > 3000, 'the sample was staged as a download would be');
  const failed = await only(world({ assemble: async () => { throw Object.assign(new Error('x'), { assembly: true, kind: 'unsupported-codec', detail: 'video: not readable' }); } }), 'd4');
  assert.deepEqual([brief(failed), failed.detail.values], [['fail', 'doctor.d4.failed'], { reason: 'unsupported-codec' }]);
  const wrong = world({ assemble: async () => ({ bytes: 5000, container: 'mp4', report: { tracks: [{ type: 'audio', codec: 'aac' }] } }) });
  assert.deepEqual(brief(await only(wrong, 'd4')), ['fail', 'doctor.d4.wrong'], 'a result without the picture is not a pass');
  assert.deepEqual(await listStages(wrong.root), []);
  const crashed = world({ assemble: async () => { throw new Error('Worker died'); } });
  assert.deepEqual(brief(await only(crashed, 'd4')), ['fail', 'doctor.d4.failed']);
  assert.deepEqual(await listStages(crashed.root), []);
});

test('d5 sites: some, all, none yet, or allowed but with no page script registered', async () => {
  const some = await only(world({ origins: ['https://learn.example/*', 'https://b.example/*'] }), 'd5');
  assert.deepEqual([brief(some), some.detail.values], [['ok', 'doctor.d5.some'], { n: 2 }]);
  assert.deepEqual(brief(await only(world({ origins: ['https://*/*', 'http://*/*'] }), 'd5')), ['ok', 'doctor.d5.all']);
  assert.deepEqual(brief(await only(world({ origins: [] }), 'd5')), ['warn', 'doctor.d5.none']);
  assert.deepEqual(brief(await only(world({ origins: ['https://learn.example/*'], registered: [] }), 'd5')), ['fail', 'doctor.d5.unregistered']);
  assert.equal((await only(world({ origins: ['https://learn.example/*'], registered: [] }), 'd5')).action, 'repair-sites', 'and it can be put right from here');
  assert.deepEqual(brief(await only(world({ origins: ['https://learn.example/*', 'https://b.example/*'], registered: [{ id: 'gdl-page', matches: ['https://learn.example/*'] }] }), 'd5')), ['fail', 'doctor.d5.unregistered']);
});

test('d6 what is on disk: nothing, parts of unfinished downloads, or parts that belong to no download', async () => {
  assert.deepEqual(brief(await only(world(), 'd6')), ['ok', 'doctor.d6.none']);
  const root = fakeDirectory();
  for (const id of ['job1', 'job2', 'old9']) { const stage = await openStage(root, id); await stage.begin({ epoch: 1, planKey: 'p' }); await stage.write({ track: 0, unit: 0, epoch: 1 }, one(new Uint8Array(1000))); await stage.checkpoint(); }
  const jobs = [{ id: 'job1', state: 'paused' }, { id: 'job2', state: 'waiting' }, { id: 'old9', state: 'failed' }];
  const kept = await only(world({ root, jobs }), 'd6');
  assert.deepEqual([brief(kept), kept.detail.values, kept.action ?? null], [['ok', 'doctor.d6.kept'], { n: 3 }, null]);
  const orphaned = await only(world({ root, jobs: [jobs[0], { id: 'old9', state: 'completed' }] }), 'd6');
  assert.deepEqual([brief(orphaned), orphaned.detail.values, orphaned.action, orphaned.leftovers], [['warn', 'doctor.d6.leftover'], { n: 2 }, 'clean-leftovers', ['job2', 'old9']], 'parts with no download, or of one that is finished');
});

test('d7 browser: new enough with what is needed, too old, lacking something, or not recognised', async () => {
  const ok = await only(world(), 'd7');
  assert.deepEqual([brief(ok), ok.detail.values], [['ok', 'doctor.d7.ok'], { version: 131 }]);
  const old = await only(world({ browser: { chromium: 118, minimum: 122, missing: [] } }), 'd7');
  assert.deepEqual([brief(old), old.detail.values], [['fail', 'doctor.d7.old'], { version: 118, needed: 122 }]);
  const lacking = await only(world({ browser: { chromium: 131, minimum: 122, missing: ['showDirectoryPicker', 'locks'] } }), 'd7');
  assert.deepEqual([brief(lacking), lacking.detail.values], [['fail', 'doctor.d7.missing'], { what: 'showDirectoryPicker, locks' }]);
  assert.deepEqual(brief(await only(world({ browser: { chromium: null, minimum: 122, missing: [] } }), 'd7')), ['warn', 'doctor.d7.unknown']);
});

test('a check that breaks in a way nobody foresaw is a failed check, not a stopped Doctor; two runs do not overlap', async () => {
  const w = world();
  w.env.jobs.list = () => { throw new TypeError('boom'); };
  const checks = await w.doctor.run();
  assert.deepEqual(checks.map((check) => check.result), ['ok', 'ok', 'ok', 'ok', 'ok', 'fail', 'ok']);
  assert.deepEqual([checks[5].detail.key, checks[5].detail.values], ['doctor.error', { error: 'TypeError' }]);
  const again = world();
  const [first, second] = await Promise.all([again.doctor.run(), again.doctor.run()]);
  assert.equal(first, second, 'a second request while running gets the same run');
});

test('the built-in sample is a real picture-and-sound stream that the converter turns into an MP4 of the same length', async () => {
  const sample = sampleBytes();
  assert.ok(sample.length > 3000 && sample.length < 20000 && sample.length % 188 === 0, `whole transport packets: ${sample.length}`);
  assert.deepEqual(tsStreams(sample), { video: [0x1b], audio: [0x0f] }, 'H.264 and AAC, by its own table');
  let written = 0;
  const report = await remux({ lib, inputs: [{ size: sample.length, read: async (start, end) => sample.subarray(start, end) }], sink: { write(chunk, position) { written = Math.max(written, position + chunk.length); }, reset() { written = 0; } },
    expectVideo: true, expectedDuration: SAMPLE_SECONDS });
  assert.deepEqual(report.tracks.map((track) => [track.type, track.codec]), [['video', 'avc'], ['audio', 'aac']]);
  assert.ok(written > 1000, `an MP4 was written: ${written} bytes`);
  assert.equal(report.summary.durationMatches, true);
});

test('the browser is described from what it states about itself and what it offers, not from guesses', () => {
  const page = { showDirectoryPicker() {}, Worker: class {}, FileSystemFileHandle: class { createWritable() {} }, navigator: { locks: {}, storage: { getDirectory() {}, estimate() {} },
    userAgentData: { brands: [{ brand: 'Not A;Brand', version: '99' }, { brand: 'Chromium', version: '131' }, { brand: 'Google Chrome', version: '131' }] }, userAgent: 'x' } };
  assert.deepEqual(browserFacts(page, { minimum_chrome_version: '122' }), { chromium: 131, minimum: 122, missing: [] });
  const older = { ...page, navigator: { ...page.navigator, userAgentData: undefined, userAgent: 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/118.0.0.0 Safari/537.36' } };
  assert.equal(browserFacts(older, { minimum_chrome_version: '122' }).chromium, 118, 'from the user agent when the newer statement is absent');
  const bare = { navigator: { userAgent: 'Mozilla/5.0 Gecko/20100101 Firefox/130.0', storage: {} } };
  assert.deepEqual(browserFacts(bare, {}), { chromium: null, minimum: 0, missing: ['folder picker', 'web locks', 'private file storage', 'writable files', 'workers'] });
});
