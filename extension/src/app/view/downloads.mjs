// The downloads page: queue, history, settings and Doctor. Rendering is a pure
// function of the model; user actions leave through one `on(action, detail)` callback.
import { formatBytes, formatDuration, formatRate } from '../../core/format.mjs';
import { LOCALES, hasString, translator } from '../strings.mjs';
import { applyChrome, h, mount } from './dom.mjs';
import { button, facts, fractionOf, rail, status, toneOf } from './parts.mjs';

const ROUTES = ['queue', 'history', 'settings', 'doctor'];
const FINISHED = ['completed', 'canceled'];
const BUSY = ['resolving', 'downloading', 'assembling', 'exporting'];
const DOCTOR_CHECKS = ['d1', 'd2', 'd3', 'd4', 'd5', 'd6', 'd7'];
const RESTART = ['content-changed', 'layout-changed', 'no-range'];

// The size estimated before the download was asked for, for as long as the true total is not known.
function sizeText(job, done, t) {
  const guess = job.estimate;
  if (!guess || done > guess.high) return t('progress.bytesUnknown', { done: formatBytes(done) });
  return guess.low === guess.high ? t('progress.bytesAbout', { done: formatBytes(done), size: formatBytes(guess.bytes) })
    : t('progress.bytesRange', { done: formatBytes(done), low: formatBytes(guess.low), high: formatBytes(guess.high) });
}

function progressText(job, progress, t) {
  // Not begun: only what was estimated beforehand can be said, and it is said as an estimate.
  if (!progress) {
    const guess = job.estimate;
    if (!guess) return [];
    return [guess.low === guess.high ? t('detail.estimate', { size: formatBytes(guess.bytes) }) : t('progress.sizeRange', { low: formatBytes(guess.low), high: formatBytes(guess.high) })];
  }
  const { units, bytes, rate, etaSeconds, kept } = progress;
  // While the file is being rewrapped the parts are all there; what moves is the conversion.
  if (job.state === 'assembling') return typeof progress.convert === 'number' ? [t('progress.convert', { percent: Math.round(progress.convert * 100) })] : [];
  return [
    units && t('progress.segments', { done: units.done.length, total: units.total }),
    bytes && (bytes.total ? t('progress.bytes', { done: formatBytes(bytes.done), total: formatBytes(bytes.total) }) : sizeText(job, bytes.done, t)),
    rate && (etaSeconds ? t('progress.rate', { rate: formatRate(rate), eta: formatDuration(etaSeconds) }) : t('progress.rateOnly', { rate: formatRate(rate) })),
    kept ? t('progress.kept', { n: kept }) : null,
  ].filter(Boolean);
}

function failureText(job, t) {
  if (job.reason === 'unsupported') return t('fail.unsupported', { reason: hasString(`reason.${job.detail}`) ? t(`reason.${job.detail}`) : String(job.detail ?? '') });
  const exact = `fail.${job.reason}.${job.detail}`;
  if (typeof job.detail === 'string' && /^[a-z-]+$/.test(job.detail) && hasString(exact)) return t(exact);
  return hasString(`fail.${job.reason}`) ? t(`fail.${job.reason}`, { detail: job.detail ?? '' }) : t('state.failed');
}

// What a waiting job says and offers: the words for exactly what is missing when there are some, else those for its kind.
function waitText(job, suffix, t) {
  const exact = `wait.${job.reason}.${job.detail}${suffix}`;
  return typeof job.detail === 'string' && /^[a-z-]+$/.test(job.detail) && hasString(exact) ? t(exact) : t(`wait.${job.reason}${suffix}`);
}

function actionsFor(job, t, act) {
  const b = (label, action, kind = 'quiet') => button(t(label), { kind, action, on: () => act(action, { id: job.id }) });
  const move = (label, action, atEnd) => button(t(label), { kind: 'quiet', action, disabled: atEnd !== false, on: () => act(action, { id: job.id }) });
  switch (job.state) {
    case 'paused': return [b('action.resume', 'resume', ''), b('action.cancel', 'cancel')];
    // Another video where this one was: the saved parts stay, and starting over from the page as it is now is the user's choice.
    case 'waiting': return [job.reason === 'source' && job.detail === 'not-same-video' ? b('action.restart', 'restart') : null, b('action.cancel', 'cancel')];
    case 'failed': return [job.reason === 'unsupported' ? null : RESTART.includes(job.reason) ? b('action.restart', 'restart', '') : b('action.retry', 'retry', ''), b('action.remove', 'remove')];
    // Chrome can show a file it saved itself, while it is still there; a folder the user chose is only known here by name.
    case 'completed': return [job.receipt?.backend === 'downloads' && job.file !== 'missing' ? b('action.reveal', 'reveal', '') : null, b('action.openPage', 'open-page'), b('action.remove', 'remove')];
    // A place in the line can be traded with a neighbour.
    case 'queued': return [move('action.moveUp', 'move-up', job.line?.first), move('action.moveDown', 'move-down', job.line?.last), b('action.pause', 'pause'), b('action.cancel', 'cancel')];
    case 'canceled': return [b('action.remove', 'remove')];
    default: return [b('action.pause', 'pause'), b('action.cancel', 'cancel')];
  }
}

