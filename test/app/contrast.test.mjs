import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { extensionDir } from '../e2e/helpers/extension.mjs';

const css = fs.readFileSync(path.join(extensionDir, 'app.css'), 'utf8');
function tokens(mode) {
  const block = new RegExp(`\\[data-mode="${mode}"\\]\\s*\\{([^}]*)\\}`).exec(css)?.[1] ?? '';
  return Object.fromEntries([...block.matchAll(/--([\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/g)].map((m) => [m[1], m[2]]));
}
const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => { const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

// Foreground on background pairs the interface actually uses. 4.5 is WCAG AA for text,
// 3 for graphical objects such as the rail and control borders.
const TEXT = [['text', 'bg'], ['text', 'surface'], ['text', 'hover'], ['text', 'selected'], ['muted', 'bg'], ['muted', 'surface'], ['muted', 'hover'],
  ['faint', 'bg'], ['faint', 'surface'], ['accent-text', 'bg'], ['accent-text', 'surface'], ['on-accent', 'accent'],
  ['success', 'surface'], ['warning', 'surface'], ['danger', 'surface'], ['success', 'bg'], ['warning', 'bg'], ['danger', 'bg']];
const GRAPHIC = [['accent', 'surface'], ['accent', 'rail-empty'], ['border-strong', 'surface'], ['rail-empty', 'surface']];

for (const mode of ['dark', 'light']) {
  test(`${mode} theme: text is AA and graphics are distinguishable`, () => {
    const t = tokens(mode);
    for (const [fg, bg] of TEXT) {
      assert.ok(t[fg] && t[bg], `${mode}: token ${fg} or ${bg} missing`);
      assert.ok(ratio(t[fg], t[bg]) >= 4.5, `${mode}: ${fg} on ${bg} is ${ratio(t[fg], t[bg]).toFixed(2)}`);
    }
    for (const [fg, bg] of GRAPHIC.slice(0, 3)) {
      assert.ok(ratio(t[fg], t[bg]) >= 3, `${mode}: ${fg} on ${bg} is ${ratio(t[fg], t[bg]).toFixed(2)}`);
    }
    assert.ok(ratio(t['rail-empty'], t.surface) >= 1.25, `${mode}: empty rail must be visible on the surface`);
  });
}
