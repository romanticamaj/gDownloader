/* Page video probe: reference experiment for VID-06 / INFO-01 / INFO-02. Not product code.
   Node: require() for the pure functions. Browser: evaluate the file, then call
   `await window.__gdProbe.collect()` for a JSON report of the page's videos. It only
   reads the DOM and makes a bounded number of small manifest requests. */
(function () {
  'use strict';

  function sniffManifest(text) {
    const body = String(text || '').replace(/^\uFEFF/, '').trimStart();
    if (body.startsWith('#EXTM3U')) return /#EXT-X-STREAM-INF/.test(body) ? 'hls-master' : 'hls-media';
    if (/^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<MPD[\s>]/.test(body)) return 'dash';
    return null;
  }

  const attribute = (line, name) => line.match(new RegExp('(?:[:,])' + name + '=("([^"]*)"|[^,]*)'))?.slice(1, 3)
    .reverse().find(value => value !== undefined);

  function describeHls(text) {
    const kind = sniffManifest(text);
    if (kind !== 'hls-master' && kind !== 'hls-media') return null;
    const list = String(text).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
    const unsupported = [];
    const flag = (pattern, reason) => { if (list.some(line => pattern.test(line))) unsupported.push(reason); };
    flag(/^#EXT-X-(SESSION-)?KEY:(?!METHOD=NONE)/, 'encrypted');
    flag(/^#EXT-X-MAP:/, 'fmp4');
    flag(/^#EXT-X-MEDIA:.*TYPE=(AUDIO|VIDEO)/, 'separate-tracks');
    flag(/^#EXT-X-DISCONTINUITY$/, 'discontinuity');
    flag(/^#EXT-X-BYTERANGE:/, 'byterange');
    if (kind === 'hls-master') {
      const variants = [];
      list.forEach((line, i) => {
        if (!line.startsWith('#EXT-X-STREAM-INF:')) return;
        const size = attribute(line, 'RESOLUTION')?.match(/^(\d+)x(\d+)$/);
        const rate = Number(attribute(line, 'FRAME-RATE'));
        variants.push({ uri: list[i + 1], bandwidth: Number(attribute(line, 'BANDWIDTH')) || null,
          width: size ? Number(size[1]) : null, height: size ? Number(size[2]) : null,
          frameRate: rate || null, codecs: attribute(line, 'CODECS') || null });
      });
      return { kind, variants, unsupported };
    }
    const durations = list.filter(line => line.startsWith('#EXTINF:')).map(line => parseFloat(line.slice(8)));
    if (!list.includes('#EXT-X-ENDLIST')) unsupported.push('live');
    return { kind, segments: durations.length, unsupported,
      duration: Math.round(durations.reduce((sum, value) => sum + value, 0) * 1000) / 1000 };
  }

  const hint = (url, type) => /mpegurl/i.test(type || '') || /\.m3u8?(\?|#|$)/i.test(url) ? 'hls'
    : /dash\+xml/i.test(type || '') || /\.mpd(\?|#|$)/i.test(url) ? 'dash' : 'file';

  // `observed` are page-level manifest responses already confirmed by content.
  function classifyVideo(video, observed = []) {
    const current = video.currentSrc || video.src || '';
    const declared = (video.sources || []).filter(source => /^https?:/i.test(source.src))
      .map(source => ({ url: source.src, evidence: 'declared-source', hint: hint(source.src, source.type) }));
    const seen = observed.map(item => ({ url: item.url, evidence: 'observed-response', hint: item.kind.split('-')[0] }));
    if (video.hasMediaKeys) return { kind: 'protected', state: 'unsupported', candidates: [] };
    if (video.hasSrcObject) return { kind: 'media-stream', state: 'unsupported', candidates: [] };
    if (/^https?:/i.test(current)) {
      const evidence = !video.src && declared.some(d => d.url === current) ? 'declared-source' : 'element-src';
      return { kind: 'http', state: 'candidate', candidates: [{ url: current, evidence, hint: hint(current) }] };
    }
    const candidates = declared.length ? declared : seen;
    const kind = !current.startsWith('blob:') ? 'empty' : candidates.some(c => c.hint !== 'file') ? 'media-source' : 'blob';
    // No DASH adapter exists; say so instead of offering a download that cannot run.
    if (candidates.length && candidates.every(c => c.hint === 'dash')) return { kind, state: 'unsupported', reason: 'dash', candidates };
    return { kind, state: candidates.length ? 'candidate' : 'needs-source', candidates };
  }

  function estimateSize({ duration, bandwidth, samples = [] } = {}) {
    if (!(duration > 0)) return null;
    if (bandwidth > 0) {
      const bytes = Math.round(bandwidth / 8 * duration);
      return { basis: 'declared-bitrate', bytes, low: bytes, high: bytes };
    }
    const rates = samples.filter(sample => sample.duration > 0 && sample.bytes > 0).map(sample => sample.bytes / sample.duration);
    if (!rates.length) return null;
    const mean = rates.reduce((sum, rate) => sum + rate, 0) / rates.length;
    return { basis: 'samples', bytes: Math.round(mean * duration),
      low: Math.round(Math.min(...rates) * duration), high: Math.round(Math.max(...rates) * duration) };
  }

  // Browser-only collector. Reports hosts and paths without query strings.
  async function collect({ maxManifests = 4, timeoutMs = 8000 } = {}) {
    const clean = url => { try { const u = new URL(url, location.href); return u.protocol === 'blob:' ? 'blob:' : u.origin + u.pathname; } catch { return String(url).slice(0, 40); } };
    const roots = [document];
    for (let i = 0; i < roots.length; i++) {
      for (const element of roots[i].querySelectorAll('*')) if (element.shadowRoot) roots.push(element.shadowRoot);
    }
    const videos = roots.flatMap(root => Array.from(root.querySelectorAll('video')));
    const frames = roots.flatMap(root => Array.from(root.querySelectorAll('iframe'))).map(frame => {
      let sameOrigin = false; try { sameOrigin = !!frame.contentDocument; } catch {}
      return { src: /^https?:/i.test(frame.src) ? clean(frame.src) : '', sameOrigin };
    }).filter(frame => frame.src);
    const resources = performance.getEntriesByType('resource');
    const inspect = async url => {
      try {
        const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
        const text = (await response.text()).slice(0, 2000000);
        return { status: response.status, contentType: response.headers.get('content-type'), text };
      } catch (error) { return { error: error.name }; }
    };
    const named = resources.map(r => r.name).filter(name => hint(name) !== 'file');
    const observed = [];
    for (const url of [...new Set(named)].slice(-maxManifests)) {
      const result = await inspect(url);
      const kind = result.text ? sniffManifest(result.text) : null;
      if (kind) observed.push({ url, kind });
    }
    const report = [];
    for (const element of videos) {
      const snapshot = { src: element.getAttribute('src') ? element.src : '', currentSrc: element.currentSrc,
        sources: Array.from(element.querySelectorAll('source')).map(s => ({ src: s.src, type: s.type })),
        hasSrcObject: !!element.srcObject, hasMediaKeys: !!element.mediaKeys };
      const result = classifyVideo(snapshot, observed);
      const entry = { kind: result.kind, state: result.state, reason: result.reason,
        element: { width: element.videoWidth || null, height: element.videoHeight || null,
          duration: Number.isFinite(element.duration) ? Math.round(element.duration * 10) / 10 : null,
          readyState: element.readyState, visible: element.getClientRects().length > 0,
          inShadow: element.getRootNode() !== document },
        candidates: [] };
      for (const candidate of result.candidates.slice(0, 2)) {
        const item = { url: clean(candidate.url), evidence: candidate.evidence, hint: candidate.hint };
        if (candidate.hint === 'file') {
          const timing = resources.find(r => r.name === candidate.url);
          item.bytes = timing?.encodedBodySize || null;
        } else {
          const result = await inspect(candidate.url);
          item.status = result.status || result.error;
          item.contentType = result.contentType || null;
          item.manifest = result.text ? sniffManifest(result.text) : null;
          let info = item.manifest?.startsWith('hls') ? describeHls(result.text) : null;
          if (info?.kind === 'hls-master') {
            item.variants = info.variants.map(({ uri, ...rest }) => rest);
            const best = info.variants.slice().sort((a, b) => b.bandwidth - a.bandwidth)[0];
            const media = best && await inspect(new URL(best.uri, candidate.url).href);
            const detail = media?.text ? describeHls(media.text) : null;
            if (detail) { item.media = { segments: detail.segments, duration: detail.duration, unsupported: [...info.unsupported, ...detail.unsupported] };
              item.estimate = estimateSize({ duration: detail.duration, bandwidth: best.bandwidth }); }
          } else if (info) item.media = { segments: info.segments, duration: info.duration, unsupported: info.unsupported };
        }
        entry.candidates.push(item);
      }
      report.push(entry);
    }
    return { page: location.origin, videos: report, observedManifests: observed.map(o => ({ url: clean(o.url), kind: o.kind })),
      frames: frames.slice(0, 8), mediaResourceCount: named.length };
  }

  const api = { sniffManifest, describeHls, classifyVideo, estimateSize };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else window.__gdProbe = { ...api, collect };
})();
