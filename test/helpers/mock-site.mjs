// A local web site for tests: pages with videos, media with controllable server
// behavior, and a record of every request. No test talks to a real site.
//
//   const site = await startSite();
//   const m = site.mount('talk', path.join(fixtures.root, 'hls-ts'), { token: true });
//   site.page('watch', `<video src="${m.url('index.m3u8')}"></video>`);
//   await page.goto(site.url('/p/watch'));
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const TYPES = { '.m3u8': 'application/vnd.apple.mpegurl', '.mpd': 'application/dash+xml', '.ts': 'video/mp2t',
  '.mp4': 'video/mp4', '.m4s': 'video/iso.segment', '.html': 'text/html; charset=utf-8', '.txt': 'text/plain' };

export async function startSite() {
  const mounts = new Map();
  const pages = new Map();
  const requests = [];
  const sockets = new Set();
  let counter = 0;

  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://x');
    const entry = { method: request.method, path: url.pathname, query: url.search, range: request.headers.range || null,
      cookie: request.headers.cookie || null, referer: request.headers.referer || null, origin: request.headers.origin || null, status: 0, bytes: 0 };
    requests.push(entry);
    // When the request arrived and when its connection ended, for counting what overlapped.
    entry.at = performance.now(); entry.end = null;
    response.on('close', () => { entry.end = performance.now(); });
    const finish = (status, headers = {}, body = '') => { entry.status = status; entry.bytes = Buffer.byteLength(body); response.writeHead(status, headers); response.end(body); };
    response.setHeader('Access-Control-Allow-Origin', request.headers.origin || '*');
    response.setHeader('Access-Control-Allow-Credentials', 'true');
    response.setHeader('Access-Control-Allow-Headers', 'Range');
    response.setHeader('Access-Control-Expose-Headers', 'Content-Range, Content-Length, Accept-Ranges, ETag');
    response.setHeader('Cache-Control', 'no-store');
    if (request.method === 'OPTIONS') return finish(204);

    if (url.pathname.startsWith('/p/')) {
      const page = pages.get(url.pathname.slice(3));
      if (!page) return finish(404);
      const html = typeof page.html === 'function' ? page.html() : page.html;
      return finish(200, { 'Content-Type': TYPES['.html'], ...(page.headers || {}) }, `<!doctype html><meta charset="utf-8"><title>${page.title}</title>${html}`);
    }
    if (url.pathname === '/favicon.ico') return finish(204);
    if (url.pathname === '/login') {
      return finish(200, { 'Content-Type': TYPES['.html'], 'Set-Cookie': 'session=ok; Path=/; SameSite=Lax' }, '<!doctype html><title>Signed in</title>');
    }

    const parts = url.pathname.split('/').filter(Boolean);
    const mount = parts[0] === 'm' ? mounts.get(parts[1]) : null;
    if (!mount) return finish(404);
    let rest = parts.slice(2);
    const o = mount.options;
    if (o.token) {
      const given = o.tokenAt === 'above-segments' ? rest.splice(-2, 1)[0] : rest.shift();
      if (given !== mount.token) return finish(403, {}, 'expired');
    }
    if (o.queryToken && url.searchParams.get('sig') !== mount.token) return finish(403, {}, 'expired');
    if (o.requireCookie && !/session=ok/.test(request.headers.cookie || '')) return finish(401, {}, 'sign in');
    // A server that answers one origin only: no permission header for anyone else, as a strict CDN does.
    if (o.allowOrigin) {
      if (request.headers.origin === o.allowOrigin) response.setHeader('Access-Control-Allow-Origin', o.allowOrigin); else { response.removeHeader('Access-Control-Allow-Origin'); response.removeHeader('Access-Control-Allow-Credentials'); }
    }
    if (o.requireOrigin && request.headers.origin !== o.requireOrigin) return finish(403, {}, 'origin');
    // Most servers expose no extra headers to scripts on other origins, and allow no extra request headers.
    if (o.expose === false) { response.removeHeader('Access-Control-Expose-Headers'); response.removeHeader('Access-Control-Allow-Headers'); }
    if (o.requireReferer && !(request.headers.referer || '').startsWith(o.requireReferer)) return finish(403, {}, 'referer');
    const name = rest.join('/');
    const fault = mount.faults.find((item) => item.times > 0 && item.match.test(name));
    if (fault) {
      fault.times -= 1;
      if (fault.status) return finish(fault.status, { ...(fault.retryAfter ? { 'Retry-After': String(fault.retryAfter) } : {}), ...(fault.location ? { Location: typeof fault.location === 'function' ? fault.location(name) : fault.location } : {}) }, 'fault');
    }
    const alias = o.alias?.[name] ?? name;
    const file = path.join(mount.dir, alias);
    if (!file.startsWith(mount.dir) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) return finish(404);
    let body = mount.rewrite ? mount.rewrite(alias, fs.readFileSync(file)) : null;
    const size = body ? body.length : fs.statSync(file).size;
    const headers = { 'Content-Type': o.contentType?.[name] ?? TYPES[path.extname(alias)] ?? 'application/octet-stream' };
    if (o.etag !== false) headers.ETag = `"${mount.version}-${size}"`;
    let start = 0;
    let end = size - 1;
    let status = 200;
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range || '');
    const validator = request.headers['if-range'];
    if (range && o.range !== false && (!validator || validator === headers.ETag)) {
      start = Number(range[1]);
      end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1;
      if (start >= size) return finish(416, { 'Content-Range': `bytes */${size}` });
      status = 206;
      headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
    }
    if (o.range !== false) headers['Accept-Ranges'] = 'bytes';
    if (o.contentLength !== false) headers['Content-Length'] = end - start + 1;
    entry.status = status;
    response.writeHead(status, headers);
    if (request.method === 'HEAD') return response.end();
    const data = body ? body.subarray(start, end + 1) : null;
    const cut = fault?.cutAfter ?? null;
    const stream = data ? null : fs.createReadStream(file, { start, end });
    const send = async (chunk) => {
      if (o.delayMs) await new Promise((resolve) => setTimeout(resolve, o.delayMs));
      if (cut !== null && entry.bytes + chunk.length > cut) {
        // Flush the partial body before dropping the connection, as a failing server would.
        await new Promise((resolve) => response.write(chunk.subarray(0, Math.max(0, cut - entry.bytes)), resolve));
        entry.bytes = cut; entry.cut = true;
        response.destroy();
        return false;
      }
      entry.bytes += chunk.length;
      response.write(chunk);
      return true;
    };
    if (data) { if (await send(data)) response.end(); return undefined; }
    for await (const chunk of stream) if (!(await send(chunk))) { stream.destroy(); return undefined; }
    response.end();
    return undefined;
  });
  server.on('connection', (socket) => { sockets.add(socket); socket.on('close', () => sockets.delete(socket)); });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const origin = `http://127.0.0.1:${port}`;

  return {
    origin,
    /** The same server under a second host name: a different origin for frames. */
    otherOrigin: `http://localhost:${port}`,
    requests,
    url: (pathname) => origin + pathname,
    page(name, html, { title = name, headers } = {}) { pages.set(name, { html, title, headers }); return `${origin}/p/${name}`; },
    mount(name, dir, options = {}) {
      const mount = { dir: path.resolve(dir), options, faults: [], token: options.token || options.queryToken ? `tok${counter += 1}` : null, version: 1, rewrite: options.rewrite ?? null };
      mounts.set(name, mount);
      const base = (host = origin) => `${host}/m/${name}/`;
      return {
        /** URL of a file. With a path token it sits right after the mount, or directly above the file. */
        url(file, { host } = {}) {
          if (options.queryToken) return `${base(host)}${file}?sig=${mount.token}`;
          if (!options.token) return base(host) + file;
          if (options.tokenAt !== 'above-segments') return `${base(host)}${mount.token}/${file}`;
          const pieces = file.split('/');
          pieces.splice(-1, 0, mount.token);
          return base(host) + pieces.join('/');
        },
        get token() { return mount.token; },
        /** Invalidate the current signature and issue a new one. */
        rotate() { mount.token = `tok${counter += 1}`; return mount.token; },
        /** Serve different files from now on, as if the URL now pointed at other media. */
        swap(dirNow) { mount.dir = path.resolve(dirNow); mount.version += 1; },
        fail(match, fault) { mount.faults.push({ match, times: 1, ...fault }); },
        set(changes) { Object.assign(options, changes); },
      };
    },
    requestsFor: (pattern) => requests.filter((entry) => pattern.test(entry.path)),
    clearRequests() { requests.length = 0; },
    async close() { for (const socket of sockets) socket.destroy(); await new Promise((resolve) => server.close(resolve)); },
  };
}
