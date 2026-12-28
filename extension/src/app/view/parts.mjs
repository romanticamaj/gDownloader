// Pieces shared by the downloads page and the toolbar panel.
import { formatBytes, formatDuration, formatResolution, railCells } from '../../core/format.mjs';
import { h, icon } from './dom.mjs';

export const RAIL_CELLS = 48;
const TONES = { resolving: 'active', downloading: 'active', assembling: 'active', exporting: 'active', completed: 'good', waiting: 'attention', failed: 'bad',
  ready: 'active', 'needs-playback': 'attention', ambiguous: 'attention', unsupported: 'bad', ok: 'good', warn: 'attention', fail: 'bad' };
export const toneOf = (state) => TONES[state] ?? 'idle';

export const status = (glyph, word, tone = toneOf(glyph)) => h('span', { class: 'status', data: { tone } }, icon(glyph), h('span', {}, word));

export const button = (label, { kind = '', action, disabled = false, id, on } = {}) =>
  h('button', { type: 'button', class: `btn ${kind}`.trim(), id, disabled, data: action ? { action } : null, on: on ? { click: on } : null }, label);

/** Fraction of the media that is on disk, from parts when known, else from bytes. */
export function fractionOf(progress) {
  if (progress?.units?.total) return progress.units.done.length / progress.units.total;
  if (progress?.bytes?.total) return Math.min(1, progress.bytes.done / progress.bytes.total);
  return null;
}

export function rail(progress, { tone, busy, label }) {
  const cells = progress?.units ? railCells(progress.units, RAIL_CELLS) : railCells({ fraction: fractionOf(progress) }, RAIL_CELLS);
  const edge = cells.findIndex((value) => value < 1);
  return h('div', { class: 'rail', role: 'img', 'aria-label': label, data: { tone, busy: busy ? 'true' : null } }, cells.map((value, index) => {
    const cell = h('i', { data: index === edge ? { edge: '' } : null });
    cell.style.setProperty('--v', String(Math.round(value * 100) / 100));
    return cell;
  }));
}

/** Resolution, frame rate, format and length. A value the page reported itself is marked as such. */
export function facts(details, t) {
  if (!details) return null;
  const value = (field) => details[field]?.value ?? null;
  const item = (text, field) => text && h('span', { class: 'num', title: t(`detail.from.${details[field].from}`), data: details[field].from === 'element' ? { from: 'element' } : null }, text);
  const items = [
    item(formatResolution({ width: value('width'), height: value('height') }), 'height'),
    item(value('frameRate') && t('detail.fps', { n: Math.round(value('frameRate') * 100) / 100 }), 'frameRate'),
    item(value('container') && String(value('container')).toUpperCase(), 'container'),
    item(formatDuration(value('duration')), 'duration'),
  ].filter(Boolean);
  return items.length ? h('span', { class: 'facts' }, items) : null;
}

export function estimateText(estimate, t) {
  if (!estimate) return null;
  if (estimate.low && estimate.high) return t('detail.estimateRange', { low: formatBytes(estimate.low), high: formatBytes(estimate.high) });
  return estimate.bytes ? t('detail.estimate', { size: formatBytes(estimate.bytes) }) : null;
}
