# Documentation

| Document | Purpose |
|---|---|
| [Foundation plan](plans/2026-11-17-project-foundation.md) | Scope, structure and decisions for review |
| [Architecture](architecture.md) | Boundaries, lifecycle, storage and completion rules |
| [Video experience spec](specs/video-download-experience.md) | Overlay, names, queue, source renewal and destination requirements |
| [Video capability gap review](research/2026-11-17-video-capture-gap-review.md) | Current implementation gaps and primary-source constraints |
| [Video acceptance matrix](testing/video-download-acceptance.md) | Required fixtures, failure cases and evidence levels |
| [Extension implementation plan](superpowers/plans/2026-11-17-extension-implementation.md) | M0–M4 TDD tasks, contracts and parallel dependencies |
| [Implementation status](implementation/status.md) | Next ready task, evidence ledger and future goal handoff |
| [Destination decision](decisions/0002-destination-backends.md) | Chosen folders and backend-specific completion receipts |
| [Roadmap](roadmap.md) | Staged delivery and release gates |
| [Extension-first decision](decisions/0001-extension-first.md) | Alternatives and recommended approach |
| [UI design](../DESIGN.md) | Side-panel flows, visual direction and accessibility |
| [Naming](naming.md) | Working name and known collisions |
| [Download tools research](research/2026-11-17-download-tools.zh-TW.md) | Primary-source comparison of existing tools |
| [Browser HLS case](case-studies/001-browser-hls.md) | Sanitized evidence and failure lessons |
| [Extension design, 2026-12-26](plans/2026-12-26-extension-design.md) | Adopted inventory, four product priorities, architecture, gates and task list |
| [Zero-bundler decision](decisions/0003-zero-bundler-extension.md) | Accepted: native ES modules, pure core, no bundler |
| [Container conversion decision](decisions/0004-container-conversion.md) | Accepted: in-worker conversion with a vendored library, measured at 3 GB |
| [Capability gates](implementation/capability-evidence.md) | What has been measured in a real browser, with numbers |
| [Site survey](testing/site-survey.md) | Manual page-detection checklist and observations on public demo pages |
| [Online samples](testing/online-samples.md) | Reference downloader runs against public test streams |
| [Token-path HLS case](case-studies/002-token-path-hls.md) | Sanitized four-hour download, two prototype fixes and derived requirements |
| [Add a capability](contributing/add-a-capability.md) | How future contributors extend the system |
| [Agent workflow](contributing/agent-workflow.md) | Shared Codex/Claude harness and available checks |
| [Third-party policy](third-party.md) | Attribution and dependency/binary distribution |

The first implementation milestone is a repeatable extension capability spike,
not a promise that all of these planned modules already exist.
