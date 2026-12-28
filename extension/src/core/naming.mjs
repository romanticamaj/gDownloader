// Titles and file names. Everything that arrives here came from a web page and is
// untrusted: it is ranked by how closely it is tied to the video, then made safe.

const RANK = ['video-object', 'element-label', 'caption', 'site-adapter', 'response-filename', 'og-title', 'page-title', 'url'];
const CONFIDENCE = { 'video-object': 'high', 'element-label': 'high', 'site-adapter': 'high', caption: 'medium',
  'response-filename': 'medium', 'og-title': 'low', 'page-title': 'low', url: 'low' };
const EXTENSIONS = { mp4: 'mp4', m4a: 'm4a', ts: 'ts', webm: 'webm', mkv: 'mkv', mov: 'mov', mp3: 'mp3' };
const MEDIA_SUFFIX = /\.(mp4|m4v|m4a|m4s|mov|webm|mkv|ts|m3u8?|mpd|mp3|aac|flv|avi)$/i;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;
const GENERIC = /^(index|master|playlist|manifest|video|media|stream|chunklist|main|default|embed|player|watch)$/i;
const MAX_TITLE = 120;

// A path component that identifies rather than describes: UUIDs, hashes, mixed-case tokens.
function looksLikeIdentifier(value) {
  const text = value.replace(MEDIA_SUFFIX, '');
  if (GENERIC.test(text)) return true;
  if (/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text)) return true;
  if (/^[0-9a-f]{16,}$/i.test(text) || /^\d+$/.test(text)) return true;
  return /^[A-Za-z0-9_-]{10,}$/.test(text) && !/[-_ ]/.test(text) && /[a-z]/.test(text) && /[A-Z]/.test(text) && /\d/.test(text);
}

export function sanitizeTitle(value) {
  let text = String(value ?? '').normalize('NFC')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g, '')
    .replace(/[<>:"/\\|?*]+/g, ' ')
    .replace(/(^|\s)\.+(?=\s|$)/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
  text = [...text].slice(0, MAX_TITLE).join('').replace(/[. ]+$/, '');
  if (RESERVED.test(text)) text += '_';
  return text;
}

const fallbackTitle = ({ date, id }) => `video-${date}-${id}`;

export function suggestTitle(candidates, context) {
  const usable = candidates
    .filter((candidate) => candidate.matchesVideo !== false)
    .map((candidate) => ({ ...candidate, title: sanitizeTitle(candidate.value) }))
    .filter((candidate) => candidate.title && RANK.includes(candidate.from))
    .filter((candidate) => candidate.from !== 'url' || !looksLikeIdentifier(candidate.title))
    .sort((a, b) => RANK.indexOf(a.from) - RANK.indexOf(b.from));
  const best = usable[0];
  if (!best) return { title: fallbackTitle(context), from: 'fallback', confidence: 'none' };
  return { title: best.title, from: best.from, confidence: CONFIDENCE[best.from] };
}

export function fileName(title, container, context) {
  const extension = EXTENSIONS[container];
  if (!extension) throw new Error(`Unknown output container: ${container}`);
  const base = sanitizeTitle(sanitizeTitle(title).replace(MEDIA_SUFFIX, '')) || fallbackTitle(context);
  return `${base}.${extension}`;
}

// Adds the returned name to `taken`. Comparison ignores case because the common
// desktop filesystems do.
export function reserveName(name, taken) {
  const lower = new Set([...taken].map((entry) => entry.toLowerCase()));
  const dot = name.lastIndexOf('.');
  const base = dot > 0 ? name.slice(0, dot) : name;
  const suffix = dot > 0 ? name.slice(dot) : '';
  let candidate = name;
  for (let n = 2; lower.has(candidate.toLowerCase()); n += 1) candidate = `${base} (${n})${suffix}`;
  taken.add(candidate);
  return candidate;
}
