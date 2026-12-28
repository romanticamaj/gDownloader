// A layout the planner refuses. `reason` is a stable code the interface translates.
import { MAX_URL_LENGTH } from './constants.mjs';

export function unsupported(reason, detail) {
  const error = new Error(`Unsupported layout: ${reason}${detail ? ` (${detail})` : ''}`);
  error.reason = reason;
  return error;
}

// Resolve a reference from untrusted text. The limit applies to the result, since a
// short reference against a long base, or a long identifier in a template, both grow it.
export function resolveUrl(reference, base) {
  if (String(reference).length > MAX_URL_LENGTH || String(base).length > MAX_URL_LENGTH) throw unsupported('url-too-long');
  const href = new URL(reference, base).href;
  if (href.length > MAX_URL_LENGTH) throw unsupported('url-too-long');
  return href;
}
