# ADR 0003: Zero-bundler extension with a pure shared core

Status: **accepted** (2026-12-29). The owner was shown this proposal with its costs and
told work would follow this layout unless they objected, then instructed work to begin.
The [2026-11-17 implementation plan](../superpowers/plans/2026-11-17-extension-implementation.md)
is superseded by the [2026-12-26 extension design](../plans/2026-12-26-extension-design.md);
its requirement and acceptance IDs remain in force.

## Context

The November plan chose pnpm workspaces, TypeScript, WXT, React, Vitest and a
side panel. Since then the reference experiments were written as plain JavaScript
modules with `node:test`, and the owner asked that the extension follow the style
of their shipped extension project: native ES modules loaded directly by Chrome,
no bundler, pure logic in one directory shared with Node scripts, injected browser
dependencies, `node:test` plus Playwright, and a build script that only checks and zips.

## Options

| | A. Keep WXT + React + TypeScript | B. Zero-bundler ES modules (proposed) |
|---|---|---|
| Reuse of experiments | Port to TypeScript packages | Move files; tests keep running |
| What is reviewed vs shipped | Generated bundle | The same source files |
| Toolchain to maintain | pnpm, Vite/WXT, TS, React, Vitest | Node, Playwright |
| Type safety | Compiler | JSDoc and tests only |
| UI at scale | Components and state library | Hand-written DOM; one large UI module is likely |
| Third-party code | npm dependencies bundled | Vendored files with licenses, e.g. a muxer |
| Owner familiarity | New | Same as the shipped reference project |

## Decision

Choose B. The experiments already have this shape, the owner maintains a shipped
extension built this way, and the product's risk is in browser capability gates
and media handling, not in UI state complexity.

## Consequences

- `extension/src/core/` is pure: no `chrome.`, `window`, `document`, network or Node
  APIs, enforced on raw text by a test and by the package check.
- `extension/src/app/` receives every browser object by injection so `node:test`
  can drive it with fakes; real behavior is still proved only in Chromium.
- A muxing library, if one passes the assembly gate, is vendored with its license
  under the [third-party policy](../third-party.md). No runtime download of code.
- Permissions change in four places together: manifest, the build script's expected
  lists, the manifest test and the store justification.
- Accepted costs: no compile-time types, and a UI written without a framework.
- The side panel stops being the primary surface; see the design document for why
  the engine lives in an extension tab.
- AGENTS.md, the architecture document and the status ledger are rewritten for the
  new layout in the first implementation task, not before the decision.
