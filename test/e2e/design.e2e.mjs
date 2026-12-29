import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { launchExtension, repoRoot } from './helpers/extension.mjs';
import { HOSTILE_TITLE, SURFACES } from '../gallery/states.mjs';

// GD_SHOTS=1 also writes the screenshots kept in docs/design/screens: every state of the downloads page and
// the panel in all four combinations of theme and language (release gate R8), and the queue at a narrow width.
const shots = process.env.GD_SHOTS ? path.join(repoRoot, 'docs/design/screens') : null;
const render = (page, surface, model) => page.evaluate(async ({ surface, model }) => {
  const view = await import(surface === 'app' ? '/src/app/view/downloads.mjs' : '/src/app/view/panel.mjs');
  (surface === 'app' ? view.renderApp : view.renderPanel)(document, model);
  await document.fonts.ready;
}, { surface, model });
const overflow = (page) => page.evaluate(() => document.scrollingElement.scrollWidth - document.scrollingElement.clientWidth);
const unnamed = (page) => page.evaluate(() => [...document.querySelectorAll('button, a, input, select')]
  .filter((el) => !(el.getAttribute('aria-label') || el.textContent.trim() || el.labels?.[0]?.textContent.trim())).map((el) => el.outerHTML.slice(0, 80)));

test('every state of every surface renders in both themes and languages without overflow or unnamed controls', async () => {
  const ext = await launchExtension();
  try {
    if (shots) fs.mkdirSync(shots, { recursive: true });
    for (const [surface, states] of Object.entries(SURFACES)) {
      const page = await ext.open(surface === 'app' ? 'app.html' : 'panel.html');
      for (const [name, state] of Object.entries(states)) {
        for (const mode of ['dark', 'light']) {
          for (const locale of ['en', 'zh-TW']) {
            for (const width of surface === 'app' ? [1180, 480] : [384]) {
              await page.setViewportSize({ width, height: surface === 'app' ? 820 : 600 });
              await render(page, surface, { ...state, mode, locale });
              const id = `${surface} ${name} ${mode} ${locale} ${width}`;
              assert.equal(await overflow(page), 0, `${id}: horizontal overflow`);
              assert.deepEqual(await unnamed(page), [], `${id}: controls without a name`);
              assert.equal(await page.evaluate(() => document.documentElement.dataset.mode), mode, id);
              assert.equal(await page.evaluate(() => document.documentElement.lang), locale, id);
              // The settings are longer than the window: the picture is taken in a window tall enough to show them all.
              if (shots && name === 'settings' && width === 1180) await page.setViewportSize({ width, height: 960 });
              if (shots && (width !== 480 || (name === 'queue' && `${mode} ${locale}` !== 'dark zh-TW' && `${mode} ${locale}` !== 'light en'))) await page.screenshot({ path: path.join(shots, `${surface}-${name}-${mode}-${locale}${width === 480 ? '-narrow' : ''}.png`), fullPage: true });
            }
          }
        }
      }
      await page.close();
    }
    assert.deepEqual(ext.problems, []);
  } finally { await ext.close(); }
});

