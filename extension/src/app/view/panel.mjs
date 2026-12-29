// The toolbar panel: what can be downloaded from the page in front of you.
import { formatBytes, formatDuration } from '../../core/format.mjs';
import { hasString, translator } from '../strings.mjs';
import { applyChrome, h, mount } from './dom.mjs';
import { button, estimateText, facts, status } from './parts.mjs';

function sourceChoice(video, t, act) {
  if (!video.sources) return null;
  return h('fieldset', { class: 'video-sources' },
    h('legend', {}, t('panel.chooseSource')),
    video.sources.map((source) => h('label', { class: 'choice' },
      h('input', { type: 'radio', name: `source-${video.id}`, value: source.url, checked: source.url === video.choice, data: { field: `source-${source.url}` },
        on: { change: () => act('choose-source', { id: video.id, url: source.url }) } }),
      h('span', {}, h('span', { class: 'choice-kind' }, t(`panel.kind.${source.kind}`)), h('span', { class: 'num' }, source.label),
        source.duration ? h('span', { class: 'num choice-length' }, formatDuration(source.duration)) : null))));
}

function size(video, t) {
  if (video.pending) return h('span', { class: 'num', data: { estimate: 'pending' } }, t('panel.looking'));
  const { estimate } = video;
  const data = estimate ? { estimate: 'known', from: estimate.from, bytes: estimate.bytes, low: estimate.low ?? '', high: estimate.high ?? '' } : { estimate: 'unknown' };
  return h('span', { class: 'num', title: estimate ? t(`detail.from.${estimate.from}`) : null, data }, estimateText(estimate, t) ?? `${t('detail.size')}: ${t('detail.unknown')}`);
}

function videoCard(video, model, t, act) {
  const ready = video.state === 'ready';
  const low = video.space && video.space.needed > video.space.available;
  const variants = video.variants ?? [];
  const variant = video.variant ?? variants[0]?.id ?? null;
  let name = video.fileName ?? '';
  const reason = hasString(`reason.${video.reason}`) ? t(`reason.${video.reason}`) : t('reason.unknown');
  const named = ready && !video.pending;
  return h('li', { class: 'pane video', data: { state: video.state, id: video.id, focus: video.focus ? 'true' : null } },
    h('div', { class: 'video-head' }, h('h2', {}, video.title), status(video.state, t(`panel.state.${video.state}`))),
    facts(video.details, t),
    sourceChoice(video, t, act),
    named ? h('div', { class: 'video-form' },
      h('label', { class: 'field' }, h('span', {}, t('panel.name')),
        h('input', { class: 'input', type: 'text', value: name, spellcheck: false, data: { field: 'name' }, on: { input: (event) => { name = event.target.value; act('rename', { id: video.id, fileName: name }); } } })),
      variants.length > 1 ? h('label', { class: 'field' }, h('span', {}, t('panel.quality')),
        h('select', { class: 'select', data: { field: 'quality' }, on: { change: (event) => act('choose-variant', { id: video.id, variant: event.target.value }) } },
          variants.map((item) => h('option', { value: item.id, selected: item.id === variant }, item.label ?? `${item.height}p`)))) : null) : null,
    video.state === 'needs-playback' ? h('p', { class: 'video-note' }, t('panel.needsPlayback')) : null,
    video.state === 'unsupported' ? h('p', { class: 'video-note' }, t('fail.unsupported', { reason })) : null,
    low ? h('p', { class: 'video-note', data: { tone: 'attention' } }, t('panel.space.low', { needed: formatBytes(video.space.needed), available: formatBytes(video.space.available) })) : null,
    ready ? h('div', { class: 'video-foot' },
      size(video, t),
      button(video.queued ? t('action.added') : t('action.download'), { kind: 'primary', action: 'download', disabled: !!video.queued || video.pending || model.canQueue === false,
        on: () => act('download', { id: video.id, fileName: name, variant }) })) : null);
}

/**
 * model: { mode, locale, host, restricted, watching: 'off'|'site'|'all', videos, canQueue, settled }.
 * canQueue false: downloads cannot be started yet, so the button is shown but not offered.
 */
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
        // Unfinished downloads and no downloads page to run them: said here, where the user is looking.
        model.stalled > 0 ? h('div', { class: 'pane notice', role: 'status', data: { notice: 'stalled' } },
          h('p', {}, t('panel.stalled', { n: model.stalled })),
          button(t('panel.stalled.action'), { action: 'continue', on: () => on('continue', {}) })) : null,
        h('div', { class: 'pane site' },
          h('p', {}, t(watching ? 'panel.site.on' : 'panel.site.off', { host: model.host }), watching ? null : h('small', {}, t('panel.site.help'))),
          watching ? button(t('panel.site.disable'), { kind: 'quiet', action: 'unwatch', on: () => on('unwatch', { host: model.host }) })
            : button(t('panel.site.enable'), { action: 'watch', on: () => on('watch', { host: model.host }) })),
        n ? [h('p', { class: 'panel-count' }, n === 1 ? t('panel.countOne') : t('panel.count', { n })), h('ul', { class: 'videos' }, model.videos.map((video) => videoCard(video, model, t, on)))]
          : h('div', { class: 'pane empty' }, h('h3', {}, t('panel.none.title')), h('p', {}, t('panel.none.body'))),
      ],
    h('div', { class: 'panel-foot' }, h('span', { class: 'brand' }, t('app.name')), button(t('action.openDownloads'), { kind: 'quiet', id: 'open-app', on: () => on('open-app', {}) })));
  root.dataset.ready = 'true';
  root.dataset.settled = model.settled === false ? 'false' : 'true';
}
