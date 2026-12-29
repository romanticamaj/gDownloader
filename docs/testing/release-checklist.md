# Release checklist and regression list

Status: 2026-12-29, extension version 0.1.0, unreleased. This is the record the
[extension design](../plans/2026-12-26-extension-design.md) §9.4 asks for: what was
run, which test stands behind each row of its matrices, and what only the owner can
check. Evidence per task is in the [status ledger](../implementation/status.md);
gate measurements are in [capability evidence](../implementation/capability-evidence.md).

Three words are used strictly. **Tested**: an automated test in Playwright's Chromium
(Chrome for Testing 161, headless, macOS arm64) ran and passed. **Measured**: a gate
or survey script was run by hand and its numbers recorded; not part of CI.
**待站長確認** (owner to confirm): not run by anyone yet. Nothing in the third group is
claimed to work.

## 1. Regression list — run before every merge

```sh
npm ci
npm test                         # 417 tests: core, app logic with fakes, package check, reference experiments
npm run check:ext                # permissions, core purity, locale parity, vendored hashes, package contents
npm run test:e2e                 # 89 tests: the unpacked extension in Chromium against the mock site
python3 scripts/check_repository.py
git diff --check
```

Last run, 2026-12-29: 417 pass, 0 fail, 0 skipped; package check PASS (93 files,
1,274,993 bytes); 89 pass, 0 fail, 0 skipped (132 s); repository check PASS. FFmpeg
and FFprobe were present, so no test skipped itself; without them the tests that
decode a saved file report themselves skipped by name.

Run by hand when the area changes (none is in CI):

| Command | When | Needs |
|---|---|---|
| `npm run gate:big -- --hours 1,2,4 --decode` | engine, assembly, staging or destinations change | FFmpeg, about 15 GB free |
| `npm run gate:mux -- --hours 4 --decode` | the converter or its vendored library changes | FFmpeg, about 15 GB free |
| `GD_SHOTS=1 node --test test/e2e/design.e2e.mjs test/e2e/overlay.e2e.mjs` | any visible change; rewrites `docs/design/screens` | — |
| `node test/survey/run.mjs --out <file>` | detection, matching, transport or request policy change | network; public pages; FFmpeg |
| `npm run build` twice, compare the hashes | before handing a zip to anyone | — |

A permission change is made in four places together: see
[permissions.md](../../extension/store/permissions.md).

## 2. Compatibility matrix (design §9.2)

All against the local mock site with synthetic fixtures.

| Source | Result | Test |
|---|---|---|
| MP4, ranges supported | Tested. Saved file equals the source by hash; a break costs one range, not the file | `engine.e2e` "a plain file: in ranges when the server allows…", `assemble.e2e` "every kind of stream…" |
| MP4, no ranges | Tested. Completes in one piece; after a break it starts over and the bytes served show it | same `engine.e2e` test; wording in `design.e2e` "a stopped row says its own sentence…" |
| HLS, TS | Tested. One MP4, frame and packet counts equal the reference, index at the head, full decode 0 errors | `assemble.e2e` "every kind of stream…" |
| HLS, fMP4 single track | Tested, same checks | same |
| HLS, separate audio and video | Tested; both tracks present, lengths agree | same |
| HLS, byte ranges | Tested; a server that answers without 206 is refused by name, nothing saved, at most three requests | same, and "a playlist that addresses byte ranges, from a server that sends the whole file instead…" |
| DASH: numbered template, timeline, single file | Tested, same checks as HLS | `assemble.e2e` "every kind of stream…" |
| Encrypted, DRM, live, multi-period | Tested: listed with the reason, never downloaded | `observe.e2e` "encrypted, live, protected and multi-period sources…", `panel.e2e` "two possible sources ask for a choice; what cannot be downloaded says why…", `engine.test` "what cannot be downloaded is refused before any part is fetched" |
| Needs the session cookie; needs an origin check | Tested per request context (G-transport: pass). Where only the page is let in, parts are fetched through the page | `transport.e2e` (four tests), `engine.e2e` "parts that only the source page is let in to…", `site-access.e2e` "a content network that answers the site alone…" |
| In a frame, in a shadow tree, several videos, a switched video | Tested: matched to the right element, old candidates go stale, two possible sources give a choice | `detect.e2e` (three tests), `observe.e2e` "two players, or a pre-roll…", "a late playlist is picked up, a switched video drops the old one…", "a player that starts its element twice…", `site-access.e2e` "videos in frames the page wrote itself…" |

