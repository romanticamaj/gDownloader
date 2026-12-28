// Whether this browser keeps a pinned request (core/request-policy.mjs, rule 7) to public
// addresses. A browser that knows the option rejects a value it does not know; one that
// does not know the option ignores it, and would then send the request anywhere.
export function canPin(RequestCtor) {
  try {
    new RequestCtor('https://pin.invalid/', { targetAddressSpace: 'public' });
  } catch {
    return false;
  }
  try {
    new RequestCtor('https://pin.invalid/', { targetAddressSpace: 'not-an-address-space' });
    return false;
  } catch {
    return true;
  }
}

/** The extension's own fetch, refusing pinned requests where the pin would not be enforced. */
export function pinningFetch(fetch, RequestCtor) {
  const enforced = canPin(RequestCtor);
  return (url, init) => {
    if (init?.targetAddressSpace && !enforced) return Promise.reject(new TypeError('This browser cannot keep the request to public addresses'));
    return fetch(url, init);
  };
}
