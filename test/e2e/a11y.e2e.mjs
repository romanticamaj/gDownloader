// Accessibility of the drawn interface (task 4.3, release gate R8): contrast as rendered,
// keyboard reach and visible focus, reflow at 320 CSS px, reduced motion, forced colours,
// and — on the real downloads page — focus that survives a redraw and changes that are announced.
// Colours are computed from the styles the browser resolved, composited through every
// translucent layer; this is arithmetic on colours, not a judgement by a person or a screen reader.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { hasFfmpeg, mediaFixtures } from '../helpers/media-fixtures.mjs';
import { startSite } from '../helpers/mock-site.mjs';
import { BENCH, MOCK_HOSTS, eventually, launchExtension, patched } from './helpers/extension.mjs';
import { SURFACES } from '../gallery/states.mjs';

const render = (page, surface, model) => page.evaluate(async ({ surface, model }) => {
  const view = await import(surface === 'app' ? '/src/app/view/downloads.mjs' : '/src/app/view/panel.mjs');
  (surface === 'app' ? view.renderApp : view.renderPanel)(document, model);
  await document.fonts.ready;
}, { surface, model });

// Every piece of visible text whose contrast with what is behind it is below WCAG AA.
const lowContrast = (page) => page.evaluate(() => {
  const canvas = document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  const rgba = (value) => { canvas.clearRect(0, 0, 1, 1); canvas.fillStyle = '#000'; canvas.fillStyle = value; canvas.fillRect(0, 0, 1, 1); const [r, g, b, a] = canvas.getImageData(0, 0, 1, 1).data; return { r, g, b, a: a / 255 }; };
  const over = (top, under) => ({ r: top.r * top.a + under.r * (1 - top.a), g: top.g * top.a + under.g * (1 - top.a), b: top.b * top.a + under.b * (1 - top.a), a: 1 });
  const lum = ({ r, g, b }) => { const f = (c) => { const v = c / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
  const ratio = (a, b) => { const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };
  const stops = (image) => [...image.matchAll(/(rgba?\([^)]*\)|color\([^)]*\)|#[0-9a-f]{3,8})/gi)].map((m) => rgba(m[1]));
  // Everything that can lie behind an element: one opaque colour per way through the gradients beneath it.
  function behind(el) {
    const chain = [];
    for (let node = el; node; node = node.parentElement) chain.unshift(node);
    let bases = [{ r: 255, g: 255, b: 255, a: 1 }];
    for (const node of chain) {
      const style = getComputedStyle(node);
      const colour = rgba(style.backgroundColor);
      if (colour.a > 0) bases = bases.map((base) => over(colour, base));
      if (style.backgroundImage.includes('gradient')) {
        const found = stops(style.backgroundImage);
        if (found.length) bases = bases.flatMap((base) => found.map((stop) => over(stop, base))).slice(0, 64);
      }
    }
    return bases;
  }
  const problems = [];
  for (const el of document.querySelectorAll('body *')) {
    if (![...el.childNodes].some((node) => node.nodeType === 3 && node.textContent.trim())) continue;
    if (el.closest('[disabled], [aria-disabled="true"], [aria-hidden="true"], svg, .sr-only')) continue;
    const style = getComputedStyle(el);
    if (style.visibility !== 'visible' || !el.getClientRects().length) continue;
    let opacity = 1;
    for (let node = el; node; node = node.parentElement) opacity *= Number(getComputedStyle(node).opacity);
    const ink = rgba(style.color);
    const size = parseFloat(style.fontSize);
    const need = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700) ? 3 : 4.5;
    const worst = Math.min(...behind(el).map((base) => ratio(over({ ...ink, a: ink.a * opacity }, base), base)));
    if (worst < need) problems.push(`${worst.toFixed(2)} < ${need}: "${el.textContent.trim().slice(0, 28)}" <${el.tagName.toLowerCase()} class="${el.className}">`);
  }
  return [...new Set(problems)];
});

test('text as drawn meets AA contrast in every state of every surface, in both themes', async () => {
  const ext = await launchExtension();
  try {
    const found = [];
    let checked = 0;
    for (const [surface, states] of Object.entries(SURFACES)) {
      const page = await ext.open(surface === 'app' ? 'app.html' : 'panel.html');
      await page.setViewportSize(surface === 'app' ? { width: 1180, height: 820 } : { width: 384, height: 600 });
      for (const [name, state] of Object.entries(states)) {
        for (const mode of ['dark', 'light']) {
          await render(page, surface, { ...state, mode, locale: 'en' });
          checked += 1;
          for (const problem of await lowContrast(page)) found.push(`${surface} ${name} ${mode}: ${problem}`);
        }
      }
      await page.close();
    }
    assert.ok(checked >= 20, `states checked: ${checked}`);
    assert.deepEqual(found, []);
    // The check itself: text made too faint is reported, and so is text over a translucent layer that lightens what is behind it.
    const probe = await ext.open('app.html');
    await render(probe, 'app', { ...SURFACES.app.queue, mode: 'dark', locale: 'en' });
    await probe.evaluate(() => { const title = document.querySelector('.job-title'); title.style.color = getComputedStyle(document.querySelector('.pane.view')).backgroundColor; title.style.opacity = '1'; });
    assert.ok((await lowContrast(probe)).some((problem) => problem.includes('job-title')), 'the checker sees text in the colour of its own background');
    await probe.evaluate(() => { const title = document.querySelector('.job-title'); title.style.color = ''; title.parentElement.style.background = 'rgba(255, 255, 255, 0.85)'; });
    assert.ok((await lowContrast(probe)).some((problem) => problem.includes('job-title')), 'and light text over a layer that turns the row light');
  } finally { await ext.close(); }
});

// Tab through the page: what gets the focus, in order, and whether the focus can be seen.
async function tabThrough(page, limit = 200) {
  await page.evaluate(() => { document.activeElement?.blur(); window.scrollTo(0, 0); });
  const seen = [];
  for (let i = 0; i < limit; i += 1) {
    await page.keyboard.press('Tab');
    const at = await page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body) return null;
      const all = [...document.querySelectorAll('*')];
      const style = getComputedStyle(el);
      const box = el.getBoundingClientRect();
      return { index: all.indexOf(el), name: (el.getAttribute('aria-label') || el.textContent || el.labels?.[0]?.textContent || '').trim().slice(0, 40), tag: el.tagName.toLowerCase(),
        ring: style.outlineStyle !== 'none' && parseFloat(style.outlineWidth) >= 2, inView: box.top >= 0 && box.bottom <= innerHeight && box.left >= 0 && box.right <= innerWidth };
    });
    if (!at || seen.some((item) => item.index === at.index)) break;
    seen.push(at);
  }
  return seen;
}
const controls = (page) => page.evaluate(() => { const all = [...document.querySelectorAll('*')];
  // A group of radio buttons is one stop: Tab goes to the chosen one and the arrow keys move within the group.
  const oneStop = (el) => el.type !== 'radio' || el.checked || !document.querySelector(`input[type="radio"][name="${el.name}"]:checked`);
  return [...document.querySelectorAll('button, a[href], input, select, textarea, [tabindex]')].filter((el) => !el.disabled && el.tabIndex >= 0 && el.getClientRects().length && oneStop(el)).map((el) => all.indexOf(el)); });

