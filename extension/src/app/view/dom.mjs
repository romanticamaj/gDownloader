// Small DOM helpers. Text always goes in as text nodes: titles, hosts and file
// names come from web pages and are never parsed as markup.

export function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'data') Object.assign(el.dataset, value);
    else if (key === 'on') for (const [type, handler] of Object.entries(value)) el.addEventListener(type, handler);
    else if (key in el && key !== 'list') el[key] = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  el.append(...flat(children));
  return el;
}

const flat = (children) => children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false);

/** Replace everything inside `root`. Accepts the same nested lists as `h`. */
export const mount = (root, ...children) => root.replaceChildren(...flat(children));

// --- keeping the keyboard's place across a redraw -------------------------------------------
// A redraw replaces every element, and with it the one that had the focus. The focus is then put on
// the element that stands for the same thing: the same control of the same download; if that control
// is gone (Pause became Continue), another control of that download; if the download left the list,
// the list's region. Nothing is focused that was not focused before.

const FOCUSABLE = 'button, a[href], input, select, textarea';
const signature = (el) => [el.tagName, el.dataset.action ?? '', el.dataset.field ?? '', el.getAttribute('name') ?? '', el.type === 'radio' ? el.value : '', el.getAttribute('href') ?? '',
  el.tagName === 'BUTTON' && !el.dataset.action ? el.textContent : ''].join('|');
const rowOf = (el) => el.closest('li.job');
const alike = (scope, sign, inRow) => [...scope.querySelectorAll(FOCUSABLE)].filter((el) => signature(el) === sign && (inRow || !rowOf(el)));

export function keepFocus(doc, root, draw) {
  const was = doc.activeElement;
  const held = was && was !== doc.body && root.contains(was);
  const row = held ? rowOf(was) : null;
  const mark = held && { region: was.id === 'view', row: row?.dataset.id ?? null, sign: signature(was), nth: alike(row ?? root, signature(was), !!row).indexOf(was),
    text: was.matches('input[type="text"]') ? { value: was.value, drawn: was.defaultValue, start: was.selectionStart, end: was.selectionEnd } : null };
  draw();
  // What a text field was drawn with, to tell later whether someone has typed in it since.
  for (const input of root.querySelectorAll('input[type="text"]')) input.defaultValue = input.value;
  if (!mark) return;
  const region = doc.getElementById('view');
  let target = region;
  if (!mark.region) {
    const scope = mark.row === null ? root : [...root.querySelectorAll('li.job')].find((item) => item.dataset.id === mark.row);
    if (scope) {
      const same = alike(scope, mark.sign, mark.row !== null)[Math.max(0, mark.nth)];
      target = (same && !same.disabled ? same : null) ?? (mark.row !== null ? [...scope.querySelectorAll(FOCUSABLE)].find((el) => !el.disabled) : null) ?? region;
    }
  }
  if (!target) return;
  // Words typed but not yet taken up are carried over, unless the redraw brought a new value of its own.
  if (mark.text && target.matches('input[type="text"]') && target.value === mark.text.drawn) { target.value = mark.text.value; target.setSelectionRange(mark.text.start, mark.text.end); }
  target.focus({ preventScroll: true });
}

const PATHS = {
  queued: 'M8 2.5a5.5 5.5 0 1 0 0 11a5.5 5.5 0 0 0 0-11M8 5v3l2 1.5',
  resolving: 'M7 2.5a4.5 4.5 0 1 0 0 9a4.5 4.5 0 0 0 0-9M10.5 10.5L14 14',
  downloading: 'M8 2v8M4.5 7L8 10.5L11.5 7M3 13.5h10',
  assembling: 'M3 5.5h9M9.5 3L12 5.5L9.5 8M13 10.5H4M6.5 8L4 10.5L6.5 13',
  exporting: 'M8 2v7M5 6.5L8 9.5L11 6.5M2.5 10v3.5h11V10',
  completed: 'M3 8.5L6.5 12L13 4.5',
  paused: 'M5.5 3.5v9M10.5 3.5v9',
  waiting: 'M8 2.5a5.5 5.5 0 1 0 0 11a5.5 5.5 0 0 0 0-11M8 5v3.5M8 11v.1',
  failed: 'M4 4l8 8M12 4l-8 8',
  canceled: 'M8 2.5a5.5 5.5 0 1 0 0 11a5.5 5.5 0 0 0 0-11M4.2 11.8l7.6-7.6',
  ready: 'M8 2v8M4.5 7L8 10.5L11.5 7M3 13.5h10',
  play: 'M5 3.5v9l7.5-4.5z',
  ok: 'M3 8.5L6.5 12L13 4.5',
  warn: 'M8 2.5L14 13H2zM8 6.5v3M8 11.3v.1',
  pending: 'M4 8h.1M8 8h.1M12 8h.1',
  'needs-playback': 'M5 3.5v9l7.5-4.5z',
  ambiguous: 'M8 2.5L14 13H2zM8 6.5v3M8 11.3v.1',
  unsupported: 'M8 2.5a5.5 5.5 0 1 0 0 11a5.5 5.5 0 0 0 0-11M4.2 11.8l7.6-7.6',
  fail: 'M4 4l8 8M12 4l-8 8',
};

export function icon(name) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 16 16');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', PATHS[name] ?? PATHS.pending);
  svg.append(path);
  return svg;
}

/** Theme and language live on the root element; everything else reads them from there. */
export function applyChrome(doc, { mode, locale }) {
  doc.documentElement.dataset.mode = mode;
  doc.documentElement.lang = locale;
}
