# ADR 0005: A redirect reaches the extension as an answer, through one header rule

Status: accepted, 2026-12-29, on a measurement in Chromium 161 (`test/e2e/boundary.e2e.mjs`).
The added permission is listed for the owner's confirmation with the store review (task 6.2).

## Context

The extension's own requests never follow a redirect: the address a server names was
never checked against the request policy (public web address, not a private network,
the user's session only on the page's own origin). They were made with
`redirect: 'error'`.

Measured: in an extension's page or worker, a request refused this way does not give its
connection back. After six, no request of the extension reaches that host again — other
downloads from the same host stay in "resolving" with nothing sent. Collecting garbage,
aborting, and closing the page that asked do not release it; `redirect: 'manual'` behaves
the same. A web page in the same browser does not have this problem, and neither of the
extension's `webRequest` listeners is involved (measured with both removed). One part
that redirects, retried as a network failure, was enough to cut a host off.

## Decision

One `declarativeNetRequest` session rule removes the `Location` header from answers to
requests whose initiator is the extension itself (`xmlhttprequest` only). A redirect then
arrives as what it is, a 3xx status: nothing is followed, nothing is held, and the
download stops with its own sentence instead of being retried. The rule is set by the
worker when it starts and by the downloads page before its first request
(`extension/src/app/own-requests.mjs`).

This needs `declarativeNetRequestWithHostAccess`: no install warning, and it acts only on
sites the user has enabled.

## Alternatives

- Follow redirects and refuse afterwards (`response.redirected`): no connection is held,
  but a request has by then been sent to an address nobody checked, with that address's
  cookies when the request carried the session. Rejected: it gives up the rule the policy
  exists for.
- Keep `redirect: 'error'` and stop retrying: one connection is still lost for every part
  that redirects; two attempts at a stream whose parts redirect cut the host off.
- Fetch through the page: only possible while the page that showed the video is open.

## Consequences

- A download whose parts redirect is refused, once, with a reason. Following a redirect
  after checking its target is not built; it would need the target, which this rule
  removes, from another source (the `webRequest` events the extension already listens to).
- Requests on sites the user has not enabled are not covered by the rule. The engine does
  not fetch there; reading a playlist a page loaded from such an address can still meet
  the Chromium behaviour.
- Requests made through the page relay are the page's own and are not touched.
- A second test keeps a copy of the extension without the permission and asserts the
  stall. When Chromium changes, that test fails and this decision can be revisited.
