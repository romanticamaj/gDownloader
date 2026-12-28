// The download button drawn on top of a video in a web page. A classic script: it
// runs as a content script, where modules are not available. Everything lives in a
// closed shadow root under one custom-named host, so page styles cannot restyle it
// and it adds nothing to the page's own layout.
(() => {
  const root = globalThis.__gdl ?? (globalThis.__gdl = {});
  if (root.overlay) return;

  const MIN_WIDTH = 200;
  const MIN_HEIGHT = 120;
  const INSET = 10;
  const CSS = `
    :host { all: initial; }
    button { all: initial; position: fixed; top: 0; left: 0; box-sizing: border-box; display: inline-flex; align-items: center; gap: 8px;
      height: 36px; min-width: 36px; padding: 0 10px; border-radius: 999px; cursor: pointer; pointer-events: auto;
      font: 600 13px/1 "Geist", "PingFang TC", "Microsoft JhengHei", system-ui, sans-serif; color: #ECEAF5;
      background: rgba(18, 17, 26, .78); border: 1px solid rgba(167, 155, 255, .55); box-shadow: 0 6px 20px rgba(4, 3, 12, .45);
      -webkit-backdrop-filter: blur(14px) saturate(1.2); backdrop-filter: blur(14px) saturate(1.2);
      transition: background 160ms, border-color 160ms; }
    button:hover, button:focus-visible { background: rgba(43, 40, 64, .92); border-color: #A79BFF; }
    button:focus-visible { outline: 2px solid #A79BFF; outline-offset: 2px; }
    button[disabled] { cursor: default; color: #A9A5BD; border-color: rgba(236, 234, 245, .18); }
    button[hidden] { display: none; }
    svg { width: 16px; height: 16px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round; }
    @media (prefers-reduced-motion: reduce) { button { transition: none; } }
  `;
  const ICONS = { ready: 'M8 2v8M4.5 7L8 10.5L11.5 7M3 13.5h10', queued: 'M3 8.5L6.5 12L13 4.5' };

  let host = null;
  let shadow = null;
  let scheduled = false;
  const items = new Set();

  function place(item) {
    const rect = item.video.getBoundingClientRect();
    const visible = rect.width >= MIN_WIDTH && rect.height >= MIN_HEIGHT && rect.bottom > 0 && rect.right > 0 && rect.top < innerHeight && rect.left < innerWidth;
    item.button.hidden = !visible;
    if (!visible) return;
    const x = Math.round(rect.right - INSET - item.button.offsetWidth);
    const y = Math.round(Math.max(rect.top, 0) + INSET);
    item.button.style.transform = `translate(${x}px, ${y}px)`;
  }

  function schedule() {
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => { scheduled = false; for (const item of items) place(item); });
  }

  const resizes = new ResizeObserver(schedule);

  function ensureHost() {
    if (host) return;
    host = document.createElement('gdl-overlay');
    host.style.cssText = 'all: initial !important; position: fixed !important; top: 0 !important; left: 0 !important; width: 0 !important; height: 0 !important; z-index: 2147483647 !important; pointer-events: none !important;';
    shadow = host.attachShadow({ mode: 'closed' });
    const style = document.createElement('style');
    style.textContent = CSS;
    shadow.append(style);
    document.documentElement.append(host);
    addEventListener('scroll', schedule, { capture: true, passive: true });
    addEventListener('resize', schedule, { passive: true });
  }

  function dropHost() {
    removeEventListener('scroll', schedule, { capture: true });
    removeEventListener('resize', schedule);
    host.remove();
    host = null;
    shadow = null;
  }

  function draw(item, { label, state }) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', ICONS[state] ?? ICONS.ready);
    svg.append(path);
    const word = document.createElement('span');
    word.textContent = label;
    item.button.replaceChildren(svg, word);
    item.button.disabled = state !== 'ready';
    item.button.dataset.state = state;
  }

  root.overlay = {
    /** Draw a button on `video`. Returns `update({label, state})` and `remove()`. */
    attach(video, { label, state = 'ready', onActivate }) {
      ensureHost();
      const button = document.createElement('button');
      button.type = 'button';
      const item = { video, button };
      button.addEventListener('click', (event) => { event.stopPropagation(); onActivate?.(); });
      draw(item, { label, state });
      shadow.append(button);
      items.add(item);
      resizes.observe(video);
      place(item);
      return {
        update(next) { draw(item, next); place(item); },
        remove() {
          items.delete(item);
          resizes.unobserve(video);
          button.remove();
          if (!items.size && host) dropHost();
        },
      };
    },
  };
})();