## 3. Interruption matrix (design §9.3)

The design asks each row to show three things: finished parts are not fetched again,
the output equals the uninterrupted one, and the page says the right state and next
step. Where a row shows the output by duration, track counts and a full decode instead
of a hash, that is said.

| Interruption | Result | Test |
|---|---|---|
| Downloads page closed and opened again | Tested. No request while closed; same hash as uninterrupted; repeats bounded and counted. The panel says downloads stand still and brings them back | `engine.e2e` "closing the downloads page, and then the whole browser…", `keep-going.e2e` "the downloads page is closed in the middle…", `stage.e2e` (G-stage) |
| Browser restarted | Tested by closing the browser on a persistent profile and starting it again: the download goes on by itself; a paused one stays paused; output checked by length and full decode (and by hash in `engine.e2e`). A restart by a person, with session restore and `onStartup`, is 待站長確認 | `keep-going.e2e` "the browser is closed in the middle…", `engine.e2e` as above, `stage.e2e` "…survive a browser restart…" |
| Network cut, time-out, busy server | Tested. Only the cut and the refused part are asked for again; same hash | `engine.e2e` "pause and resume, cancel, a dropped connection and a busy server…" |
| Source address expired | Tested. The row says so and offers the page; when the page plays the video again the download goes on with what was saved; nothing more is asked of the dead address; output by packet count and full decode | `source-refresh.e2e` "the link expires mid-download…" |
| A source with different content | Tested. Not attached, saved parts untouched, starting over offered | `source-refresh.e2e` "the page now shows other content…", "the link dies before anything is saved…" |
| Two downloads, each interrupted | Tested. Neither disturbs the other; at most six requests at once and three per download; both hashes exact | `engine.e2e` "two downloads run together and each is interrupted in its own way…", "three downloads: two run, one waits…" |
| No room in temporary storage | Tested. Waits as "no room", parts kept, goes on without fetching them again; output by length and full decode | `space.e2e` (three tests), `stage.e2e` "when the browser has no room left…" |

Not tested: the browser being killed or the machine losing power in the middle of a
write. The staging design treats an unfinished part as absent, and `stage.e2e` tests
that for a closed page; a killed process was not tried.

## 4. Acceptance items E01–E24

"Partly" means the listed tests pass and the rest of the row is on the owner's list
in section 6, under the number given.

