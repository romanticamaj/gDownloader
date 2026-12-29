# ADR 0006: The extension takes a redirect's steps itself, each one checked

Status: accepted, 2026-12-29, on measurements in Chromium 161 (`test/e2e/boundary.e2e.mjs`,
`test/app/own-requests.test.mjs`) and one public page in the site survey. Builds on
[ADR 0005](0005-redirects-as-answers.md), which stays in force: the browser still never
follows a redirect for the extension's own requests.

## Context

ADR 0005 made a redirect arrive as a plain 3xx answer and refused it. That is safe and
it cut real sites off: file hosts and content networks answer a video's address with
"go to this node" as a matter of course, and old links answer http with "use https".
ADR 0005 named the missing piece: the address the server names, which the header rule
removes from the answer.

Measured: the rule hides the `Location` header from the browser and from the request's
own answer, but the extension's `webRequest.onHeadersReceived` listener still receives
it for the extension's own requests. No new permission is needed; `webRequest` is
already held and is still used for observation only.

## Decision

The page that makes the requests (the downloads page, the panel) listens for its own
redirected answers and notes where each points. When a request comes back as 3xx, the
extension asks at the address named — itself, with a new request — if
`redirectInit` in `core/request-policy.mjs` allows it:

- the same origin as was asked, or the same host over https instead of http: as it was;
- any other origin: without the session, and only when the request is pinned to public
  addresses, so the browser itself refuses a target on this machine or the local network;
- never from https down to http; never to a literally local address; only http(s);
- at most three steps. An answer that points nowhere known, or somewhere not allowed,
  is returned as the 3xx it is and refused as before (`not-allowed`, `redirect`).

## Alternatives

- `redirect: 'follow'`: the browser would contact the target before anyone checked it.
- Ask the page to fetch: only while the source page is open, and under its limits.
- Stay with refusal: measured to exclude ordinary public hosts.

## Consequences

- A request not pinned to public addresses (a page on the local network vouched for
  it) is followed on its own origin only.
- The note and the answer travel separately; the extension waits up to 0.4 s for the
  note. If it does not come, the redirect is refused as before.
- Requests made through the page relay are the page's own: they still fail on a redirect.
- Only media bytes may arrive from another origin than the one asked. A playlist that
  does is not read (`redirect`): the addresses it names are resolved and judged by where
  it was asked for, so text from elsewhere could borrow that origin's standing and the
  user's session there. Found by a security review on 2026-12-29, fixed with tests
  (`test/app/own-requests.test.mjs`, `read.test.mjs`, `transport.test.mjs`).
- Identity of what is saved is unchanged: the job keeps the address the page showed,
  and every request starts there again.
- Not measured: a cross-origin redirect in the browser tests, because the test hosts
  are local and so never pinned; that branch is covered by unit tests of the rule and
  of the follower, not by a browser test.
