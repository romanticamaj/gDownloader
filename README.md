# gDownloader

A browser-first download manager designed around durable progress and reliable saves.

**Status: version 0.1.0, unreleased.** The Chrome extension can be loaded unpacked. Automated tests in Playwright's Chromium find videos on test pages, download them, convert them to MP4 and save them; a [survey of public demo pages](docs/testing/site-survey.md) is recorded. It has not been checked by hand in Chrome, and there is no store listing or release tag. What is tested and what waits for a person is in the [release checklist](docs/testing/release-checklist.md).

[繁體中文](README.zh-TW.md) · [Architecture](docs/architecture.md) · [Roadmap](docs/roadmap.md) · [Contributing](CONTRIBUTING.md) · [Agent workflow](docs/contributing/agent-workflow.md)

The [video experience](docs/specs/video-download-experience.md) covers per-video
actions, automatic names, concurrent jobs, expiry-aware recovery and chosen folders.
Its [acceptance items](docs/testing/video-download-acceptance.md) are mapped to tests
in the release checklist. Saving into a folder chosen with the system picker is built
but unconfirmed: automation cannot operate the picker.

```text
Discover resources → Download with bounded concurrency → Save progress to disk
                  → Assemble the file → Confirm the final save
```

## What we are building

Start with a Chrome extension that discovers downloadable resources, manages transfers, preserves completed work, and makes the final save explicit. Expand through protocol and transport adapters as real use cases emerge.

Version 0.1.0 handles ordinary HTTP(S) files and documented subsets of unencrypted HLS and DASH video on demand. It does not promise every website, arbitrary Blob URLs, DRM media, live streams, or unattended recovery from every expired source; what it cannot download it lists with the reason.

The foundation comes from a successful large HLS download: 2,124 segments, bounded concurrency, disk-backed intermediate files, and a verified MP4 export. See the [sanitized case study](docs/case-studies/001-browser-hls.md).

## Repository map

```text
extension/                       The unpacked Chrome extension, version 0.1.0; loaded as-is, no build step
extension/src/core/              Pure logic: manifests, plans, identity, naming, jobs, scheduling
extension/src/app/               Browser-facing modules; browser objects are injected
extension/vendor/                Third-party files with license and recorded hash
test/                            Unit tests (node:test), browser tests (Playwright) and capability gates
scripts/                         Package check, release zip, repository checks
experiments/                     Executable reference prototypes kept as evidence
docs/                            Plans, decisions, research and contributor guides
.github/                         Issue and pull-request templates
```

The extension is unreleased. In automated tests with Playwright's Chromium it finds a video on a test page, downloads it, converts it to MP4 and saves it to Downloads — measured up to a 4-hour, 3 GB stream — and a scripted survey saved and decoded files from nine public demo pages. Nobody has yet used it by hand: the browser's permission prompts, the toolbar button and the chosen-folder save are unverified. Progress and evidence are in the [status ledger](docs/implementation/status.md); the design is in [docs/plans](docs/plans/2026-12-26-extension-design.md).

## Get started

Requirements: Node.js 22 or newer. `npm ci` installs one pinned development dependency (Playwright); the browser tests also need its Chromium (`npx playwright install chromium`). Python 3 and local FFmpeg/FFprobe are needed only for the media helpers and gates.

```sh
git clone https://github.com/romanticamaj/gDownloader.git
cd gDownloader
npm ci
npm test
npm run check:ext
npm run test:e2e
python3 scripts/check_repository.py
```

These cover the core logic, the package check, and the unpacked extension downloading synthetic local fixtures in Chromium; nothing here is a release. See the [status ledger](docs/implementation/status.md).

The [CI workflow](.github/workflows/ci.yml) runs the unit and package checks on Linux/macOS with Node.js 22/24, the browser tests on Linux, and the repository-documentation check. The extension has no build step.

## Ways to contribute now

- Review the [foundation plan](docs/plans/2026-11-17-project-foundation.md) and browser lifecycle assumptions.
- Improve reproducible, synthetic download fixtures and failure cases.
- Work through the owner's manual list in the [release checklist](docs/testing/release-checklist.md) and report what you see.
- Review the panel and downloads-page flows in [DESIGN.md](DESIGN.md).
- Propose an adapter with its supported inputs, recovery behavior and test evidence.

Read [CONTRIBUTING.md](CONTRIBUTING.md) before sending a change. Never attach account cookies, signed media URLs, browsing histories, or downloaded third-party media to issues.

## Agent-assisted development

[AGENTS.md](AGENTS.md) is the shared repository harness. [CLAUDE.md](CLAUDE.md) imports it with `@AGENTS.md`, keeping Codex and Claude aligned on architecture, supported commands and verification. Neither requires a personal plugin installation. Start with the [agent workflow](docs/contributing/agent-workflow.md).

## Project identity

gDownloader is an independent browser-first project. It is not affiliated with other download tools sharing the same name; see the [naming notes](docs/naming.md).

## License

Original project code is provided under the [MIT License](LICENSE). Third-party dependencies and future media-engine distributions retain their own licenses; distribution review is required before a release. See [third-party policy](docs/third-party.md).