test('the queue says each state in a glyph and a word, and the rail maps what is on disk', async () => {
  const ext = await launchExtension();
  try {
    const page = await ext.open('app.html');
    await page.setViewportSize({ width: 1180, height: 820 });
    await render(page, 'app', { ...SURFACES.app.queue, mode: 'dark', locale: 'en' });
    const rows = await page.evaluate(() => [...document.querySelectorAll('.job')].map((row) => ({
      state: row.dataset.state, word: row.querySelector('.status')?.textContent.trim(), glyph: !!row.querySelector('.status svg'),
      rail: row.querySelector('.rail')?.getAttribute('aria-label') ?? null, role: row.querySelector('.rail')?.getAttribute('role') ?? null,
      cells: [...row.querySelectorAll('.rail i')].map((cell) => Number(cell.style.getPropertyValue('--v'))),
      buttons: [...row.querySelectorAll('button')].map((button) => button.textContent.trim()), text: row.textContent })));
    assert.equal(rows.length, 10);
    for (const row of rows) assert.ok(row.word && row.glyph, `${row.state} has a glyph and a word`);
    const [a, b, c, d, e, f, g, h] = rows;
    assert.deepEqual([a.word, b.word, c.word, d.word, e.word, f.word], ['Downloading', 'Needs you', 'Converting to MP4', 'Paused', 'Queued', 'Failed']);
    assert.equal(a.cells.length, 48);
    assert.equal(a.role, 'img');
    assert.match(a.rail, /^Parts on disk: 37%$/);
    assert.deepEqual([a.cells[0], a.cells[15], a.cells[18], a.cells[21], a.cells[40]], [1, 1, 0, 1, 0], 'a gap between old and new parts stays visible');
    assert.match(a.text, /439 of 1196 parts/);
    assert.match(a.text, /556 MB of 1\.5 GB/);
    assert.match(a.text, /2\.5 MB\/s, about 6:25 left/);
    assert.match(a.text, /410 parts kept from before/);
    assert.match(a.text, /1920×1080/);
    assert.deepEqual(a.buttons, ['Pause', 'Cancel', 'learn.example'], 'its controls, and the page it came from');
    assert.match(a.text, /Saves to Downloads\/gDownloader/);
    assert.ok(b.buttons.includes('Reopen the page') && /expired or was refused/.test(b.text));
    assert.deepEqual(d.buttons, ['Continue', 'Cancel', 'learn.example']);
    assert.match(c.text, /62% converted/, 'a conversion says how far it is');
    assert.match(c.rail, /Converted: 62%/);
    assert.match(e.text, /about 534 MB to 687 MB/, 'a queued download shows the size estimated beforehand');
    assert.match(d.rail, /37%/);
    assert.ok(f.buttons.includes('Start again') && /different video/.test(f.text));
    assert.ok(/protected by DRM/.test(g.text) && !g.buttons.includes('Try again') && !g.buttons.includes('Start again'));
    assert.ok(h.text.includes(HOSTILE_TITLE), 'a title is shown as text');
    assert.equal(await page.evaluate(() => document.querySelectorAll('.job img').length), 0, 'a title never becomes markup');
    assert.equal(await page.textContent('.nav [aria-current="page"] .count'), '2', 'the queue tab counts downloads that need the user');
    assert.ok(await page.evaluate(() => document.fonts.check('14px Geist') && document.fonts.check('12px "Geist Mono"')), 'bundled fonts load');
    await page.keyboard.press('Tab');
    const focus = await page.evaluate(() => { const style = getComputedStyle(document.activeElement); return [document.activeElement.tagName, style.outlineStyle, style.outlineWidth]; });
    assert.deepEqual(focus.slice(1), ['solid', '2px'], `keyboard focus is visible on ${focus[0]}`);
    assert.deepEqual(ext.problems, []);
  } finally { await ext.close(); }
});

test('a stopped row says its own sentence and offers only what can help (5.2)', async () => {
  const ext = await launchExtension();
  try {
    const page = await ext.open('app.html');
    const { explain, sentence } = await import('../../extension/src/core/outcome.mjs');
    const { translator } = await import('../../extension/src/app/strings.mjs');
    for (const locale of ['en', 'zh-TW']) {
      const t = translator(locale);
      for (const state of ['queue-stopped', 'queue-source']) {
        await render(page, 'app', { ...SURFACES.app[state], mode: 'light', locale });
        const rows = await page.locator('.job').evaluateAll((items) => items.map((row) => ({ id: row.dataset.id, note: row.querySelector('.job-note p')?.firstChild?.textContent ?? null, tone: row.querySelector('.job-note')?.dataset.tone ?? null,
          help: row.querySelector('.job-note small')?.textContent ?? null, primary: row.querySelector('.job-note button')?.textContent ?? null,
          actions: [...row.querySelectorAll('.job-actions button')].map((button) => button.dataset.action) })));
        assert.equal(rows.length, SURFACES.app[state].jobs.length);
        for (const job of SURFACES.app[state].jobs) {
          const why = explain(job);
          const row = rows.find((item) => item.id === job.id);
          const label = `${locale} ${job.reason}/${job.detail}`;
          assert.deepEqual([row.note, row.tone, row.help, row.primary], [sentence(why, t), why.tone, why.help ? t(why.help) : null, why.action ? t(why.action) : null], label);
          const expected = job.state === 'waiting' ? [why.restart ? 'restart' : null, 'cancel'] : [why.again, 'remove'];
          assert.deepEqual(row.actions, expected.filter(Boolean), label);
        }
      }
    }
    // Text that came from outside is shown as text.
    await render(page, 'app', { route: 'queue', progress: {}, jobs: [{ ...SURFACES.app['queue-stopped'].jobs[8], detail: '<img src=x onerror=alert(1)>' }], mode: 'light', locale: 'en' });
    assert.equal(await page.locator('.job-note img').count(), 0);
    assert.match(await page.locator('.job-note p').textContent(), /<img src=x onerror=alert\(1\)>/);
  } finally { await ext.close(); }
});

