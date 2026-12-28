// How an address taken from a web page or a manifest may be requested before the
// user has asked for anything. Such an address is chosen by whoever wrote the page,
// so a look at it must not carry the user's session somewhere the page chose, must
// not reach an address nobody was seen loading, and must not be led elsewhere.
//
// The rules, in order:
//   1. Only http(s) addresses are requested.
//   2. No request follows a redirect; where it would land was never checked.
//   3. The namer's own origin gets what the namer itself was given (a page: the session).
//   4. Any other origin is requested only if the browser was seen loading that exact
//      address, and then without the session.
//   5. When the only witness of that load is the page itself, an address that is
//      literally on the local network is refused unless the page is too.
//   6. Once the user has asked for a download, the video's own address and the parts
//      its playlist names may be fetched from other origins too, without the session,
//      except that a page or playlist on the public web cannot send a request to a
//      literally local address. The address must still have come from somewhere.
// Rule 4 is what keeps a page from aiming requests at the local network: host names
// are not inspected for that, because a name says nothing reliable about where it resolves.

const refuse = (reason) => ({ allowed: false, reason });
const allow = (credentials) => ({ allowed: true, credentials, redirect: 'error' });

function webUrl(value) {
  try {
    const url = new URL(value);
    return /^https?:$/.test(url.protocol) ? url : null;
  } catch {
    return null;
  }
}

/**
 * namedBy: the page or playlist the address came from. observed: the browser was seen
 * loading this exact address. parent: the policy the naming playlist was read under.
 * witness: 'page' when only the page's own list of loads says so, not the browser.
 * intent: 'download' when the user has asked for the download this address is part of.
 */
export function requestPolicy(target, { namedBy, observed = false, parent = null, witness = 'browser', intent = 'look' } = {}) {
  const url = webUrl(target);
  if (!url) return refuse('scheme');
  const by = webUrl(namedBy);
  if (by && by.origin === url.origin) return allow(parent ? parent.credentials : 'include');
  const local = isPrivateHost(url.hostname) && !(by && isPrivateHost(by.hostname));
  if (intent === 'download' && by && (!parent || parent.allowed)) return local ? refuse('private-network') : allow('omit');
  if (!observed) return refuse('unobserved');
  if (witness === 'page' && local) return refuse('private-network');
  return allow('omit');
}

/**
 * Loopback, private, link-local and name-only hosts, in their literal forms. For
 * display and diagnosis only: a public name can resolve to a private address, so
 * no request is ever permitted on the strength of this returning false.
 */
export function isPrivateHost(hostname) {
  const host = String(hostname).toLowerCase().replace(/\.$/, '');
  const v4 = (a, b) => a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127);
  if (host.startsWith('[')) {
    const v6 = host.slice(1, -1);
    if (v6 === '::1' || v6 === '::' || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6)) return true;
    // IPv4 carried inside IPv6: mapped, compatible, NAT64 and 6to4.
    const embedded = /^(?:::ffff:|::|64:ff9b::)([0-9a-f]{1,4}):[0-9a-f]{1,4}$/.exec(v6) ?? /^2002:([0-9a-f]{1,4}):/.exec(v6);
    if (!embedded) return false;
    const high = parseInt(embedded[1], 16);
    return v4(high >> 8, high & 255);
  }
  const dotted = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (dotted) return v4(Number(dotted[1]), Number(dotted[2]));
  return host === 'localhost' || !host.includes('.') || /\.(localhost|local|internal|lan|home\.arpa)$/.test(host);
}
