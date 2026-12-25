# Page video probe reference experiment

A small experiment for VID-06 and INFO-01/02: what can be learned about a page's
videos from the DOM and a bounded number of manifest requests. It is not the
extension's content script and it downloads no media.

- `probe.js`: pure functions (`sniffManifest`, `describeHls`, `classifyVideo`,
  `estimateSize`) and a browser-only `collect()` that reports hosts and paths
  without query strings.
- `probe.test.cjs`: ten cases on synthetic input.

```sh
node --test experiments/*/*.test.cjs
```

In a page, evaluate the file and run `await window.__gdProbe.collect()`. Known limits
seen in the [site survey](../../docs/testing/site-survey.md): a page script cannot
see into cross-origin frames or closed shadow roots, pages whose Content Security
Policy forbids `eval` block string injection, manifests are found by URL hint before
their content is checked, and nothing is listed before the player has loaded a source.
An installed extension has other means; those are separate, unrun gates.
