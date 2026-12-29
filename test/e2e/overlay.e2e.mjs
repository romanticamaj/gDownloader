import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { extensionDir, launchExtension, repoRoot } from './helpers/extension.mjs';
import { startSite } from '../helpers/mock-site.mjs';

const script = path.join(extensionDir, 'src/content/overlay.js');
const shots = process.env.GD_SHOTS ? path.join(repoRoot, 'docs/design/screens') : null;
// A page that tries hard to restyle and cover whatever is added to it.
const hostile = `<style>* { font-family: fantasy !important; } button, div { background: red !important; transform: rotate(9deg); }
  body { margin: 0; background: #20242c; } main { padding: 40px; height: 2000px; } video { display: block; width: 640px; height: 360px; background: #06080c; }
  .small { width: 120px; height: 68px; margin-top: 30px; }</style>
  <main><video id="big"></video><video class="small" id="small"></video></main>`;

test('the on-video button sits on the video, survives the page styles and reports activation', async () => {
  const site = await startSite();
  const ext = await launchExtension();
  try {
    site.page('watch', hostile);
    const page = await ext.context.newPage();
    await page.setViewportSize({ width: 900, height: 600 });
    await page.goto(site.url('/p/watch'));
    const before = await page.evaluate(() => JSON.stringify(document.getElementById('big').getBoundingClientRect()));
    await page.addScriptTag({ path: script });
    await page.evaluate(() => {
      window.activated = 0;
      window.big = window.__gdl.overlay.attach(document.getElementById('big'), { label: 'Download', state: 'ready', onActivate: () => { window.activated += 1; } });
      window.small = window.__gdl.overlay.attach(document.getElementById('small'), { label: 'Download', state: 'ready', onActivate() {} });
    });
    // The button lives in a closed shadow root, which page scripts and Playwright selectors cannot
    // enter. The accessibility tree is what assistive technology sees, so look there.
    const cdp = await page.context().newCDPSession(page);
    const buttons = async () => {
      const { nodes } = await cdp.send('Accessibility.getFullAXTree');
      return Promise.all(nodes.filter((node) => node.role?.value === 'button' && !node.ignored).map(async (node) => {
        const { model } = await cdp.send('DOM.getBoxModel', { backendNodeId: node.backendDOMNodeId });
        const { object } = await cdp.send('DOM.resolveNode', { backendNodeId: node.backendDOMNodeId });
        const call = async (fn) => (await cdp.send('Runtime.callFunctionOn', { objectId: object.objectId, functionDeclaration: fn, returnByValue: true })).result.value;
        const [x, y, , , x2, y2] = model.border;
        return { name: node.name.value, box: { x, y, width: x2 - x, height: y2 - y }, disabled: await call('function () { return this.disabled; }'),
          style: await call('function () { const s = getComputedStyle(this); return [s.backgroundColor, s.fontFamily]; }'), focus: () => call('function () { this.focus(); }') };
      }));
    };
    const found = await buttons();
    assert.deepEqual(found.map((item) => item.name), ['Download'], 'one named button; a video too small to aim at gets none');
    const [{ box, style, focus }] = found;
    assert.ok(box.x + box.width <= 40 + 640 && box.x > 40 + 640 - 200 && box.y >= 40 && box.y < 40 + 80, `top right of the video: ${JSON.stringify(box)}`);
    assert.ok(box.width >= 36 && box.height >= 36, 'large enough to hit');
    assert.equal(await page.evaluate(() => JSON.stringify(document.getElementById('big').getBoundingClientRect())), before, 'the page layout is untouched');
    assert.ok(style[0] !== 'rgb(255, 0, 0)' && !style[1].includes('fantasy'), `page styles do not reach the button: ${style}`);
    assert.equal(await page.evaluate(() => document.querySelector('gdl-overlay').shadowRoot), null, 'page scripts cannot reach inside');
    await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
    await focus();
    await page.keyboard.press('Enter');
    assert.equal(await page.evaluate(() => window.activated), 2, 'pointer and keyboard both activate');
    if (shots) await page.screenshot({ path: path.join(shots, 'overlay-ready.png'), clip: { x: 0, y: 0, width: 720, height: 440 } });
    // The button has one look, made to sit on a picture: no light or dark form. Its words follow the language.
    if (shots) {
      await page.evaluate(() => window.big.update({ label: '下載', state: 'ready' }));
      await page.screenshot({ path: path.join(shots, 'overlay-ready-zh-TW.png'), clip: { x: 0, y: 0, width: 720, height: 440 } });
      await page.evaluate(() => window.big.update({ label: 'Download', state: 'ready' }));
    }
    await page.evaluate(() => window.big.update({ label: 'In queue', state: 'queued' }));
    const [queued] = await buttons();
    assert.deepEqual([queued.name, queued.disabled], ['In queue', true]);
    assert.ok(Math.abs(queued.box.x + queued.box.width - (box.x + box.width)) < 1, 'stays anchored to the right edge when its label changes');
    if (shots) await page.screenshot({ path: path.join(shots, 'overlay-queued.png'), clip: { x: 0, y: 0, width: 720, height: 440 } });
    if (shots) {
      await page.evaluate(() => window.big.update({ label: '已在佇列', state: 'queued' }));
      await page.screenshot({ path: path.join(shots, 'overlay-queued-zh-TW.png'), clip: { x: 0, y: 0, width: 720, height: 440 } });
      await page.evaluate(() => window.big.update({ label: 'In queue', state: 'queued' }));
    }
    await page.evaluate(() => window.scrollTo(0, 30));
    await page.waitForTimeout(150);
    const [moved] = await buttons();
    assert.ok(Math.abs(moved.box.y - (box.y - 30)) < 2, `follows the video when the page scrolls: ${moved.box.y} vs ${box.y - 30}`);
    await page.evaluate(() => { window.big.remove(); window.small.remove(); });
    assert.deepEqual(await buttons(), [], 'removal leaves no button');
    assert.equal(await page.evaluate(() => document.querySelector('gdl-overlay')), null, 'and no host element');
    assert.ok(fs.existsSync(script));
  } finally { await ext.close(); await site.close(); }
});
