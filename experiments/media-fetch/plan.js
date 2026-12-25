/* Transfer plans for fMP4/separate-track HLS and a DASH subset. Reference experiment, not product code.
   Pure functions: text in, ordered resource URLs out. No network access here. */
'use strict';

function unsupported(reason, detail) {
  const error = new Error('Unsupported layout: ' + reason + (detail ? ' (' + detail + ')' : ''));
  error.reason = reason;
  return error;
}
const lines = text => String(text).replace(/^\uFEFF/, '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
function attributes(line) {
  const result = {};
  for (const match of line.slice(line.indexOf(':') + 1).matchAll(/([A-Z0-9-]+)=("([^"]*)"|[^,]*)/g)) {
    result[match[1]] = match[3] !== undefined ? match[3] : match[2];
  }
  return result;
}
const atOrBelow = (items, maxHeight) => {
  const sorted = items.slice().sort((a, b) => b.bandwidth - a.bandwidth);
  return sorted.find(item => !maxHeight || !item.height || item.height <= maxHeight) || sorted.at(-1);
};

function selectHls(text, url, { maxHeight } = {}) {
  const list = lines(text), variants = [], audio = [];
  list.forEach((line, i) => {
    if (line.startsWith('#EXT-X-MEDIA:')) {
      const a = attributes(line);
      if (a.TYPE === 'AUDIO') audio.push(a);
    } else if (line.startsWith('#EXT-X-STREAM-INF:')) {
      const a = attributes(line), size = (a.RESOLUTION || '').match(/^(\d+)x(\d+)$/);
      if (!list[i + 1] || list[i + 1].startsWith('#')) throw unsupported('invalid-master');
      variants.push({ url: new URL(list[i + 1], url).href, bandwidth: Number(a.BANDWIDTH) || 0,
        width: size ? Number(size[1]) : null, height: size ? Number(size[2]) : null,
        frameRate: Number(a['FRAME-RATE']) || null, codecs: a.CODECS || null, group: a.AUDIO || null });
    }
  });
  if (!variants.length) throw unsupported('invalid-master');
  const { group, ...video } = atOrBelow(variants, maxHeight);
  const renditions = audio.filter(a => a['GROUP-ID'] === group && a.URI);
  const chosen = renditions.find(a => a.DEFAULT === 'YES') || renditions[0];
  return { video, audio: chosen ? { url: new URL(chosen.URI, url).href, name: chosen.NAME || null } : null };
}

function hlsTrack(text, url) {
  const list = lines(text);
  if (list[0] !== '#EXTM3U') throw unsupported('not-hls');
  let init = null, duration = 0;
  const segments = [];
  for (const line of list) {
    if (/^#EXT-X-(SESSION-)?KEY:/.test(line)) { if (attributes(line).METHOD !== 'NONE') throw unsupported('encrypted'); }
    else if (line.startsWith('#EXT-X-BYTERANGE:')) throw unsupported('byterange');
    else if (line === '#EXT-X-DISCONTINUITY') throw unsupported('discontinuity');
    else if (line.startsWith('#EXT-X-MAP:')) {
      const a = attributes(line), next = new URL(a.URI, url).href;
      if (a.BYTERANGE) throw unsupported('byterange');
      if (init && init !== next) throw unsupported('multiple-init');
      init = next;
    } else if (line.startsWith('#EXTINF:')) duration += parseFloat(line.slice(8));
    else if (!line.startsWith('#')) segments.push(new URL(line, url).href);
  }
  if (!list.includes('#EXT-X-ENDLIST')) throw unsupported('live');
  if (!segments.length) throw unsupported('empty');
  return { container: init ? 'fmp4' : 'ts', init, duration: Math.round(duration * 1000) / 1000, segments };
}

// Minimal XML reader: elements, attributes and text. Namespace prefixes are dropped.
function parseXml(text) {
  const source = String(text).replace(/<!--[\s\S]*?-->/g, '').replace(/<\?[\s\S]*?\?>/g, '').replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1');
  const root = { name: '#root', attrs: {}, children: [], text: '' }, stack = [root];
  for (const match of source.matchAll(/<(\/?)([\w:.-]+)((?:\s+[\w:.-]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g)) {
    const top = stack.at(-1);
    if (match[5] !== undefined) { top.text += match[5].trim(); continue; }
    if (match[1]) { if (stack.length > 1) stack.pop(); continue; }
    const node = { name: match[2].split(':').pop(), attrs: {}, children: [], text: '' };
    for (const a of match[3].matchAll(/([\w:.-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      node.attrs[a[1].split(':').pop()] = (a[2] ?? a[3]).replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
    }
    top.children.push(node);
    if (!match[4]) stack.push(node);
  }
  return root;
}
const child = (node, name) => node.children.find(c => c.name === name);
const children = (node, name) => node.children.filter(c => c.name === name);
const has = (node, name) => node.children.some(c => c.name === name || has(c, name));
function isoDuration(value) {
  const m = String(value || '').match(/^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:([\d.]+)S)?)?$/);
  return m ? (Number(m[1] || 0) * 86400 + Number(m[2] || 0) * 3600 + Number(m[3] || 0) * 60 + Number(m[4] || 0)) : null;
}
function rate(value) {
  if (!value) return null;
  const [n, d] = String(value).split('/').map(Number);
  return Math.round(n / (d || 1) * 1000) / 1000 || null;
}
function fill(template, values) {
  return template.replace(/\$(\w*)(?:%0(\d+)d)?\$/g, (all, name, width) => {
    if (!name) return '$';
    if (!(name in values)) throw unsupported('template', name);
    return String(values[name]).padStart(Number(width) || 0, '0');
  });
}

function dashTracks(text, url, { maxHeight } = {}) {
  const mpd = child(parseXml(text), 'MPD');
  if (!mpd) throw unsupported('not-dash');
  if ((mpd.attrs.type || 'static') !== 'static') throw unsupported('live');
  const periods = children(mpd, 'Period');
  if (periods.length !== 1) throw unsupported('multi-period', String(periods.length));
  const period = periods[0];
  const duration = isoDuration(period.attrs.duration) ?? isoDuration(mpd.attrs.mediaPresentationDuration);
  const base = (from, node) => { const b = child(node, 'BaseURL'); return b && b.text ? new URL(b.text, from).href : from; };
  const periodBase = base(base(url, mpd), period);
  const tracks = [];
  for (const kind of ['video', 'audio']) {
    const set = children(period, 'AdaptationSet').find(s => {
      const type = s.attrs.contentType || s.attrs.mimeType || child(s, 'Representation')?.attrs.mimeType || '';
      return type.startsWith(kind);
    });
    if (!set) continue;
    if (has(set, 'ContentProtection')) throw unsupported('protected');
    const setBase = base(periodBase, set);
    const representations = children(set, 'Representation').map(r => ({ node: r, bandwidth: Number(r.attrs.bandwidth) || 0,
      height: Number(r.attrs.height || set.attrs.height) || null }));
    if (!representations.length) throw unsupported('empty');
    const { node } = atOrBelow(representations, kind === 'video' ? maxHeight : undefined);
    const templates = [child(set, 'SegmentTemplate'), child(node, 'SegmentTemplate')].filter(Boolean);
    if (!templates.length) throw unsupported('segment-base');
    const template = Object.assign({}, ...templates.map(t => t.attrs));
    const timeline = child(templates.at(-1), 'SegmentTimeline') || child(templates[0], 'SegmentTimeline');
    if (!template.media || !template.initialization) throw unsupported('template', 'media/initialization');
    const repBase = base(setBase, node), timescale = Number(template.timescale) || 1;
    const common = { RepresentationID: node.attrs.id, Bandwidth: node.attrs.bandwidth };
    const segments = [];
    let number = Number(template.startNumber ?? 1);
    if (timeline) {
      let time = 0;
      for (const s of children(timeline, 'S')) {
        if (s.attrs.t !== undefined) time = Number(s.attrs.t);
        const d = Number(s.attrs.d);
        let repeat = Number(s.attrs.r || 0);
        if (repeat < 0) { if (duration === null) throw unsupported('template', 'open repeat'); repeat = Math.ceil((duration * timescale - time) / d) - 1; }
        for (let i = 0; i <= repeat; i++, time += d) segments.push(new URL(fill(template.media, { ...common, Number: number++, Time: time }), repBase).href);
      }
    } else {
      if (!template.duration || duration === null) throw unsupported('template', 'duration');
      const count = Math.ceil(duration / (Number(template.duration) / timescale) - 1e-6);
      for (let i = 0; i < count; i++) segments.push(new URL(fill(template.media, { ...common, Number: number++ }), repBase).href);
    }
    if (!segments.length) throw unsupported('empty');
    tracks.push({ kind, container: 'fmp4', init: new URL(fill(template.initialization, common), repBase).href, segments,
      info: { id: node.attrs.id ?? null, bandwidth: Number(node.attrs.bandwidth) || null,
        ...(kind === 'video' ? { width: Number(node.attrs.width || set.attrs.width) || null, height: Number(node.attrs.height || set.attrs.height) || null,
          frameRate: rate(node.attrs.frameRate || set.attrs.frameRate) } : {}),
        codecs: node.attrs.codecs || set.attrs.codecs || null } });
  }
  if (!tracks.length) throw unsupported('empty');
  return { duration, tracks };
}

module.exports = { selectHls, hlsTrack, dashTracks, unsupported };
