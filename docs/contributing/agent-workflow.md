# Agent workflow

`AGENTS.md` contains shared project guidance for coding agents. Codex reads it as
repository instructions; Claude reads the same rules through the `@AGENTS.md`
import in `CLAUDE.md`. Keep those rules in one place.

Implementation followed the [extension design](../plans/2026-12-26-extension-design.md);
the November M0–M4 plan is superseded. Resume from the
[status/evidence ledger](../implementation/status.md) and the
[release checklist](../testing/release-checklist.md), which separates what is tested,
what was measured by hand, and what waits for the owner.

## A useful task handoff

Describe the user-visible result, relevant supported input, existing failure and
scope. Link the plan or issue rather than repeating the entire repository history.
An example for a future implementation task:

> Add a synthetic test for a valid HLS playlist served as text/plain with a .txt
> pathname. Preserve frame/source provenance and leave unsupported media layouts
> explicit. Do not depend on a live website.

## Agent loop

1. Inspect the repository state and the behavior the task touches.
2. Identify the owning package/adapter and the real success condition.
3. Implement only the authorized scope; preserve unrelated work.
4. Run relevant checks and examine output. For a transfer/export change, test
   failure, retained work and final-save behavior rather than only the happy path.
5. Review the diff and update the support matrix/docs for actual delivered behavior.
6. Report changed paths, executed evidence, untested limits and any remaining work.

For video tasks, include requirement IDs from the
[experience spec](../specs/video-download-experience.md) and test IDs from the
[acceptance matrix](../testing/video-download-acceptance.md). A useful handoff names
source/access context, selected representation, document/source epoch, destination
backend, checkpoint and actual completion condition. State whether evidence comes
from the prototype, an installed extension or a release environment. A docs check
does not validate these behaviors. Keep an unconfirmed item unconfirmed until
someone has actually done it.

## Commands available now

```sh
npm test
npm run check:ext
npm run test:e2e
python3 scripts/check_repository.py
git diff --check
```

`npm test` runs the core, the app modules with fakes, the package check and the
reference experiments; `npm run test:e2e` loads the unpacked extension in Playwright's
Chromium against a local mock site. Tests that decode a saved file need FFmpeg and
FFprobe and report themselves skipped without them. There is no build step.

Run by hand, never in CI: `npm run gate:big` and `npm run gate:mux` (large files),
`node test/survey/run.mjs --out <file>` (public demo pages; needs the network, keeps
no media), `GD_SHOTS=1 node --test test/e2e/design.e2e.mjs test/e2e/overlay.e2e.mjs`
(screenshots) and `npm run build` (the zip). See the release checklist for when.

Personal plugins and hosted AI tools are optional. A contributor must be able to
understand and verify a PR with ordinary local tooling. Agent-generated changes
follow the same contribution and review requirements as other changes.

When the workspace is implemented, add real commands to `AGENTS.md`, CI and the
contributor guide together. Do not add instructions for nonexistent test scripts.