test('every control is reached by Tab in reading order with a visible focus ring; pages reflow at 320 px; motion and forced colours are respected', async () => {
  const ext = await launchExtension();
  try {
    for (const [surface, name] of [['app', 'queue'], ['app', 'history'], ['app', 'settings'], ['app', 'doctor'], ['panel', Object.keys(SURFACES.panel)[0]]]) {
      const page = await ext.open(surface === 'app' ? 'app.html' : 'panel.html');
      await page.setViewportSize(surface === 'app' ? { width: 1180, height: 820 } : { width: 384, height: 600 });
      await render(page, surface, { ...SURFACES[surface][name], mode: 'dark', locale: 'en' });
      const expected = await controls(page);
      const walked = await tabThrough(page);
      const id = `${surface} ${name}`;
      assert.ok(expected.length > 0, id);
      assert.deepEqual(walked.map((item) => item.index), expected, `${id}: Tab reaches every control once, in the order they are read`);
      assert.deepEqual(walked.filter((item) => !item.ring).map((item) => item.name), [], `${id}: focus without a ring`);
      assert.deepEqual(walked.filter((item) => !item.inView).map((item) => item.name), [], `${id}: focus outside the view`);
      await page.close();
    }

    // Reflow (WCAG 1.4.10): at 320 CSS px wide nothing needs sideways scrolling, in the longer language too.
    const narrow = await ext.open('app.html');
    await narrow.setViewportSize({ width: 320, height: 700 });
    for (const name of Object.keys(SURFACES.app)) {
      for (const locale of ['en', 'zh-TW']) {
        await render(narrow, 'app', { ...SURFACES.app[name], mode: 'light', locale });
        assert.equal(await narrow.evaluate(() => document.scrollingElement.scrollWidth - document.scrollingElement.clientWidth), 0, `app ${name} ${locale} at 320 px`);
      }
    }
    await narrow.close();

    // Reduced motion: nothing animates, even in the states that are busy.
    const still = await ext.open('app.html');
    await still.emulateMedia({ reducedMotion: 'no-preference' });
    await render(still, 'app', { ...SURFACES.app.queue, mode: 'dark', locale: 'en' });
    const moving = await still.evaluate(() => document.getAnimations().length);
    await still.emulateMedia({ reducedMotion: 'reduce' });
    await render(still, 'app', { ...SURFACES.app.queue, mode: 'dark', locale: 'en' });
    assert.equal(await still.evaluate(() => document.getAnimations().length), 0, `with reduced motion asked for (without it: ${moving})`);
    assert.deepEqual(await still.evaluate(() => [...document.querySelectorAll('body *')].filter((el) => parseFloat(getComputedStyle(el).transitionDuration) > 0).length), 0);

    // Forced colours: the rail still tells full from empty, and every state still has its word.
    await still.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
    await render(still, 'app', { ...SURFACES.app.queue, mode: 'dark', locale: 'en' });
    const rail = await still.locator('.job .rail').first().evaluate((node) => {
      const look = (cell) => { const own = getComputedStyle(cell); const fill = getComputedStyle(cell, '::after'); return `${own.borderTopStyle} ${own.borderTopWidth} | ${fill.backgroundColor} at ${fill.opacity}`; };
      const cells = [...node.querySelectorAll('i')];
      return { full: look(cells[0]), empty: look(cells.at(-1)), border: getComputedStyle(cells[0]).borderTopStyle };
    });
    assert.equal(rail.border, 'solid', 'each cell has an outline in the system\'s text colour');
    assert.notEqual(rail.full, rail.empty, `a full cell differs from an empty one: ${JSON.stringify(rail)}`);
    assert.match(rail.full, / at 1$/, 'a full cell is filled with the system\'s highlight colour');
    assert.match(rail.empty, / at 0$/, 'an empty cell is only its outline');
    if (process.env.GD_SHOTS) await still.screenshot({ path: path.join(process.env.GD_SHOTS_DIR ?? os.tmpdir(), 'app-queue-forced-colors.png'), fullPage: true });
    assert.ok((await still.locator('.job .status').allTextContents()).every((text) => text.trim().length > 0), 'state is never colour alone');
    await still.close();
    assert.deepEqual(ext.problems, []);
  } finally { await ext.close(); }
});

