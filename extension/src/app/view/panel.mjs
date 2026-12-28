// The toolbar panel: what can be downloaded from the page in front of you.
import { formatBytes } from '../../core/format.mjs';
import { translator } from '../strings.mjs';
import { applyChrome, h, mount } from './dom.mjs';
import { button, estimateText, facts, status } from './parts.mjs';

function videoCard(video, t, act) {
  const ready = video.state === 'ready';
  const estimate = estimateText(video.estimate, t);
  const low = video.space && video.space.needed > video.space.available;
  const variants = video.variants ?? [];
  let name = video.fileName ?? '';
  let variant = video.variant ?? variants[0]?.id ?? null;
  return h('li', { class: 'pane video', data: { state: video.state, id: video.id } },
    h('div', { class: 'video-head' }, h('h2', {}, video.title), status(video.state, t(`panel.state.${video.state}`))),
    facts(video.details, t),
    ready ? h('div', { class: 'video-form' },
      h('label', { class: 'field' }, h('span', {}, t('panel.name')), h('input', { class: 'input', type: 'text', value: name, spellcheck: false, on: { input: (event) => { name = event.target.value; } } })),
      variants.length > 1 ? h('label', { class: 'field' }, h('span', {}, t('panel.quality')),
        h('select', { class: 'select', on: { change: (event) => { variant = event.target.value; act('choose-variant', { id: video.id, variant }); } } },
          variants.map((item) => h('option', { value: item.id, selected: item.id === variant }, item.label ?? `${item.height}p`)))) : null) : null,
    video.state === 'needs-playback' ? h('p', { class: 'video-note' }, t('panel.needsPlayback')) : null,
    video.state === 'unsupported' ? h('p', { class: 'video-note' }, t('fail.unsupported', { reason: t(`reason.${video.reason}`) })) : null,
    low ? h('p', { class: 'video-note', data: { tone: 'attention' } }, t('panel.space.low', { needed: formatBytes(video.space.needed), available: formatBytes(video.space.available) })) : null,
    ready ? h('div', { class: 'video-foot' },
      h('span', { class: 'num', title: video.estimate ? t(`detail.from.${video.estimate.from}`) : null }, estimate ?? `${t('detail.size')}: ${t('detail.unknown')}`),
      button(video.queued ? t('action.added') : t('action.download'), { kind: 'primary', action: 'download', disabled: !!video.queued, on: () => act('download', { id: video.id, fileName: name, variant }) })) : null);
}

/** model: { mode, locale, host, restricted, watching: 'off'|'site'|'all', videos } */
export function renderPanel(doc, model, on = () => {}) {
  const t = translator(model.locale);
  applyChrome(doc, model);
  const root = doc.getElementById('panel');
  root.className = 'panel-root';
  const watching = model.watching !== 'off';
  const n = model.videos.length;
  mount(root,
    model.restricted
      ? h('div', { class: 'pane empty' }, h('h3', {}, t('panel.restricted.title')), h('p', {}, t('panel.restricted.body')))
      : [
        h('div', { class: 'pane site' },
          h('p', {}, t(watching ? 'panel.site.on' : 'panel.site.off', { host: model.host }), watching ? null : h('small', {}, t('panel.site.help'))),
          watching ? button(t('panel.site.disable'), { kind: 'quiet', action: 'unwatch', on: () => on('unwatch', { host: model.host }) })
            : button(t('panel.site.enable'), { action: 'watch', on: () => on('watch', { host: model.host }) })),
        n ? [h('p', { class: 'panel-count' }, n === 1 ? t('panel.countOne') : t('panel.count', { n })), h('ul', { class: 'videos' }, model.videos.map((video) => videoCard(video, t, on)))]
          : h('div', { class: 'pane empty' }, h('h3', {}, t('panel.none.title')), h('p', {}, t('panel.none.body'))),
      ],
    h('div', { class: 'panel-foot' }, h('span', { class: 'brand' }, t('app.name')), button(t('action.openDownloads'), { kind: 'quiet', id: 'open-app', on: () => on('open-app', {}) })));
  root.dataset.ready = 'true';
}
