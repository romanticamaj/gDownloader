// The worker that rewraps staged parts (see assemble.mjs). It gets
//   { path, inputs: [{ track, sizes }], out, audioOnly, expectVideo, expectedDuration }
// reads the parts of each track as one file through synchronous access handles, a few
// open at a time, and writes `out` beside them. It answers { progress }, then { ok: report }
// or { error: { kind, detail } }.
import * as lib from '../../vendor/mediabunny/mediabunny.min.mjs';
import { createPartsReader } from './parts-reader.mjs';
import { remux } from './remux.mjs';

const OUTPUT = /^out\.[a-z0-9]{2,4}$/;
const ID = /^[A-Za-z0-9_-]{1,64}$/;
const quota = (error) => error?.name === 'QuotaExceededError';

self.onmessage = async ({ data: job }) => {
  const readers = [];
  let out = null;
  let failed = null;
  try {
    if (!Array.isArray(job?.path) || job.path.length !== 2 || !job.path.every((name) => ID.test(name)) || !OUTPUT.test(job.out) || !Array.isArray(job.inputs)) throw new Error('Malformed request');
    let dir = await navigator.storage.getDirectory();
    for (const name of job.path) dir = await dir.getDirectoryHandle(name);
    const inputs = [];
    for (const item of job.inputs) {
      if (!Number.isInteger(item.track) || !Array.isArray(item.sizes)) throw new Error('Malformed request');
      const folder = await dir.getDirectoryHandle(`t${item.track}`);
      const reader = createPartsReader({ sizes: item.sizes, open: async (index) => (await folder.getFileHandle(String(index))).createSyncAccessHandle() });
      readers.push(reader);
      inputs.push({ size: reader.size, read: reader.read });
    }
    out = await (await dir.getFileHandle(job.out, { create: true })).createSyncAccessHandle();
    out.truncate(0);
    const sink = {
      write(bytes, position) { try { out.write(bytes, { at: position }); } catch (error) { failed = failed ?? error; throw error; } },
      reset() { out.truncate(0); },
    };
    let last = 0;
    const report = await remux({ lib, inputs, sink, audioOnly: job.audioOnly === true, expectVideo: job.expectVideo === true, expectedDuration: job.expectedDuration ?? null,
      onProgress: (fraction) => { const now = performance.now(); if (now - last > 250) { last = now; self.postMessage({ progress: fraction }); } } });
    out.flush();
    report.bytes = out.getSize();
    self.postMessage({ ok: report });
  } catch (error) {
    const kind = quota(error) || quota(failed) ? 'quota' : typeof error?.kind === 'string' ? error.kind : 'failed';
    self.postMessage({ error: { kind, detail: error?.detail ?? (error?.kind ? null : String(error?.message ?? error).slice(0, 200)) } });
  } finally {
    try { out?.close(); } catch { /* already closed */ }
    for (const reader of readers) await reader.close().catch(() => {});
  }
};
