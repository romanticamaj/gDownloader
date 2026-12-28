// Decide what a response is from its content. Names and MIME labels lie.
const DASH = /^(<\?xml[^>]*>\s*)?(<!--[\s\S]*?-->\s*)*<MPD[\s>]/;

export function sniffManifest(text) {
  const body = String(text || '').replace(/^\uFEFF/, '').trimStart();
  if (body.startsWith('#EXTM3U')) return /#EXT-X-STREAM-INF/.test(body) ? 'hls-master' : 'hls-media';
  if (DASH.test(body)) return 'dash';
  return null;
}

// The first bytes of a body, before deciding whether to read it as text at all.
export function sniffBytes(bytes) {
  if (!bytes || !bytes.length) return null;
  return sniffManifest(new TextDecoder('utf-8').decode(bytes.subarray(0, 2048)));
}
