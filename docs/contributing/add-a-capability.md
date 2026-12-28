# Adding a download capability

This guide describes the contribution boundary of the
[adopted design](../plans/2026-12-26-extension-design.md). Interfaces are still moving
while the first version is built.

## Choose the owning layer

| Change | Owner |
|---|---|
| New job state, retry or queue rule | `extension/src/core/job.mjs`, `scheduler.mjs` |
| New manifest syntax or download plan | `extension/src/core/hls.mjs`, `dash.mjs`, `plan.mjs` |
| Detection, request context, staging, conversion or saving | `extension/src/app/`, with browser objects injected |
| Page list, downloads page, recovery action or setting | `extension/src/app/` user-interface modules |
| Visual token or shared control | `extension/app.css` and `extension/DESIGN.md` |

`extension/src/core/` may not name any browser, network or Node API; a test and the
package check enforce this on the raw text.

Propose a native companion or new package only when a concrete capability needs it.

## Describe the contract

Include supported inputs, how it identifies a resource, required access, selected
tracks/container, memory/disk behavior and completion evidence. Explain pause,
restart, source refresh and export retry separately.

Provide one success fixture and meaningful failure fixtures. A live URL that
requires your account is not an independently reproducible test. A site adapter
is not allowed to run arbitrary remote code or bypass the extension's permission
boundary.

## Review checklist

- Wrong data cannot be silently appended to an existing download after a URL refresh.
- A long transfer cannot grow an unbounded queue behind a slow write.
- Committed bytes survive cancellation and coordinator interruption as documented.
- Success means the output was saved, not merely downloaded or muxed.
- Unsupported input produces an actionable state and preserves useful work.
- New dependencies, permissions and licensing are explained in the PR.
