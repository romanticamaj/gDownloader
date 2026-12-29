// How an address taken from a web page or a manifest may be requested before the
// user has asked for anything. Such an address is chosen by whoever wrote the page,
// so a look at it must not carry the user's session somewhere the page chose, must
// not reach an address nobody was seen loading, and must not be led elsewhere.
//
// The rules, in order:
//   1. Only http(s) addresses are requested.
//   2. The browser never follows a redirect for these requests; where it would land was never
//      checked. The extension may take the step itself, once the address named passes
//      `redirectInit` below: the same origin as asked (or the same host over https) as it
//      was; any other origin without the session and only for a request pinned to public
//      addresses; never from https down to http; never to a literally local address.
//   3. The namer's own origin gets what the namer itself was given (a page: the session).
//   4. Any other origin is requested only if the browser was seen loading that exact
//      address, and then without the session. The address a video element has
//      itself loaded counts as seen, with the page as the only witness (rule 5 applies).
//   5. When the only witness of that load is the page itself, an address that is
//      literally on the local network is refused unless the page is too.
//   6. Once the user has asked for a download, the video's own address and the parts
//      its playlist names may be fetched from other origins too, without the session,
//      (and, when the user opens the panel on a page, what a playlist that could be read
//      names — its qualities and a few of their parts, to describe and measure them)
//      except that a page or playlist on the public web cannot send a request to a
//      literally local address. The address must still have come from somewhere.
//   7. A request made on the word of the public web is pinned to public addresses
//      (`addressSpace: 'public'`): the browser refuses it before connecting when the
//      name resolves to this machine or the local network. A name says nothing
//      reliable about where it resolves, so rules 4–6 alone do not keep a page from
//      aiming a request there. Not pinned: requests vouched for by a page that is
//      itself local, and a visibly local address the browser was seen loading.
//   8. A secure playlist cannot send a download to a plain-http address elsewhere.

const refuse = (reason) => ({ allowed: false, reason });
const allow = (credentials, pinned) => ({ allowed: true, credentials, redirect: 'error', ...(pinned ? { addressSpace: 'public' } : {}) });

/** The options every permitted request is made with. `targetAddressSpace` is how the browser is told of the pin. */
export function requestInit(policy) {
  if (!policy?.allowed) throw new Error('Request not allowed');
  return { credentials: policy.credentials, redirect: policy.redirect, cache: 'no-store', ...(policy.addressSpace ? { targetAddressSpace: policy.addressSpace } : {}) };
}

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
 * 'describe' when the panel is describing a playlist and this address is named by it.
 */
export function requestPolicy(target, { namedBy, observed = false, parent = null, witness = 'browser', intent = 'look' } = {}) {
  const url = webUrl(target);
  if (!url) return refuse('scheme');
  const by = webUrl(namedBy);
  const targetLocal = isPrivateHost(url.hostname);
  const pinned = !targetLocal && !(by && isPrivateHost(by.hostname));
  if (by && by.origin === url.origin) return allow(parent ? parent.credentials : 'include', pinned);
  const local = targetLocal && !(by && isPrivateHost(by.hostname));
  if (by && (intent === 'download' ? (!parent || parent.allowed) : (intent === 'describe' && parent?.allowed === true))) {
    if (local) return refuse('private-network');
    if (by.protocol === 'https:' && url.protocol === 'http:') return refuse('insecure');
    return allow('omit', pinned);
  }
  if (!observed) return refuse('unobserved');
  if (witness === 'page' && local) return refuse('private-network');
  return allow('omit', pinned);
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

const MAX_REDIRECT_URL = 8192;

/**
 * Whether the extension may ask at `to` after `from`, asked with `init`, answered with a redirect there.
 * Returns { allowed: true, init } with the options for that request, or { allowed: false, reason }.
 */
export function redirectInit(from, to, init) {
  const source = webUrl(from);
  const target = typeof to === 'string' && to.length <= MAX_REDIRECT_URL ? webUrl(to) : null;
  if (!source || !target) return refuse('scheme');
  if (source.protocol === 'https:' && target.protocol === 'http:') return refuse('insecure');
  const sameHostUpgrade = source.protocol === 'http:' && target.protocol === 'https:' && source.hostname === target.hostname && target.port === '' && ['', '80'].includes(source.port);
  if (source.origin === target.origin || sameHostUpgrade) return { allowed: true, init };
  // Elsewhere: only when the browser itself keeps the request off this machine and the local network.
  if (init?.targetAddressSpace !== 'public') return refuse('unpinned');
  if (isPrivateHost(target.hostname)) return refuse('private-network');
  return { allowed: true, init: { ...init, credentials: 'omit' } };
}
