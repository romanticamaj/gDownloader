// The Doctor: seven checks of this browser and the current setup, run on request from the
// downloads page. Each answers { id, result: 'ok' | 'warn' | 'fail', detail: { key, values } }
// — a result and the words for it — and nothing is sent anywhere. Everything it touches is
// passed in, so each check has a test where it passes and one where it does not.
import { summarizeAccess } from '../core/site-access.mjs';
import { loadDestination } from './destination-prefs.mjs';
import { SAMPLE_SECONDS, sampleBytes } from './doctor-sample.mjs';
import { listStages, openStage, removeStage } from './stage-store.mjs';

export const CHECKS = ['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7'];
const GB = 1024 ** 3;
const LOW_SPACE = 2 * GB;
const NO_SPACE = 100 * 1024 ** 2;
const PROBE = 'doctor-probe';
const SELF_TEST = 'doctor-selftest';
const FINISHED = ['completed', 'canceled'];
const SCRIPT_ID = 'gdl-page';

const ok = (key = null, values = {}) => ({ result: 'ok', detail: key ? { key, values } : null });
const warn = (key, values = {}) => ({ result: 'warn', detail: { key, values } });
const fail = (key, values = {}) => ({ result: 'fail', detail: { key, values } });
const nameOf = (error) => String(error?.name ?? 'Error').slice(0, 60);

/**
 * env: { root, estimate(), chrome, handles, jobs, assemble, browser: { chromium, minimum, missing }, now() }
 * run(onUpdate) resolves with the seven results; onUpdate(list) is called as each check starts and ends.
 */