test('the panel offers a download only for what can be downloaded, in the chosen language', async () => {
  const ext = await launchExtension();
  try {
    const page = await ext.open('panel.html');
    await page.setViewportSize({ width: 384, height: 600 });
    await render(page, 'panel', { ...SURFACES.panel.list, mode: 'light', locale: 'zh-TW' });
    const cards = await page.evaluate(() => [...document.querySelectorAll('.video')].map((card) => ({ state: card.dataset.state, status: card.querySelector('.status').textContent.trim(),
      action: card.querySelector('.btn.primary')?.textContent.trim() ?? null, disabled: card.querySelector('.btn.primary')?.disabled ?? null, text: card.textContent })));
    assert.deepEqual(cards.map((card) => [card.state, card.status, card.action, card.disabled]),
      [['ready', '可下載', '下載', false], ['ready', '可下載', '已在佇列', true], ['needs-playback', '請先播放', null, null], ['unsupported', '無法下載', null, null]]);
    assert.match(cards[0].text, /約 803 MB/);
    assert.match(cards[1].text, /582 MB 到 668 MB/);
    assert.match(cards[3].text, /受 DRM 保護/);
    assert.equal(await page.textContent('.panel-count'), '這個頁面有 4 支影片');
    assert.match(await page.textContent('.site'), /正在留意 learn\.example/);
    await render(page, 'panel', { ...SURFACES.panel.one, mode: 'dark', locale: 'en' });
    assert.match(await page.textContent('.video'), /This needs about 803 MB; only 296 MB is free\./);
    assert.equal(await page.evaluate(() => document.querySelectorAll('.video img').length), 0);
    assert.equal(await page.inputValue('.video input'), `${HOSTILE_TITLE}.mp4`);
    await render(page, 'panel', { ...SURFACES.panel.restricted, mode: 'dark', locale: 'en' });
    assert.match(await page.textContent('#panel'), /Chrome does not let extensions look at this page/);
    assert.ok(await page.$('#open-app'));
    assert.deepEqual(ext.problems, []);
  } finally { await ext.close(); }
});

test('language and theme chosen on the downloads page persist and reach the panel', async () => {
  const ext = await launchExtension();
  try {
    const app = await ext.open('app.html');
    await app.waitForSelector('#app[data-ready="true"]');
    // The first language follows the browser, which follows the machine; choose one explicitly.
    await app.click('.seg button:has-text("English")');
    await app.waitForFunction(() => document.documentElement.lang === 'en');
    assert.equal(await app.textContent('.empty h3'), 'Nothing is downloading', 'an empty queue says so');
    await app.click('.seg button:has-text("繁體中文")');
    await app.waitForFunction(() => document.documentElement.lang === 'zh-TW');
    await app.click('.seg button:has-text("淺色")');
    await app.waitForFunction(() => document.documentElement.dataset.mode === 'light');
    await app.click('.nav a:has-text("歷史")');
    await app.waitForFunction(() => document.querySelector('.nav [aria-current="page"]')?.textContent.trim() === '歷史');
    assert.equal(await app.textContent('.empty h3'), '還沒有完成的下載');
    assert.equal(await app.evaluate(() => document.activeElement.id), 'view', 'changing section moves focus to the new content');
    await app.reload();
    await app.waitForSelector('#app[data-ready="true"]');
    assert.deepEqual(await app.evaluate(() => [document.documentElement.lang, document.documentElement.dataset.mode, location.hash]), ['zh-TW', 'light', '#history']);
    const panel = await ext.open('panel.html');
    await panel.waitForSelector('#panel[data-ready="true"]');
    assert.deepEqual(await panel.evaluate(() => [document.documentElement.lang, document.documentElement.dataset.mode, document.getElementById('open-app').textContent]), ['zh-TW', 'light', '下載頁']);
    assert.deepEqual(ext.problems, []);
  } finally { await ext.close(); }
});
