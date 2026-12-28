// How an address taken from a web page or a manifest may be requested. Such an
// address is chosen by whoever wrote the page; a request made with the user's
// session, or aimed at the user's own network, must not be theirs to order.

const ALLOW = { allowed: true, credentials: 'include', redirect: 'follow' };
const refuse = (reason) => ({ allowed: false, reason });

/** Loopback, private, link-local and name-only hosts. Takes a parsed, normalised host name. */
export function isPrivateHost(hostname) {
  const host = String(hostname).toLowerCase().replace(/\.$/, '');
  if (host.startsWith('[')) {
    const v6 = host.slice(1, -1);
    return v6 === '::1' || v6 === '::' || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6) || v6.startsWith('::ffff:');
  }
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (v4) {
    const a = Number(v4[1]);
    const b = Number(v4[2]);
    return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  }
  return host === 'localhost' || !host.includes('.') || /\.(localhost|local|internal|lan|home\.arpa)$/.test(host);
}

/**
 * `namedBy`: the page or manifest the address came from. `observed`: the browser was
 * seen loading this exact address for the page, so asking again reveals nothing new.
 */
export function requestPolicy(target, { namedBy, observed = false } = {}) {
  let url;
  try { url = new URL(target); } catch { return refuse('scheme'); }
  if (!/^https?:$/.test(url.protocol)) return refuse('scheme');
  if (observed) return ALLOW;
  let by = null;
  try { by = new URL(namedBy); } catch { /* an unknown namer has no origin */ }
  const web = by !== null && /^https?:$/.test(by.protocol);
  if (web && by.origin === url.origin) return ALLOW;
  if (isPrivateHost(url.hostname) && !(web && isPrivateHost(by.hostname))) return refuse('private-network');
  // Another origin, never seen loaded: no session, and no following it somewhere else.
  return { allowed: true, credentials: 'omit', redirect: 'error' };
}