test('on the real downloads page, using a control from the keyboard keeps the focus in its row, and changes of state are announced', { skip: hasFfmpeg() ? false : 'needs ffmpeg' }, async () => {
  const fx = mediaFixtures();
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'gdl-a11y-'));
  const saved = path.join(work, 'Downloads');
  fs.mkdirSync(saved);
  const site = await startSite();
  site.page('watch', '<h1>Watch</h1>');
  const copy = patched({ hosts: MOCK_HOSTS, add: ['downloads'] });
  const ext = await launchExtension({ profile: path.join(work, 'profile'), dir: copy, saveTo: saved });
  try {
    const app = await ext.open('app.html');
    await app.getByRole('button', { name: 'English' }).click();
    const bench = await ext.open(BENCH);
    await app.bringToFront();
    const said = () => app.locator('#announce').textContent();
    assert.equal(await app.locator('#announce').getAttribute('role'), 'status', 'a polite live region exists');
    assert.equal((await said()).trim(), '', 'nothing is said when the page opens');
    const long = site.mount('long', path.join(fx.root, 'hls-long'), { delayMs: 60 });
    const answer = await bench.evaluate((request) => chrome.runtime.sendMessage({ type: 'job-enqueue', request }),
      { title: 'Long lecture', pageUrl: site.url('/p/watch'), videoKey: 'long', destination: { backend: 'downloads', folder: '' }, details: { container: { value: 'mp4', from: 'manifest' } },
        candidate: { url: long.url('index.m3u8'), kind: 'hls', evidence: 'observed', frameUrl: site.url('/p/watch') } });
    assert.equal(answer?.ok, true);
    const id = answer.job.id;
    const row = app.locator(`.job[data-id="${id}"]`);
    const where = () => app.evaluate(() => ({ row: document.activeElement?.closest('.job')?.dataset.id ?? null, action: document.activeElement?.dataset.action ?? null, tag: document.activeElement?.tagName ?? null }));
    assert.match(await eventually(said, (text) => text.length > 0, 5000), /^Long lecture: Queued$/, 'a download that is added is announced');

    await eventually(() => row.getAttribute('data-state'), (state) => state === 'downloading', 15000);
    // Pause from the keyboard: the button that was used is gone, its row is not; the focus goes to what replaced it.
    await row.locator('button[data-action="pause"]').focus();
    await app.keyboard.press('Enter');
    assert.equal(await eventually(() => row.getAttribute('data-state'), (state) => state === 'paused', 10000), 'paused');
    assert.deepEqual(await eventually(where, (at) => at.row === id, 3000), { row: id, action: 'resume', tag: 'BUTTON' }, 'the focus is on Continue, in the same row');
    assert.match(await eventually(said, (text) => /Paused/.test(text), 3000), /^Long lecture: Paused$/);

    // Continue with Space; then cancel: the row leaves, and the focus goes to the page's main region, not nowhere.
    await app.keyboard.press('Space');
    assert.equal(await eventually(() => row.getAttribute('data-state'), (state) => state !== 'paused', 10000) !== 'paused', true);
    assert.equal((await eventually(where, (at) => at.row === id, 3000)).row, id, 'still in the row after continuing');
    await eventually(() => row.getAttribute('data-state'), (state) => state === 'downloading', 15000);
    await row.locator('button[data-action="cancel"]').focus();
    await app.keyboard.press('Enter');
    assert.equal(await eventually(() => row.count(), (count) => count === 0, 10000), 0);
    assert.equal(await eventually(() => app.evaluate(() => document.activeElement?.id ?? null), (at) => at === 'view', 3000), 'view', 'focus moved to the list\'s region');
    assert.match(await eventually(said, (text) => /Canceled/.test(text), 3000), /^Long lecture: Canceled$/);
    assert.deepEqual(ext.problems, []);
  } finally {
    await ext.close(); await site.close(); fs.rmSync(copy, { recursive: true, force: true }); fs.rmSync(work, { recursive: true, force: true });
  }
});
