# gDownloader design system

The source of truth is `extension/app.css` (tokens and components) and the view
modules in `extension/src/app/view/`. This page explains the choices so the next
screen looks like it belongs. Screenshots of every state of the downloads page and the
panel are in [`screens/`](screens/), each in dark and light and in English and Traditional
Chinese; regenerate them with `GD_SHOTS=1 npm run test:e2e`.

The system descends from the sibling project's (frosted panes on a calm field, one
accent, bundled Geist, dark and light). gDownloader's own identity is the violet
accent and the rail.

## The one memorable thing: the rail

![Queue, dark](screens/app-queue-dark-en.png)

A download is drawn as 48 cells. A cell is lit when that slice of the video is on
disk. It is a map, not a percentage bar: a download that was interrupted and
continued shows its old cells already lit and the gap it still has to fill. That is
the product's promise (nothing already saved is fetched twice) made visible.
Everything around the rail stays quiet so it can carry the page.

- With known parts the cells show which parts exist; with only a byte count they fill from the left.
- Colour follows state: accent while working, amber when it needs the user, grey when paused or failed, never colour alone (the status beside it always says the state in a glyph and a word).
- Only the frontier cell animates, and only while working. Reduced motion turns it off.
- The rail has `role="img"` and a label such as "Parts on disk: 37%".

## Tokens

| Role | Dark | Light |
|---|---|---|
| Field `--bg` | `#12111A` | `#F3F2F9` |
| Pane `--surface` | `#1B1A26` | `#FFFFFF` |
| Text `--text` / `--muted` / `--faint` | `#ECEAF5` / `#A9A5BD` / `#8A86A0` | `#17152A` / `#55516B` / `#6A667F` |
| Accent `--accent` (fills) / `--accent-text` | `#8B7CFF` / `#A79BFF` | `#5B45E0` / `#4C37CF` |
| Success / warning / danger | `#5BD6A0` / `#F0B95B` / `#FF8A8A` | `#12754A` / `#8A5A00` / `#B3261E` |

`test/app/contrast.test.mjs` reads these from the stylesheet and fails when a text
pair drops below 4.5:1 or a graphic pair below 3:1. Add a pair there when a new
combination is used. Panes are translucent (`--glass`) with a blur; the opaque
`--surface` is both the fallback and the value contrast is computed against.

Type: Geist for the interface, Geist Mono only for numbers that change or align
(sizes, clocks, resolutions), both bundled under the OFL so nothing is fetched.
Chinese falls back to the system's Traditional Chinese face. Sizes 12 / 14 / 16 / 22.
Radii 14 (pane), 8 (control), 999 (pill), 2 (rail cell). Spacing on a 4 px grid.
Motion 160 ms, only in answer to an action.

## Rules

1. One accent. A filled accent button is the single next step in its row or card.
2. Status is a glyph and a word. Colour only reinforces it.
3. Text from web pages (titles, hosts, file names) is inserted as text, never parsed.
4. A number the page merely claimed (as opposed to one read from the playlist or the server) carries a dotted underline and says where it came from on hover.
5. A problem states what happened and offers the action that fixes it, in the same row. No apology, no vague "something went wrong".
6. Words come from `extension/src/app/strings.mjs` in both languages; a test keeps the two tables equal.
7. Left aligned. Lines of prose stay under about 76 characters.

## Surfaces

- **Downloads page** (`app.html`): queue, history, settings, Doctor. Stays usable at 480 px.
- **Toolbar panel** (`panel.html`, 384 px): the videos on the current page; a download is offered only for what can be downloaded.
- **On-video button** (`src/content/overlay.js`): one pill at the top right of a video, inside a closed shadow root so page styles cannot reach it and page scripts cannot press it. Videos smaller than 200×120 get none.

![Panel, light, Traditional Chinese](screens/panel-list-light-zh-TW.png)

## Checked by tests

`test/e2e/design.e2e.mjs` renders every state in both themes and both languages
and fails on horizontal overflow, a control without an accessible name, missing
fonts or invisible keyboard focus. `test/e2e/overlay.e2e.mjs` checks the on-video
button against a page that tries to restyle it.

`test/e2e/a11y.e2e.mjs` checks the drawn interface: the contrast of every piece of
text against what lies behind it, computed through each translucent layer, in every
state and both themes; that Tab reaches every control once in reading order with a
visible ring; that nothing scrolls sideways at 320 CSS px; that nothing animates when
reduced motion is asked for; and that the rail's forced-colours rules apply. On the
real downloads page it checks that using a control from the keyboard leaves the focus
in the same row after the redraw, and that a download being added, stopping, running
again, finishing or being cancelled is put into a polite live region.

These are computations and emulations. Not yet checked: a screen reader pass by a
person, rendering under real Windows high contrast (the test only applies the media
query), and the panel inside the real toolbar popup (the tests open it as a tab).
