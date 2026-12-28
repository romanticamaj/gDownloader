# Third-party code and media engines

Original project code uses MIT. Existing project research is linked in
[the research report](research/2026-11-17-download-tools.zh-TW.md); linking a project
does not import its implementation or grant a different license to its code.

- Preserve attribution and license notices for any deliberately imported source.
- Do not copy Cat Catch implementation into this MIT codebase without a specific
  licensing decision; its current project license is GPL-3.0.
- HLS Downloader is an MIT-licensed reference, not currently a vendored dependency.
- FFmpeg licensing depends on the actual build and included components. Choose
  and review the precise WASM/native artifact before redistributing it. Do not
  label every FFmpeg binary as MIT because our wrapper is MIT.
- Pin dependencies and commit a lockfile once the workspace is created. Bundle
  extension executable code rather than loading remote scripts at runtime.
- Generate test media locally or use fixtures with explicit redistribution rights.

## Bundled third-party files

| File | Version | License | Why |
|---|---|---|---|
| `extension/vendor/mediabunny/mediabunny.min.mjs` | 1.66.8, unmodified | MPL-2.0 | Container conversion without re-encoding ([ADR 0004](decisions/0004-container-conversion.md)) |
| `extension/fonts/geist-latin-wght.woff2` | Geist, Latin subset, variable weight; SHA-256 `0cbbe6286a00f356e98980783cc950a9b693751e04aedfb97d9526ff6dc2b316` | OFL-1.1 (`extension/fonts/OFL.txt`) | Interface typeface, bundled so no font is fetched |
| `extension/fonts/geist-mono-latin-wght.woff2` | Geist Mono, Latin subset, variable weight; SHA-256 `684ad5b531f81d43c1e8c7038262d5db7cdc1f68006e04d6c7769efa8d33c8cc` | OFL-1.1 (`extension/fonts/OFL-GeistMono.txt`) | Numbers in the interface |

Each vendored directory carries a `VENDOR.md` with the source, version and SHA-256,
and the upstream `LICENSE`. The package check refuses a file whose hash differs.
No FFmpeg binary and no downloaded media is bundled.
