// Turns the staged parts of a finished download into one file (task 3.4). What to do
// is decided by core/assembly.mjs; rewrapping runs in a worker (assemble-worker.mjs),
// because only a worker may read and write the private file system synchronously.
// The result is a Blob over files that already exist — nothing is copied into memory:
//   { blob, bytes, container, report }
import { assemblyRecipe } from '../core/assembly.mjs';

const MIME = { mp4: 'video/mp4', m4a: 'audio/mp4', webm: 'video/webm', mkv: 'video/x-matroska', mov: 'video/quicktime', mp3: 'audio/mpeg', ts: 'video/mp2t' };
// Failures after which handing over the parts as they are (when the recipe allows it) is still a good file.
const FALLS_BACK = ['unsupported-codec', 'unreadable', 'no-tracks', 'failed'];

export const assemblyError = (kind, detail = null) => Object.assign(new Error(detail ? `${kind}: ${detail}` : kind), { assembly: true, kind, detail });

async function join(stage, layout, step, fallbackFrom = null) {
  const files = [];
  for (const track of step.inputs) for (let unit = 0; unit < layout.tracks[track].units; unit += 1) files.push(await stage.read(track, unit));
  const blob = new Blob(files, { type: MIME[step.container] ?? 'application/octet-stream' });
  return { blob, bytes: blob.size, container: step.container, report: { action: 'join', fallbackFrom } };
}

function runWorker(spawn, message, { signal, onProgress }) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(assemblyError('aborted')); return; }
    const worker = spawn();
    const finish = (settle, value) => { signal?.removeEventListener('abort', stop); worker.terminate(); settle(value); };
    const stop = () => finish(reject, assemblyError('aborted'));
    signal?.addEventListener('abort', stop, { once: true });
    worker.onmessage = ({ data }) => {
      if (typeof data?.progress === 'number') onProgress(data.progress);
      else if (data?.ok) finish(resolve, data.ok);
      else finish(reject, assemblyError(typeof data?.error?.kind === 'string' ? data.error.kind : 'failed', data?.error?.detail ?? null));
    };
    worker.onerror = (event) => finish(reject, assemblyError('failed', String(event?.message ?? 'worker stopped').slice(0, 200)));
    worker.postMessage(message);
  });
}

/** spawn() starts the worker; onProgress(jobId, fraction) is called while a file is rewrapped. */
export function createAssembler({ spawn, onProgress = () => {} }) {
  return async function assemble({ job, layout, stage, signal, onProgress: tell = () => {} }) {
    const audioOnly = job.candidate?.audioOnly === true;
    const recipe = assemblyRecipe(layout, { audioOnly });
    let sizes;
    try { sizes = stage.sizes(); } catch { throw assemblyError('stage-lost'); }
    if (recipe.inputs.some((track) => (sizes[track] ?? []).length !== layout.tracks[track].units)) throw assemblyError('stage-lost');
    if (recipe.action === 'join') return join(stage, layout, recipe);

    const out = `out.${recipe.container}`;
    const expectVideo = !audioOnly && (layout.tracks.some((track) => track.kind === 'video') || Boolean(job.details?.height?.value ?? job.details?.height));
    try {
      const report = await runWorker(spawn, { path: stage.path(), inputs: recipe.inputs.map((track) => ({ track, sizes: sizes[track] })), out, audioOnly, expectVideo, expectedDuration: layout.duration ?? null },
        { signal, onProgress: (fraction) => { tell(fraction); onProgress(job.id, fraction); } });
      const file = await stage.file(out);
      const blob = file.type === MIME[recipe.container] ? file : new Blob([file], { type: MIME[recipe.container] });
      return { blob, bytes: blob.size, container: recipe.container, report: { action: 'remux', fallbackFrom: null, ...report } };
    } catch (error) {
      if (recipe.fallback && FALLS_BACK.includes(error?.kind)) return join(stage, layout, recipe.fallback, error.kind);
      throw error?.assembly ? error : assemblyError('failed', String(error?.message ?? error).slice(0, 200));
    }
  };
}