export function createDoctor(env) {
  const { root, chrome } = env;

  const checks = {
    // Temporary storage: a file is written, read back and removed.
    async d1() {
      try {
        const dir = await root.getDirectoryHandle(PROBE, { create: true });
        try {
          const sent = new Uint8Array(4096).map((_, index) => (index * 7) & 255);
          const writable = await (await dir.getFileHandle('probe', { create: true })).createWritable();
          try { await writable.write(sent); await writable.close(); } catch (error) { await writable.abort?.().catch(() => {}); throw error; }
          const back = new Uint8Array(await (await (await dir.getFileHandle('probe')).getFile()).arrayBuffer());
          if (back.length !== sent.length || back.some((value, index) => value !== sent[index])) return fail('doctor.d1.failed', { error: 'ReadBackMismatch' });
        } finally {
          await root.removeEntry(PROBE, { recursive: true }).catch(() => {});
        }
        return ok();
      } catch (error) {
        return error?.name === 'QuotaExceededError' ? fail('doctor.d1.full') : fail('doctor.d1.failed', { error: nameOf(error) });
      }
    },

    // Room left in the browser's storage for parts on their way to a file.
    async d2() {
      let found;
      try { found = await env.estimate(); } catch { return warn('doctor.d2.unknown'); }
      if (!Number.isFinite(found?.quota) || !Number.isFinite(found?.usage)) return warn('doctor.d2.unknown');
      const free = Math.max(0, found.quota - found.usage);
      if (free < NO_SPACE) return fail('doctor.d2.none', { free });
      return free < LOW_SPACE ? warn('doctor.d2.low', { free }) : ok('doctor.d2.free', { free });
    },

    // Where finished files go, and whether they can be put there now.
    async d3() {
      const destination = await loadDestination(chrome.storage.local);
      if (destination.backend === 'directory') {
        const handle = await env.handles.get(destination.ref);
        if (!handle) return fail('doctor.d3.folderGone');
        const state = await handle.queryPermission({ mode: 'readwrite' }).catch(() => 'prompt');
        return state === 'granted' ? ok('doctor.d3.folder', { name: handle.name }) : warn('doctor.d3.folderAsk', { name: handle.name });
      }
      const place = ['Downloads', destination.folder].filter(Boolean).join('/');
      return (await chrome.permissions.contains({ permissions: ['downloads'] })) ? ok('doctor.d3.downloads', { place }) : warn('doctor.d3.downloadsAsk', { place });
    },

    // A small built-in sample is staged and converted exactly as a download is.
    async d4() {
      const began = env.now();
      try {
        await removeStage(root, SELF_TEST).catch(() => {});
        const stage = await openStage(root, SELF_TEST);
        await stage.begin({ epoch: 1, planKey: 'self-test', reset: true });
        const sample = sampleBytes();
        await stage.write({ track: 0, unit: 0, epoch: 1 }, (async function* one() { yield sample; })(), { expectedBytes: sample.length });
        const layout = { type: 'hls', tracks: [{ kind: 'muxed', container: 'ts', units: 1 }], duration: SAMPLE_SECONDS };
        const made = await env.assemble({ job: { id: SELF_TEST, candidate: {}, details: null }, layout, stage, signal: new AbortController().signal });
        const kinds = (made?.report?.tracks ?? []).map((track) => track.type);
        if (made?.container !== 'mp4' || !(made.bytes > 0) || !kinds.includes('video') || !kinds.includes('audio')) return fail('doctor.d4.wrong');
        return ok('doctor.d4.ok', { ms: Math.round(env.now() - began) });
      } catch (error) {
        return fail('doctor.d4.failed', { reason: String(error?.kind ?? nameOf(error)).slice(0, 60) });
      } finally {
        await removeStage(root, SELF_TEST).catch(() => {});
      }
    },

    // Sites the extension may look at by itself, and whether its page script is registered for each.
    async d5() {
      const { origins = [] } = await chrome.permissions.getAll();
      const web = origins.filter((pattern) => /^(https?|\*):\/\//.test(pattern));
      const access = summarizeAccess(origins);
      if (!web.length) return warn('doctor.d5.none');
      const registered = (await chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] }))[0]?.matches ?? [];
      const missing = web.filter((pattern) => !registered.includes(pattern));
      if (missing.length) return { ...fail('doctor.d5.unregistered', { n: missing.length }), action: 'repair-sites' };
      return access.all ? ok('doctor.d5.all') : ok('doctor.d5.some', { n: access.sites.length });
    },

    // Parts on disk: those of unfinished downloads are kept on purpose; those of no download are leftovers.
    async d6() {
      const jobs = new Map(env.jobs.list().map((job) => [job.id, job]));
      const staged = (await listStages(root)).filter((name) => name !== SELF_TEST);
      const leftovers = staged.filter((name) => !jobs.has(name) || FINISHED.includes(jobs.get(name).state));
      if (leftovers.length) return { ...warn('doctor.d6.leftover', { n: leftovers.length }), action: 'clean-leftovers', leftovers };
      return staged.length ? ok('doctor.d6.kept', { n: staged.length }) : ok('doctor.d6.none');
    },

    // The browser itself.
    async d7() {
      const { chromium, minimum, missing = [] } = env.browser;
      if (missing.length) return fail('doctor.d7.missing', { what: missing.join(', ') });
      if (!Number.isInteger(chromium)) return warn('doctor.d7.unknown');
      return chromium < minimum ? fail('doctor.d7.old', { version: chromium, needed: minimum }) : ok('doctor.d7.ok', { version: chromium });
    },
  };

  let running = null;
  async function runAll(onUpdate) {
    const list = CHECKS.map((id) => ({ id, result: 'pending', detail: null }));
    const tell = () => onUpdate(list.map((check) => ({ ...check })));
    for (const [index, id] of CHECKS.entries()) {
      list[index] = { id, result: 'running', detail: null };
      tell();
      let answer;
      try { answer = await checks[id](); } catch (error) { answer = fail('doctor.error', { error: nameOf(error) }); }
      list[index] = { id, ...answer };
      tell();
    }
    return list;
  }

  return {
    /** One run at a time: asking again while a run is going returns that run. */
    run(onUpdate = () => {}) {
      running ??= runAll(onUpdate).finally(() => { running = null; });
      return running;
    },
    /** The staged parts that belong to no download, or to one that is finished: what `clean` may remove. */
    async leftovers() {
      const jobs = new Map(env.jobs.list().map((job) => [job.id, job]));
      return (await listStages(root)).filter((name) => name !== SELF_TEST && (!jobs.has(name) || FINISHED.includes(jobs.get(name).state)));
    },
    /** Remove the staged parts the last run found to belong to no download. Returns how many were removed. */
    async clean(names) {
      const jobs = new Map(env.jobs.list().map((job) => [job.id, job]));
      let removed = 0;
      for (const name of names) {
        // Looked at again at the moment of removal: a download may have been added or continued since.
        if (jobs.has(name) && !FINISHED.includes(jobs.get(name).state)) continue;
        await removeStage(root, name);
        removed += 1;
      }
      return removed;
    },
  };
}

/** What this browser states about itself and offers. page: the page's global object; manifest: the extension's own. */
export function browserFacts(page, manifest) {
  const nav = page.navigator ?? {};
  const stated = nav.userAgentData?.brands?.find((item) => item.brand === 'Chromium')?.version ?? /\bChrome\/(\d+)/.exec(nav.userAgent ?? '')?.[1];
  const chromium = Number.parseInt(stated, 10);
  const needs = [
    ['folder picker', typeof page.showDirectoryPicker === 'function'],
    ['web locks', !!nav.locks],
    ['private file storage', typeof nav.storage?.getDirectory === 'function'],
    ['writable files', typeof page.FileSystemFileHandle?.prototype?.createWritable === 'function'],
    ['workers', typeof page.Worker === 'function'],
  ];
  return { chromium: Number.isInteger(chromium) ? chromium : null, minimum: Number.parseInt(manifest?.minimum_chrome_version, 10) || 0, missing: needs.filter(([, there]) => !there).map(([name]) => name) };
}
