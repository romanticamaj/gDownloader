// Decide what a response is from its content. Names and MIME labels lie.

// Skips an XML declaration and leading comments with index scans, never a nested
// pattern: the body is untrusted and can be megabytes of unterminated comments.
function startsWithMpd(body) {
  let at = 0;
  const skipSpace = () => { while (at < body.length && /\s/.test(body[at])) at += 1; };
  if (body.startsWith('<?xml', at)) {
    const end = body.indexOf('>', at);
    if (end < 0) return false;
    at = end + 1;
  }
  for (skipSpace(); body.startsWith('<!--', at); skipSpace()) {
    const end = body.indexOf('-->', at + 4);
    if (end < 0) return false;
    at = end + 3;
  }
  return body.startsWith('<MPD', at) && /[\s>]/.test(body[at + 4] ?? '');
}

export function sniffManifest(text) {
  const body = String(text || '').replace(/^\uFEFF/, '').trimStart();
  if (body.startsWith('#EXTM3U')) return /#EXT-X-STREAM-INF/.test(body) ? 'hls-master' : 'hls-media';
  if (startsWithMpd(body)) return 'dash';
  return null;
}

// The first bytes of a body, before deciding whether to read it as text at all.
export function sniffBytes(bytes) {
  if (!bytes || !bytes.length) return null;
  return sniffManifest(new TextDecoder('utf-8').decode(bytes.subarray(0, 2048)));
}