// The two pieces of a row that change while a download runs. They are drawn apart from the rest so that they
// can be replaced on their own: the buttons beside them stay the same elements under the pointer and the focus.
function railFor(job, progress, t) {
  const converting = job.state === 'assembling' && typeof progress?.convert === 'number';
  const shown = converting ? { bytes: { done: progress.convert, total: 1 } } : progress;
  const percent = Math.round((fractionOf(shown) ?? 0) * 100);
  return rail(shown, { tone: toneOf(job.state), busy: BUSY.includes(job.state), label: t(converting ? 'rail.converting' : 'rail.label', { percent }) });
}
const progressSpans = (job, progress, t) => progressText(job, progress, t).map((text, index) => h('span', { class: index === 0 ? 'num push' : 'num', data: { progress: '' } }, text));

/** One change of state as a sentence for a screen reader: the title, the state in words, and the reason when it stopped. */
export function announceText(job, locale) {
  const t = translator(locale);
  const container = String(job.details?.container?.value ?? 'mp4').toUpperCase();
  const why = job.state === 'waiting' ? waitText(job, '', t) : job.state === 'failed' ? failureText(job, t) : null;
  return `${job.title}: ${t(`state.${job.state}`, { container })}${why ? `. ${why}` : ''}`;
}

/** Redraw only the progress of one row already on the page. Returns false when the row is not there. */
export function patchProgress(doc, job, progress, locale) {
  const row = [...doc.querySelectorAll('li.job')].find((node) => node.dataset.id === job.id);
  const line = row?.querySelector('.job-line');
  if (!row || !line || FINISHED.includes(job.state) || row.dataset.state !== job.state) return false;
  const t = translator(locale);
  row.querySelector('.rail')?.replaceWith(railFor(job, progress, t));
  for (const old of line.querySelectorAll('[data-progress]')) old.remove();
  line.append(...progressSpans(job, progress, t));
  return true;
}

function jobRow(job, progress, t, act, locale) {
  const container = String(job.details?.container?.value ?? 'mp4').toUpperCase();
  const done = FINISHED.includes(job.state);
  const note = job.state === 'waiting'
    ? h('div', { class: 'job-note', data: { tone: 'attention' } },
        h('p', {}, waitText(job, '', t), job.reason === 'source' && job.detail !== 'nothing-saved' ? h('small', {}, t('wait.source.help')) : null),
        button(waitText(job, '.action', t), { kind: 'primary', action: 'resolve-wait', on: () => act('resolve-wait', { id: job.id, reason: job.reason }) }))
    : job.state === 'failed' ? h('div', { class: 'job-note', data: { tone: 'bad' } }, h('p', {}, failureText(job, t))) : null;
  const gone = job.state === 'completed' && job.file === 'missing';
  let host = null;
  try { host = /^https?:$/.test(new URL(job.pageUrl).protocol) ? new URL(job.pageUrl).host : null; } catch { /* no usable address */ }
  return h('li', { class: 'job', data: { state: job.state, id: job.id, file: job.file ?? null } },
    h('h3', { class: 'job-title' }, job.title),
    h('div', { class: 'job-actions' }, actionsFor(job, t, act)),
    done ? null : railFor(job, progress, t),
    h('div', { class: 'job-line' },
      // A file moved afterwards is a finished download whose file is elsewhere, not a failure.
      gone ? status('canceled', t('state.moved'), 'idle') : status(job.state, t(`state.${job.state}`, { container })),
      facts(job.details, t),
      done
        ? [job.receipt?.bytes ? h('span', { class: 'num' }, formatBytes(job.receipt.bytes)) : null,
           job.finishedAt ? h('span', { class: 'num push' }, new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(job.finishedAt)) : null]
        : progressSpans(job, progress, t)),
    job.receipt?.label ? h('p', { class: 'job-line path' }, job.receipt.label) : null,
    gone ? h('p', { class: 'job-line path' }, t('history.missing')) : null,
    // Where an unfinished download comes from and where it will be saved.
    done ? null : h('p', { class: 'job-line path' },
      host ? button(host, { kind: 'quiet', action: 'open-page', on: () => act('open-page', { id: job.id }) }) : null,
      job.destinationLabel ? h('span', { class: 'job-dest' }, t('job.destination', { place: job.destinationLabel })) : null),
    note);
}

const empty = (title, body) => h('div', { class: 'empty' }, h('h3', {}, title), h('p', {}, body));

