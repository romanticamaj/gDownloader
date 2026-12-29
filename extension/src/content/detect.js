// The page sensor: reports the video elements of one frame. A classic script, because
// it is injected as a content script. It only reads; it draws nothing, fetches nothing
// and exposes nothing to the page (it runs in the extension's isolated world).
// What it reports is turned into candidates by src/core/candidates.mjs.
(() => {
  const root = globalThis.__gdl ?? (globalThis.__gdl = {});
  if (root.detect) return;

  const MAX_VIDEOS = 32;
  const MAX_ELEMENTS = 50000;
  const MAX_JSON_LD = 200000;
  const MAX_RESOURCES = 64;
  const documentId = crypto.randomUUID();
  const known = new WeakMap();
  const watchedRoots = new WeakSet();
  const subscribers = new Set();
  const resources = [];
  let nextId = 0;
  let pending = null;

  function changed() {
    if (pending || !subscribers.size) return;
    pending = setTimeout(() => { pending = null; for (const notify of subscribers) notify(); }, 150);
  }

  const observer = new MutationObserver(changed);
  function watchRoot(node) {
    if (watchedRoots.has(node)) return;
    watchedRoots.add(node);
    observer.observe(node, { childList: true, subtree: true, attributes: true, attributeFilter: ['src'] });
  }

  // Each start of a load is a new epoch: the same address can be different media later.
  function register(video) {
    let entry = known.get(video);
    if (!entry) {
      // `loaded`: a load was already under way before the sensor first saw the element. `metWith`: the source it had then.
      const sourceNow = () => video.getAttribute('src') || video.currentSrc || '';
      entry = { id: `v${nextId += 1}`, epoch: 1, startedAt: null, previousStartedAt: null, loaded: video.networkState !== 0 || !!video.currentSrc, metWith: sourceNow() };
      known.set(video, entry);
      const bump = () => { entry.epoch += 1; changed(); };
      video.addEventListener('loadstart', () => {
        // The first announcement heard may be that of the very load the element was met in: the element is given its
        // source, the sensor meets it, and only then is the load announced. Same source: no earlier load is assumed.
        const sameLoad = entry.startedAt === null && entry.metWith !== '' && sourceNow() === entry.metWith;
        entry.previousStartedAt = entry.startedAt ?? (entry.loaded && !sameLoad ? 0 : null);
        entry.startedAt = Date.now();
        entry.loaded = true;
        bump();
      });
      video.addEventListener('emptied', bump);
      video.addEventListener('loadedmetadata', changed);
    }
    return entry;
  }

  const shadowOf = (element) => {
    try { return globalThis.chrome?.dom?.openOrClosedShadowRoot?.(element) ?? element.shadowRoot; } catch { return element.shadowRoot; }
  };

  function collect(node, out, budget) {
    watchRoot(node);
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_ELEMENT);
    for (let element = walker.nextNode(); element && budget.left > 0 && out.length < MAX_VIDEOS; element = walker.nextNode()) {
      budget.left -= 1;
      if (element.localName === 'video') out.push(element);
      const shadow = shadowOf(element);
      if (shadow) collect(shadow, out, budget);
    }
  }

  const text = (value) => (typeof value === 'string' && value.trim() ? value.trim().replace(/\s+/g, ' ').slice(0, 300) : null);

  function videoObjectName() {
    for (const script of [...document.querySelectorAll('script[type="application/ld+json"]')].slice(0, 8)) {
      if (script.textContent.length > MAX_JSON_LD) continue;
      let data;
      try { data = JSON.parse(script.textContent); } catch { continue; }
      const queue = [data];
      for (let steps = 0; queue.length && steps < 200; steps += 1) {
        const item = queue.shift();
        if (Array.isArray(item)) queue.push(...item.slice(0, 50));
        else if (item && typeof item === 'object') {
          const types = [].concat(item['@type'] ?? []);
          if (types.includes('VideoObject') && text(item.name)) return text(item.name);
          if (item['@graph']) queue.push(item['@graph']);
        }
      }
    }
    return null;
  }

  function describe(video) {
    const entry = register(video);
    const rect = video.getBoundingClientRect();
    const shown = rect.width > 0 && rect.height > 0 && (video.checkVisibility ? video.checkVisibility({ visibilityProperty: true }) : true);
    return {
      id: entry.id, epoch: entry.epoch, startedAt: entry.startedAt, previousStartedAt: entry.previousStartedAt,
      currentSrc: video.currentSrc || '', src: video.getAttribute('src') ? video.src : '',
      sources: [...video.querySelectorAll('source')].slice(0, 16).map((source) => ({ src: source.src || '', type: source.type || '' })),
      hasSrcObject: !!video.srcObject, hasMediaKeys: !!video.mediaKeys, readyState: video.readyState,
      width: video.videoWidth, height: video.videoHeight, duration: Number.isFinite(video.duration) ? video.duration : null,
      rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }, visible: shown,
      hints: { label: text(video.getAttribute('aria-label')), title: text(video.getAttribute('title')), caption: text(video.closest('figure')?.querySelector('figcaption')?.textContent) },
    };
  }

  // What this page loaded, from its own resource timing list. This is the only place a
  // playlist on another origin shows up when the extension was allowed this site alone.
  // Bounded: the newest are kept, and names that look like playlists outlive the rest.
  const playlistName = (url) => /\.(m3u8|mpd)([?#]|$)/i.test(url);
  // Media parts and page assets, which a playing page loads by the hundred.
  const plainlyNot = (url) => /\.(ts|m4s|mp4|m4a|aac|mp3|webm|js|mjs|css|json|png|jpe?g|gif|webp|avif|svg|ico|woff2?|html?|vtt|key|wasm|map)([?#]|$)/i.test(url);
  function noteResources(entries) {
    for (const entry of entries) {
      const type = entry.initiatorType;
      if (typeof entry.name !== 'string' || entry.name.length > 4096 || !/^https?:/i.test(entry.name)) continue;
      // Only loads that were answered and that the page could read; an attempt (status 0) proves nothing.
      if (entry.responseStatus !== 200 && entry.responseStatus !== 206) continue;
      if (!playlistName(entry.name) && ((type !== 'fetch' && type !== 'xmlhttprequest') || plainlyNot(entry.name))) continue;
      if (resources.some((item) => item.url === entry.name)) continue;
      resources.push({ url: entry.name, type, time: performance.timeOrigin + entry.startTime, status: entry.responseStatus });
      if (resources.length > MAX_RESOURCES) {
        const guess = resources.findIndex((item) => !playlistName(item.url));
        resources.splice(guess === -1 ? 0 : guess, 1);
      }
    }
  }
  try {
    new PerformanceObserver((list) => noteResources(list.getEntries())).observe({ type: 'resource', buffered: true });
  } catch { /* no timing list: the browser's own observation is all there is */ }

  root.detect = {
    /** Everything this frame knows right now, as plain data. */
    snapshot() {
      const videos = [];
      collect(document, videos, { left: MAX_ELEMENTS });
      return {
        documentId, url: location.href, top: window === window.top,
        hints: { pageTitle: text(document.title), ogTitle: text(document.querySelector('meta[property="og:title"]')?.content), videoObject: videoObjectName() },
        videos: videos.map(describe),
        resources: resources.slice(),
      };
    },
    /** The video elements themselves, for scripts in this same world that draw on them. */
    elements() {
      const videos = [];
      collect(document, videos, { left: MAX_ELEMENTS });
      return videos.map((video) => ({ id: register(video).id, element: video }));
    },
    /** Call `notify` (debounced) when videos appear, disappear or start loading something else. */
    subscribe(notify) { subscribers.add(notify); return () => subscribers.delete(notify); },
  };
})();