| Item | Result | Tests |
|---|---|---|
| E01 | Partly. Initial, late, replaced and reloaded elements, navigation, and the button following a scroll are tested. Resizing the window is not: M15 | `detect.e2e`, `overlay.e2e`, `panel.e2e` "the badge counts videos…" |
| E02 | Tested: cross-origin frames, `srcdoc`/`about:blank`/`blob:` frames, open and closed shadow trees, no access, access withdrawn | `detect.e2e`, `site-access.e2e` |
| E03 | Partly. Keyboard order, focus, 320 px reflow, the restricted-page state. Native fullscreen and picture-in-picture are not tested; the toolbar panel is the documented way in there: M16 | `a11y.e2e`, `design.e2e` |
| E04 | Partly. MediaSource with HLS and DASH, `srcObject`, protected and encrypted sources. A revoked Blob address is not tested (M17); a Blob address is never treated as a file | `observe.e2e`, `candidates.test` |
| E05 | Partly. Two players, a pre-roll, a late playlist, a switched video, and a candidate going stale when its element, document or source changes. A source changing in the instant between looking and pressing Download is not tested as such: M18 | `observe.e2e`, `panel.e2e`, `detect.e2e`, `candidates.test` |
| E06 | Partly, with fakes: asking twice for the same video gives the same job, and a request repeated until the engine answers is not doubled. Rapid clicks in the browser, and a restart in the middle of asking, are not tested: M19 | `engine.test` "asking twice for the same video gives the same job…", `enqueue.test` |
| E07 | Tested | `naming.test`, `panel-model.test`, `panel.e2e` "…and a safe name", `boundary.e2e` "…a title cannot place the file" |
| E08 | Partly. Tested for Downloads in the browser and for a chosen folder with a stand-in; a real chosen folder: M4–M6 | `destinations.e2e`, `destinations.test`, `space.e2e` "the disk the file goes to is full…" |
| E09 | Tested: active-job limit, six requests at once, three per download, buffered-bytes limit (unit). Memory against length: measured, G-big | `engine.e2e`, `scheduler.test`, `settings.e2e` |
| E10 | Tested: pause and cancel of one job, closed page, stopped service worker, browser restart, one engine at a time, fenced stale writes | `engine.e2e`, `keep-going.e2e`, `stage.e2e`, `job.test` |
| E11 | Tested | `transport.test`, `transfer.test`, `engine.e2e` "a plain file…", `assemble.e2e` (no-206 refusal) |
| E12 | Tested | `stage.e2e`, `stage-store.test` |
| E13 | Tested with a controllable clock (unit): a stated deadline, queue delay, unknown deadline, clock set back. No expiry is guessed from an address | `lease.test`, `engine.test` "a stated deadline is checked when the download starts…" |
| E14 | Tested: expiry mid-transfer, an ordinary refusal, a busy server asking to wait, no page to ask | `source-refresh.e2e`, `engine.e2e`, `design.e2e` "a stopped row…", `outcome.test` |
| E15 | Tested | `source-refresh.e2e`, `identity.test`, `reattach.test`, `job.test` |
| E16 | 待站長確認: M4–M6. Automation reaches: a folder handle remembered across a restart, and waiting — not falling back — when it may not be written | `destinations.e2e` "G-dir, as far as automation reaches…" |
| E17 | Partly. Tested for Downloads; chosen folder with a stand-in only: M4–M6 | `destinations.e2e`, `space.e2e`, `destinations.test` |
| E18 | Measured for Downloads (G-big: 4 h, 3,072,175,680 B in, 2,986,547,718 B saved and decoded; peak renderer memory 399–677 MB over 1–4 h). Chosen folder: 待站長確認, M7 | `npm run gate:big` |
| E19 | Tested | `boundary.e2e` (eight tests), `engine.e2e` "a public-looking name that resolves to this machine…", `request-policy.test` |
| E20 | Tested | `observe.e2e`, `panel.e2e`, `observer.test` |
| E21 | Partly. Provenance of each field, unknown stays unknown, probe budget, refusing to start without room. That the estimate range contains the final size is not asserted by a test; the site survey records both numbers: M20 | `describe.test`, `estimate.test`, `panel.e2e`, `space.e2e` |
| E22 | Tested | `downloads-page.e2e` |
| E23 | Tested | `source-refresh.e2e`, `identity.test`, `engine.test` "two videos that open with the same parts…" |
| E24 | Tested | `assemble.e2e` "E24 in the browser: 324 parts…" |

## 5. Release gates (design §9.4)

| Gate | State | Evidence |
|---|---|---|
| R1 | Met | Status ledger: tasks 0.1–6.3, each with RED/GREEN and a commit |
| R2 | Met | Section 1 |
| R3 | Met | Sections 2 and 3, with the untested cases named |
| R4 | Met: all six have a record. G-detect pass with a chooser fallback; G-transport pass; G-stage pass; G-mux pass; G-big pass for Downloads; G-dir and G-big for a chosen folder are "needs user interaction" | capability evidence |
| R5 | Met: each item is mapped to passing tests, and every part of an item that no test covers is a numbered entry in section 6 | Sections 4 and 6 |
| R6 | Met for Downloads | capability evidence, G-big |
| R7 | Met: 13 public pages, 9 saved and decoded | [site survey](site-survey.md), run of 2026-12-29 |
| R8 | Met: every state of the panel, the downloads page and the on-video button in dark/light × en/zh-TW. The button has one look by design; its four pictures per state show that it is the same under both colour schemes. Contrast and keyboard checks are tests | `docs/design/screens` (77 images), `a11y.e2e`, `design.e2e`, `overlay.e2e` |
| R9 | Met | Section 7 |
| R10 | Listed, every item 待站長確認 | Section 6 |

## 6. Owner's manual list — 待站長確認

None of these has been done. Each needs a person, a real browser window or a real
account, which automation here does not have.

