# gDownloader

A browser-first download manager designed around durable progress and reliable saves.

**Status: early development.** A tested browser HLS prototype and the extension design are available. The Chrome extension is not implemented or installable yet.

[繁體中文](README.zh-TW.md) · [Architecture](docs/architecture.md) · [Roadmap](docs/roadmap.md) · [Contributing](CONTRIBUTING.md) · [Agent workflow](docs/contributing/agent-workflow.md)

The proposed [video experience](docs/specs/video-download-experience.md) covers
per-video actions, automatic names, concurrent jobs, expiry-aware recovery and
chosen folders. See the [implementation gap review](docs/research/2026-11-17-video-capture-gap-review.md)
and [acceptance gates](docs/testing/video-download-acceptance.md); these are not shipped features.

```text
Discover resources → Download with bounded concurrency → Save progress to disk
                  → Assemble the file → Confirm the final save
```

## What we are building

Start with a Chrome extension that discovers downloadable resources, manages transfers, preserves completed work, and makes the final save explicit. Expand through protocol and transport adapters as real use cases emerge.

The first release targets ordinary HTTP(S) files and a documented subset of unencrypted HLS VOD. It does not promise every website, arbitrary Blob URLs, DRM media, or unattended recovery from every expired source.

The foundation comes from a successful large HLS download: 2,124 segments, bounded concurrency, disk-backed intermediate files, and a verified MP4 export. See the [sanitized case study](docs/case-studies/001-browser-hls.md).

## Repository map

```text
extension/                       The unpacked Chrome extension; loaded as-is, no build step — in progress
extension/src/core/              Pure logic: manifests, plans, identity, naming, jobs, scheduling
extension/src/app/               Browser-facing modules; browser objects are injected
extension/vendor/                Third-party files with license and recorded hash
test/                            Unit tests (node:test), browser tests (Playwright) and capability gates
scripts/                         Package check, release zip, repository checks
experiments/                     Executable reference prototypes kept as evidence
docs/                            Plans, decisions, research and contributor guides
.github/                         Issue and pull-request templates
```

The extension is under construction and unreleased. In automated tests with Playwright's Chromium it now finds a video on a test page, downloads it, converts it to MP4 and saves it to Downloads — measured up to a 4-hour, 3 GB stream; it has not been run by hand on real sites, and the browser's permission prompts and the chosen-folder save are unverified. Progress and evidence are in the [status ledger](docs/implementation/status.md); the design is in [docs/plans](docs/plans/2026-12-26-extension-design.md).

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
- Review the side-panel flows in [DESIGN.md](DESIGN.md).
- Propose an adapter with its supported inputs, recovery behavior and test evidence.

Read [CONTRIBUTING.md](CONTRIBUTING.md) before sending a change. Never attach account cookies, signed media URLs, browsing histories, or downloaded third-party media to issues.

## Agent-assisted development

[AGENTS.md](AGENTS.md) is the shared repository harness. [CLAUDE.md](CLAUDE.md) imports it with `@AGENTS.md`, keeping Codex and Claude aligned on architecture, supported commands and verification. Neither requires a personal plugin installation. Start with the [agent workflow](docs/contributing/agent-workflow.md).

## Project identity

gDownloader is an independent browser-first project. It is not affiliated with other download tools sharing the same name; see the [naming notes](docs/naming.md).

## License

Original project code is provided under the [MIT License](LICENSE). Third-party dependencies and future media-engine distributions retain their own licenses; distribution review is required before a release. See [third-party policy](docs/third-party.md).