function queueView(model, t, act, locale) {
  const jobs = model.jobs.filter((job) => !FINISHED.includes(job.state));
  const count = (states) => jobs.filter((job) => states.includes(job.state)).length;
  const queued = jobs.filter((job) => job.state === 'queued');
  const inLine = (job) => (job.state === 'queued' ? { ...job, line: { first: queued[0] === job, last: queued.at(-1) === job } } : job);
  return [
    h('div', { class: 'view-head' }, h('h2', {}, t('queue.title')),
      jobs.length ? h('p', {}, t('queue.summary', { active: count(BUSY), waiting: count(['waiting']), queued: count(['queued']) })) : null),
    jobs.length ? h('ul', { class: 'jobs' }, jobs.map((job) => jobRow(inLine(job), model.progress?.[job.id], t, act, locale))) : empty(t('queue.empty.title'), t('queue.empty.body')),
  ];
}

function historyView(model, t, act, locale) {
  const jobs = model.jobs.filter((job) => FINISHED.includes(job.state));
  return [
    h('div', { class: 'view-head' }, h('h2', {}, t('history.title')), jobs.length ? button(t('history.clear'), { kind: 'quiet', action: 'clear-history', on: () => act('clear-history', {}) }) : null),
    jobs.length ? h('ul', { class: 'jobs' }, jobs.map((job) => jobRow(job, null, t, act, locale))) : empty(t('history.empty.title'), t('history.empty.body')),
  ];
}

function settingsView(model, t, act) {
  const s = model.settings ?? {};
  const off = !s.editable;
  const set = (key) => (event) => act('set', { key, value: event.target.type === 'checkbox' ? event.target.checked : event.target.value });
  const fixed = !s.destinationEditable;
  const radio = (value, label) => h('label', { class: 'radio' }, h('input', { type: 'radio', name: 'destination', value, checked: s.destination === value, disabled: fixed, on: { change: set('destination') } }), h('span', {}, label));
  // A folder dropped on this group is taken like one chosen in the picker.
  const drop = { dragover: (event) => event.preventDefault(), drop: (event) => {
    event.preventDefault();
    const item = [...(event.dataTransfer?.items ?? [])].find((entry) => entry.kind === 'file');
    item?.getAsFileSystemHandle?.().then((handle) => act('drop-folder', { handle }), () => {});
  } };
  return [
    h('div', { class: 'view-head' }, h('h2', {}, t('settings.title'))),
    h('div', { class: 'settings' },
      h('fieldset', { class: 'group', data: { drop: fixed ? null : 'folder' }, on: fixed ? {} : drop }, h('legend', {}, t('settings.destination')),
        radio('downloads', t('settings.destination.downloads')),
        h('label', { class: 'field' }, h('span', {}, t('settings.destination.subfolder')), h('input', { class: 'input', type: 'text', value: s.subfolder ?? '', disabled: fixed, spellcheck: false, data: { field: 'subfolder' }, on: { change: set('subfolder') } })),
        s.destinationNote ? h('p', { class: 'video-note', role: 'status', data: { tone: 'attention', note: 'destination' } }, t('settings.destination.badSubfolder')) : null,
        radio('folder', t('settings.destination.folder')),
        h('div', { class: 'inline' }, button(t('settings.destination.choose'), { action: 'choose-folder', disabled: fixed, on: () => act('choose-folder', {}) }),
          h('span', { class: 'path', data: { folder: 'name' } }, s.folderLabel ?? t('settings.destination.none'))),
        s.folderLabel && s.folderAccess !== 'granted'
          ? h('div', { class: 'inline' }, button(t('settings.destination.allow'), { action: 'grant-folder', on: () => act('grant-folder', {}) }), h('span', { class: 'path' }, t('settings.destination.needsAccess')))
          : null,
        fixed ? null : h('p', { class: 'path' }, t('settings.destination.drop'))),
      h('div', { class: 'group' },
        h('label', { class: 'field' }, h('span', {}, t('settings.quality')),
          h('select', { class: 'select', disabled: off, on: { change: set('maxHeight') } },
            h('option', { value: '', selected: !s.maxHeight }, t('settings.quality.best')),
            (s.heights ?? []).map((height) => h('option', { value: String(height), selected: s.maxHeight === height }, t('settings.quality.limit', { height }))))),
        h('label', { class: 'field' }, h('span', {}, t('settings.parallel')),
          h('select', { class: 'select', disabled: off, on: { change: set('parallel') } }, [1, 2, 3].map((n) => h('option', { value: String(n), selected: (s.parallel ?? 2) === n }, String(n))))),
        h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: !!s.notify, disabled: off, on: { change: set('notify') } }), h('span', {}, t('settings.notify')))),
      h('div', { class: 'group' }, h('h3', {}, t('settings.sites')),
        s.allSites
          ? h('ul', { class: 'sites' }, h('li', {}, h('span', {}, t('settings.sites.all')), button(t('panel.site.disable'), { kind: 'quiet', action: 'unwatch-all', on: () => act('unwatch-all', {}) })))
          : null,
        (s.sites ?? []).length
          ? h('ul', { class: 'sites' }, s.sites.map((host) => h('li', {}, h('span', {}, host), button(t('panel.site.disable'), { kind: 'quiet', action: 'unwatch', on: () => act('unwatch', { host }) }))))
          : s.allSites ? null : h('p', { class: 'path' }, t('settings.sites.none')),
        s.sitesNote ? h('p', { class: 'video-note', role: 'status', data: { tone: 'attention' } }, t(`settings.sites.${s.sitesNote}`)) : null,
        s.allSites ? null : h('div', { class: 'inline' }, button(t('panel.site.enableAll'), { action: 'watch-all', on: () => act('watch-all', {}) }), h('span', { class: 'path' }, t('settings.sites.allHelp')))),
      h('div', { class: 'group' }, h('h3', {}, t('settings.storage')),
        h('div', { class: 'inline' }, h('span', { class: 'num' }, formatBytes(s.storageBytes) ?? t('detail.unknown')),
          button(t('settings.storage.clear'), { action: 'clear-storage', disabled: off, on: () => act('clear-storage', {}) })))),
  ];
}

