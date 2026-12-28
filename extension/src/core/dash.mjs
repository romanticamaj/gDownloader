// DASH manifests (static, single period): text in, tracks out. Nothing here makes a request.
import { MAX_SEGMENTS, MAX_TEMPLATE_WIDTH, MAX_URL_LENGTH } from './constants.mjs';
import { resolveUrl, unsupported } from './errors.mjs';
import { atOrBelow, positive } from './select.mjs';

const MAX_DEPTH = 64;

// Remove (or unwrap) every `open ... close` span in one pass. An unterminated span is
// refused: scanning for its end again from every later opener would be quadratic.
function strip(source, open, close, keepInner) {
  let out = '';
  let at = 0;
  for (;;) {
    const start = source.indexOf(open, at);
    if (start === -1) return out + source.slice(at);
    const end = source.indexOf(close, start + open.length);
    if (end === -1) throw unsupported('template', 'unterminated');
    out += source.slice(at, start) + (keepInner ? source.slice(start + open.length, end) : '');
    at = end + close.length;
  }
}

// Minimal XML reader: elements, attributes and text. Namespace prefixes are dropped.
function parseXml(text) {
  const source = strip(strip(strip(String(text), '<!--', '-->', false), '<?', '?>', false), '<![CDATA[', ']]>', true);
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
    if (stack.length > MAX_DEPTH) throw unsupported('template', 'nesting');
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
  if (template.length > MAX_URL_LENGTH) throw unsupported('template', 'length');
  for (const value of Object.values(values)) if (String(value ?? '').length > MAX_URL_LENGTH) throw unsupported('url-too-long');
  return template.replace(/\$(\w*)(?:%0(\d+)d)?\$/g, (all, name, width) => {
    if (!name) return '$';
    if (!(name in values)) throw unsupported('template', name);
    if (Number(width) > MAX_TEMPLATE_WIDTH) throw unsupported('template', 'width');
    return String(values[name]).padStart(Number(width) || 0, '0');
  });
}

const setKind = (set) => set.attrs.contentType || set.attrs.mimeType || child(set, 'Representation')?.attrs.mimeType || '';

/** The video representations a manifest offers, for display. Empty when there are none or it is not DASH. */
export function dashVariants(text) {
  let mpd;
  try { mpd = child(parseXml(text), 'MPD'); } catch { return []; }
  const set = mpd && children(mpd, 'Period').flatMap((period) => children(period, 'AdaptationSet')).find((item) => setKind(item).startsWith('video'));
  if (!set) return [];
  return children(set, 'Representation').slice(0, 64).map((node) => ({ height: Number(node.attrs.height || set.attrs.height) || null, width: Number(node.attrs.width || set.attrs.width) || null,
    frameRate: rate(node.attrs.frameRate || set.attrs.frameRate), bandwidth: Number(node.attrs.bandwidth) || null }));
}

export function dashTracks(text, url, { maxHeight } = {}) {
  const mpd = child(parseXml(text), 'MPD');
  if (!mpd) throw unsupported('not-dash');
  if ((mpd.attrs.type || 'static') !== 'static') throw unsupported('live');
  const periods = children(mpd, 'Period');
  if (periods.length !== 1) throw unsupported('multi-period', String(periods.length));
  const period = periods[0];
  const duration = isoDuration(period.attrs.duration) ?? isoDuration(mpd.attrs.mediaPresentationDuration);
  const base = (from, node) => { const b = child(node, 'BaseURL'); return b && b.text ? resolveUrl(b.text, from) : from; };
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
    const info = { id: node.attrs.id ?? null, bandwidth: Number(node.attrs.bandwidth) || null,
      ...(kind === 'video' ? { width: Number(node.attrs.width || set.attrs.width) || null, height: Number(node.attrs.height || set.attrs.height) || null,
        frameRate: rate(node.attrs.frameRate || set.attrs.frameRate) } : {}),
      codecs: node.attrs.codecs || set.attrs.codecs || null };
    if (!templates.length) {
      // A list that only gives byte ranges of the representation's own file is still one whole file.
      const listed = child(node, 'SegmentList') || child(set, 'SegmentList');
      if (listed && (!child(node, 'BaseURL')?.text || children(listed, 'SegmentURL').some(s => s.attrs.media))) throw unsupported('segment-list');
      if (!child(node, 'BaseURL')?.text) throw unsupported('no-addressing');
      // One self-contained file per representation: fetch it whole instead of parsing its index.
      tracks.push({ kind, container: 'fmp4', file: base(setBase, node), info });
      continue;
    }
    const template = Object.assign({}, ...templates.map(t => t.attrs));
    const timeline = child(templates.at(-1), 'SegmentTimeline') || child(templates[0], 'SegmentTimeline');
    if (!template.media || !template.initialization) throw unsupported('template', 'media/initialization');
    const repBase = base(setBase, node), timescale = template.timescale === undefined ? 1 : positive(template.timescale);
    if (!timescale) throw unsupported('template', 'timescale');
    const common = { RepresentationID: node.attrs.id, Bandwidth: node.attrs.bandwidth };
    const segments = [];
    let number = Number(template.startNumber ?? 1);
    if (timeline) {
      let time = 0;
      for (const s of children(timeline, 'S')) {
        if (s.attrs.t !== undefined) time = Number(s.attrs.t);
        const d = positive(s.attrs.d);
        let repeat = Number(s.attrs.r || 0);
        if (!d || !Number.isInteger(repeat) || !Number.isFinite(time)) throw unsupported('template', 'timeline');
        if (repeat < 0) { if (duration === null) throw unsupported('template', 'open repeat'); repeat = Math.max(Math.ceil((duration * timescale - time) / d) - 1, 0); }
        if (segments.length + repeat + 1 > MAX_SEGMENTS) throw unsupported('too-many-segments');
        for (let i = 0; i <= repeat; i++, time += d) segments.push(resolveUrl(fill(template.media, { ...common, Number: number++, Time: time }), repBase));
      }
    } else {
      const each = positive(template.duration);
      if (!each || duration === null) throw unsupported('template', 'duration');
      const count = Math.ceil(duration / (each / timescale) - 1e-6);
      if (count > MAX_SEGMENTS) throw unsupported('too-many-segments');
      for (let i = 0; i < count; i++) segments.push(resolveUrl(fill(template.media, { ...common, Number: number++ }), repBase));
    }
    if (!segments.length) throw unsupported('empty');
    tracks.push({ kind, container: 'fmp4', init: resolveUrl(fill(template.initialization, common), repBase), segments, info });
  }
  if (!tracks.length) throw unsupported('empty');
  return { duration, tracks };
}