| # | What to do | What to look for |
|---|---|---|
| M1 | Load `extension/` unpacked in Google Chrome; click the toolbar button on a page with a video | The panel opens from the toolbar and lists the video (tests open the panel page in a tab, which does not prove the toolbar) |
| M2 | Allow one site, then all sites, from the panel and from settings | Chrome's own prompts appear, say what is expected, and refusing leaves the extension working for the active tab |
| M3 | Start a download for the first time | Chrome asks for the Downloads permission once; the file appears in Downloads; "Show file" opens the folder |
| M4 | Settings → choose a folder with the system picker; download into it | The file is in that folder, not in Downloads; the receipt names the folder (G-dir) |
| M5 | Restart Chrome, download into the same folder again | Either it is still allowed, or the row waits and asks; it never saves elsewhere silently |
| M6 | Rename the folder, or unplug the drive it is on, mid-download | The row waits for the destination; parts are kept; choosing a folder again finishes without fetching |
| M7 | A stream of 2 GB or more into a chosen folder | Saved file plays; size equals the receipt (G-big, chosen folder) |
| M8 | Quit Chrome in the middle of a download and start it again, with and without "continue where you left off" | The download goes on without opening anything by hand |
| M9 | Repeat M1, M3 and M8 in a second Chromium browser (Edge or Brave) | Same behaviour, or the difference written down |
| M10 | A site you are signed in to and are entitled to download from | Works, or says by name why not. Never give the extension or a test your password |
| M11 | Turn notices on; let a download finish while another tab is in front | Chrome asks once; one system notice appears on screen (a test sees the notice being created, not shown). Clicking a notice does nothing yet |
| M12 | VoiceOver through the panel and the downloads page; Windows high-contrast mode | States and changes are spoken; nothing is conveyed by colour alone |
| M13 | Read the [privacy policy draft](../../extension/store/privacy-policy.md) and the seven points in the [policy review](../../extension/store/policy-review.md) | Agree or change; nothing is submitted to a store by this repository |
| M14 | Push the branch and watch the CI workflow | It has never run on GitHub; local runs are the only evidence so far |
| M15 | Resize the window and the player while the on-video button is shown (E01) | The button stays on the video's top right corner |
| M16 | Put a video into native fullscreen and into picture-in-picture (E03) | The button may be hidden there; the toolbar panel still lists the video and no focus is trapped |
| M17 | A page whose player revokes its Blob address after attaching it (E04) | Listed as any page-fed player: by its playlist, or "press play"; never offered as a file |
| M18 | Press Download at the moment the page switches to another video (E05) | The download is the video that was listed, or it is refused; never silently the other one |
| M19 | Click Download many times quickly; close the downloads page while doing so (E06) | One entry in the queue, one file |
| M20 | For a few downloads, compare the size the panel stated with the saved file (E21) | The file is inside the stated range, or within a few percent of an "about" figure. Survey of 2026-12-29: 20.98 MB against "6.1 to 26.3 MB"; 60.4 MB against "about 56.6 MB", 7 % over |

## 7. Package

`npm run build` writes `dist/gdownloader-0.1.0.zip` from `extension/` as it is; there
is no build step. Built twice on 2026-12-29: both 436,855 bytes, identical byte for
byte, SHA-256 `c65cefed97c1011f259ff20e01f27d74a0305c5caea6d835b00e16ef75969a9e`,
93 files. The zip is not committed and is not a release: no tag, no store listing.

## 8. Known limits

- A second downloads tab shows the list but no live progress; one tab runs the engine.
- A redirect to another origin is followed only without the session and only pinned to
  public addresses; that branch is covered by unit tests, not by a browser test,
  because local test hosts are never public. Requests made through the page do not
  follow redirects.
- A playlist that answers with a redirect to another origin is not read; only media
  bytes may arrive that way (ADR 0006). Such a video is listed as unreadable.
- The rule that keeps a refused redirect from stalling a host applies to hosts the
  extension has access to.
- The preferred quality decides what the panel offers first; it does not change a
  download already queued.
- "In front" for notices means the downloads tab is the active tab of its window. A notice
  is not clickable.
- When a server ignores byte ranges that a playlist requires, the row offers to start
  again, which would fail the same way.
- Re-encoding (G-transcode) is not built and was not measured. Live capture, subtitles,
  other DASH layouts and Firefox are on the roadmap, not in this version.
- DRM and platform-specific protected addressing are not attempted.