function doctorView(model, t, act) {
  const doctor = model.doctor ?? {};
  const checks = doctor.checks ?? DOCTOR_CHECKS.map((id) => ({ id, result: 'pending', detail: null }));
  // Sizes are stated in the reader's units; everything else goes into the sentence as it is.
  const words = (detail) => t(detail.key, Object.fromEntries(Object.entries(detail.values ?? {}).map(([name, value]) => [name, name === 'free' ? formatBytes(value) : value])));
  return [
    h('div', { class: 'view-head' }, h('h2', {}, t('doctor.title')), h('p', {}, t('doctor.intro')),
      button(t('doctor.run'), { kind: 'primary', action: 'run-doctor', disabled: !doctor.runnable, on: () => act('run-doctor', {}) })),
    h('ul', { class: 'checks' }, checks.map((check) => h('li', { data: { result: check.result, check: check.id } },
      h('strong', {}, t(`doctor.${check.id}`)),
      check.result === 'running' ? status('resolving', t('doctor.running'), 'active') : status(check.result, t(`doctor.${check.result}`)),
      check.detail ? h('p', {}, words(check.detail)) : null,
      check.action && doctor.runnable ? button(t(`doctor.action.${check.action}`), { action: 'doctor-action', on: () => act('doctor-action', { check: check.id, action: check.action }) }) : null))),
  ];
}

/**
 * model: { route, mode, locale, jobs, progress, settings?, doctor? }
 * on(action, detail): every user intent, including 'navigate', 'set-mode' and 'set-locale'.
 */
export function renderApp(doc, model, on = () => {}) {
  const t = translator(model.locale);
  const route = ROUTES.includes(model.route) ? model.route : 'queue';
  applyChrome(doc, model);
  doc.title = `${t(`nav.${route}`)} · ${t('app.name')}`;
  const waiting = model.jobs.filter((job) => job.state === 'waiting').length;
  const seg = (label, values, current, action, name) => h('div', { class: 'seg', role: 'group', 'aria-label': label },
    values.map((value) => h('button', { type: 'button', 'aria-pressed': String(value === current), on: { click: () => on(action, { value }) } }, name(value))));
  const view = { queue: queueView, history: historyView, settings: settingsView, doctor: doctorView }[route](model, t, on, model.locale);
  const root = doc.getElementById('app');
  root.className = 'app';
  mount(root,
    h('header', { class: 'pane bar' },
      h('h1', { class: 'brand' }, h('img', { src: 'icons/icon.svg', alt: '' }), t('app.name')),
      h('nav', { class: 'nav', 'aria-label': t('nav.label') }, ROUTES.map((name) => h('a', { href: `#${name}`, 'aria-current': name === route ? 'page' : null, on: { click: () => on('navigate', { route: name }) } },
        t(`nav.${name}`), name === 'queue' && waiting ? h('span', { class: 'count' }, String(waiting)) : null))),
      h('div', { class: 'tools' },
        seg(t('header.language'), LOCALES, model.locale, 'set-locale', (value) => t(`lang.${value}`)),
        seg(t('header.theme'), ['system', 'dark', 'light'], model.modePreference ?? model.mode, 'set-mode', (value) => t(`theme.${value}`)))),
    h('main', { class: 'pane view', id: 'view', tabIndex: -1 }, view),
    route === 'queue' ? h('p', { class: 'foot' }, t('app.keepOpen')) : null);
  root.dataset.ready = 'true';
}
