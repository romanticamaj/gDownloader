// Which sites the extension may look at, as the browser's permission patterns. Pure.
// A "site" is a scheme and a host: ports and paths are not part of a grant.

export const ALL_SITES = ['http://*/*', 'https://*/*'];
const EVERYTHING = ['<all_urls>', '*://*/*', ...ALL_SITES];

/** The pattern to ask for so that the page at `url` can be watched, or null when it cannot be. */
export function sitePattern(url) {
  try {
    const parsed = new URL(url);
    return /^https?:$/.test(parsed.protocol) && parsed.hostname ? `${parsed.protocol}//${parsed.hostname}/*` : null;
  } catch {
    return null;
  }
}

const hostOf = (pattern) => /^(?:https?|\*):\/\/([^/]+)\/\*$/.exec(pattern)?.[1] ?? null;

/** The granted patterns that name `host` exactly. */
export function patternsFor(origins, host) {
  return (origins ?? []).filter((pattern) => hostOf(pattern) === host);
}

export const everythingIn = (origins) => (origins ?? []).filter((pattern) => EVERYTHING.includes(pattern));

/** { all, sites }: whether every site is allowed, and the hosts allowed by name. */
export function summarizeAccess(origins) {
  const list = origins ?? [];
  const all = list.includes('<all_urls>') || list.includes('*://*/*') || ALL_SITES.every((pattern) => list.includes(pattern));
  const sites = [...new Set(list.map(hostOf).filter((host) => host && host !== '*'))].sort();
  return { all, sites };
}
