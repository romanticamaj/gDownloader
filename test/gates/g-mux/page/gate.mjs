// Runs inside an extension page. Stages bytes into OPFS as fixed-size parts,
// asks the worker to convert them, and saves the result through chrome.downloads.
const CHUNK = 8 * 1024 * 1024;
const pad = (n) => String(n).padStart(6, '0');
const root = () => navigator.storage.getDirectory();

window.gate = {
  estimate: () => navigator.storage.estimate(),

  async stage(name, url, size) {
    const dir = await (await root()).getDirectoryHandle(name, { create: true });
    const started = performance.now();
    let count = 0;
    for (let offset = 0; offset < size; offset += CHUNK, count += 1) {
      const end = Math.min(size, offset + CHUNK) - 1;
      const response = await fetch(url, { headers: { Range: `bytes=${offset}-${end}` } });
      if (response.status !== 206) throw new Error(`Expected 206, got ${response.status}`);
      const writable = await (await dir.getFileHandle(`${pad(count)}.part`, { create: true })).createWritable();
      await writable.write(await response.arrayBuffer());
      await writable.close();
    }
    return { name, count, size, seconds: (performance.now() - started) / 1000 };
  },

  run(job) {
    return new Promise((resolve, reject) => {
      const worker = new Worker('worker.mjs', { type: 'module' });
      worker.onmessage = ({ data }) => {
        if (data.log) return console.log(data.log);
        worker.terminate();
        if (data.ok) resolve(data.ok); else reject(new Error(data.error));
      };
      worker.onerror = (event) => reject(new Error(event.message));
      worker.postMessage(job);
    });
  },

  async save(name) {
    const file = await (await (await root()).getFileHandle(name)).getFile();
    const url = URL.createObjectURL(file);
    const started = performance.now();
    const id = await chrome.downloads.download({ url, filename: `gate/${name}` });
    try {
      return await new Promise((resolve, reject) => {
        chrome.downloads.onChanged.addListener(async (delta) => {
          if (delta.id !== id || !delta.state) return;
          if (delta.state.current === 'interrupted') reject(new Error(`Download interrupted: ${delta.error?.current}`));
          if (delta.state.current === 'complete') {
            const [item] = await chrome.downloads.search({ id });
            resolve({ file: item.filename, bytes: item.fileSize, seconds: (performance.now() - started) / 1000 });
          }
        });
      });
    } finally {
      URL.revokeObjectURL(url);
    }
  },
};
