// View models for the design gallery: every state each surface can show.
// Plain data only, so the same objects drive screenshots and assertions.

const d = (values, from = 'manifest') => Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value, from }]));
const range = (from, to) => Array.from({ length: to - from }, (_, index) => from + index);
const job = (id, title, state, extra = {}) => ({ id, title, state, phase: 'downloading', pageUrl: 'https://learn.example/course/lesson-3', reason: null, detail: null, receipt: null, destinationLabel: 'Downloads/gDownloader',
  finishedAt: null, details: d({ container: 'mp4', width: 1920, height: 1080, frameRate: 30, duration: 14341, bytes: 1591000384 }), ...extra });

export const HOSTILE_TITLE = '<img src=x onerror=alert(1)> Lesson & "notes"';

export const queue = {
  jobs: [
    job('a', 'Lesson 3: Building the resume engine, part one of the storage series', 'downloading'),
    job('b', '期中複習 第 4 堂：串流與分段', 'waiting', { reason: 'source' }),
    job('c', 'Conference keynote 2026', 'assembling', { phase: 'assembling' }),
    job('d', 'Interview, full recording', 'paused', { details: d({ container: 'mp4', height: 720, duration: 3725 }) }),
    job('e', 'Workshop recording', 'queued', { details: d({ container: 'mp4' }, 'element'), estimate: { bytes: 640000000, low: 560000000, high: 720000000 } }),
    job('f', 'Trailer', 'failed', { reason: 'content-changed' }),
    job('g', 'Members stream', 'failed', { reason: 'unsupported', detail: 'protected' }),
    job('h', HOSTILE_TITLE, 'resolving', { phase: 'resolving', details: null }),
    job('i', 'Quarterly review', 'waiting', { reason: 'quota' }),
    job('j', 'Product demo', 'exporting', { phase: 'exporting' }),
  ],
  progress: {
    a: { units: { total: 1196, done: [...range(0, 410), ...range(520, 549)] }, bytes: { done: 583008256, total: 1591000384 }, rate: 2621440, etaSeconds: 385, kept: 410 },
    b: { units: { total: 600, done: range(0, 232) }, bytes: { done: 310000000, total: null }, rate: null, etaSeconds: null, kept: 0 },
    c: { units: { total: 300, done: range(0, 300) }, bytes: { done: 801000000, total: 801000000 }, rate: null, etaSeconds: null, kept: 0, convert: 0.62 },
    d: { units: null, bytes: { done: 120000000, total: 325058560 }, rate: null, etaSeconds: null, kept: 0 },
    f: { units: { total: 90, done: range(0, 31) }, bytes: { done: 20000000, total: null }, rate: null, etaSeconds: null, kept: 0 },
    i: { units: { total: 800, done: range(0, 640) }, bytes: { done: 900000000, total: 1120000000 }, rate: null, etaSeconds: null, kept: 0 },
    j: { units: { total: 40, done: range(0, 40) }, bytes: { done: 52000000, total: 52000000 }, rate: null, etaSeconds: null, kept: 0 },
  },
};

export const history = {
  jobs: [
    job('k', 'Lesson 2: Planning the download', 'completed', { finishedAt: Date.UTC(2026, 11, 28, 9, 30), receipt: { backend: 'downloads', label: 'Downloads/gDownloader/Lesson 2 - Planning the download.mp4', bytes: 1204000000 } }),
    job('m', 'Recorded webinar', 'completed', { file: 'missing', finishedAt: Date.UTC(2026, 11, 27, 18, 40), receipt: { backend: 'downloads', label: 'Downloads/gDownloader/Recorded webinar.mp4', bytes: 412000000 } }),
    job('l', '期中複習 第 3 堂', 'completed', { finishedAt: Date.UTC(2026, 11, 27, 14, 5), receipt: { backend: 'directory', label: 'Courses/期中複習 第 3 堂.mp4', bytes: 688000000 } }),
    job('m', 'Old teaser', 'canceled', { finishedAt: Date.UTC(2026, 11, 26, 8, 0) }),
  ],
  progress: {},
};

export const settings = { editable: true, destinationEditable: true, destination: 'downloads', folderLabel: null, subfolder: 'gDownloader', maxHeight: 1080, heights: [2160, 1440, 1080, 720, 480],
  parallel: 2, notify: true, sites: ['learn.example', 'video.example.org'], allSites: false, storageBytes: 912000000 };

export const doctor = { runnable: true, checks: [
  { id: 'd1', result: 'ok', detail: null }, { id: 'd2', result: 'warn', detail: { key: 'doctor.d2.low', values: { free: 1500000000 } } },
  { id: 'd3', result: 'ok', detail: { key: 'doctor.d3.downloads', values: { place: 'Downloads/gDownloader' } } },
  { id: 'd4', result: 'ok', detail: { key: 'doctor.d4.ok', values: { ms: 412 } } }, { id: 'd5', result: 'ok', detail: { key: 'doctor.d5.some', values: { n: 2 } } },
  { id: 'd6', result: 'warn', detail: { key: 'doctor.d6.leftover', values: { n: 3 } }, action: 'clean-leftovers', leftovers: ['a', 'b', 'c'] },
  { id: 'd7', result: 'fail', detail: { key: 'doctor.d7.old', values: { version: 118, needed: 122 } } } ] };
export const doctorRunning = { runnable: false, checks: [
  { id: 'd1', result: 'ok', detail: null }, { id: 'd2', result: 'ok', detail: { key: 'doctor.d2.free', values: { free: 64000000000 } } }, { id: 'd3', result: 'running', detail: null },
  { id: 'd4', result: 'pending', detail: null }, { id: 'd5', result: 'pending', detail: null }, { id: 'd6', result: 'pending', detail: null }, { id: 'd7', result: 'pending', detail: null } ] };

const video = (id, title, state, extra = {}) => ({ id, title, state, reason: null, queued: false, fileName: `${title}.mp4`, space: null,
  details: d({ container: 'mp4', width: 1920, height: 1080, frameRate: 30, duration: 2712 }),
  variants: [{ id: 'v1080', height: 1080 }, { id: 'v720', height: 720 }, { id: 'v480', height: 480 }], variant: 'v1080',
  estimate: { bytes: 842000000, low: null, high: null, from: 'manifest' }, ...extra });

export const panels = {
  list: { host: 'learn.example', watching: 'site', restricted: false, videos: [
    video('1', 'Lesson 3: Building the resume engine', 'ready'),
    video('2', '期中複習 第 4 堂：串流與分段', 'ready', { queued: true, estimate: { bytes: null, low: 610000000, high: 700000000, from: 'probe' } }),
    video('3', 'Sidebar preview', 'needs-playback', { details: null, variants: [], estimate: null }),
    video('4', 'Members stream', 'unsupported', { reason: 'protected', variants: [], estimate: null }),
  ] },
  one: { host: 'video.example.org', watching: 'off', restricted: false, videos: [
    video('1', HOSTILE_TITLE, 'ready', { space: { needed: 842000000, available: 310000000 }, details: d({ container: 'mp4', height: 720, duration: 724 }, 'element'), variants: [], estimate: { bytes: 842000000, low: null, high: null, from: 'header' } }) ] },
  choose: { host: 'learn.example', watching: 'site', restricted: false, canQueue: false, videos: [
    video('1', 'Programme with a pre-roll', 'ambiguous', { details: d({ height: 720, duration: 2712 }, 'element'), variants: [], variant: null, estimate: null, fileName: null, choice: null, sources: [
      { url: 'https://cdn.learn.example/a/very/long/path/to/the/programme/master.m3u8', kind: 'hls', label: 'cdn.learn.example/…/master.m3u8', duration: 2712 },
      { url: 'https://ads.example/pre-roll-with-a-rather-long-file-name-2026.mp4', kind: 'file', label: 'ads.example/pre-roll-with-a-rather-long-file-name-2026.mp4', duration: null }] }),
    video('2', '量測中的影片', 'ready', { pending: true, details: d({ height: 720, duration: 600 }, 'element'), variants: [], variant: null, estimate: null }),
    video('3', 'Unreadable from here', 'unsupported', { reason: 'unreadable', variants: [], estimate: null, details: null }),
  ] },
  none: { host: 'news.example', watching: 'off', restricted: false, videos: [] },
  // Unfinished downloads and no downloads page open to run them.
  stalled: { host: 'news.example', watching: 'site', restricted: false, stalled: 2, videos: [] },
  restricted: { host: null, watching: 'off', restricted: true, videos: [] },
};

export const SURFACES = {
  app: { queue: { route: 'queue', ...queue }, 'queue-empty': { route: 'queue', jobs: [], progress: {} },
    // A link that stopped working: refused, known to have expired, and a page that now shows another video.
    'queue-source': { route: 'queue', progress: {}, jobs: [
      job('sa', 'Lecture 12: Signed links', 'waiting', { reason: 'source', detail: 'access-denied' }),
      job('sb', '第 7 週 實作課錄影', 'waiting', { reason: 'source', detail: 'expired' }),
      job('sc', 'Conference keynote 2026', 'waiting', { reason: 'source', detail: 'not-same-video' }),
    ] },
    // Every other way of stopping, each with its own sentence and only the buttons that can help.
    'queue-stopped': { route: 'queue', progress: {}, jobs: [
      job('ta', 'Night lecture', 'waiting', { reason: 'network', detail: 'rate-limit' }),
      job('tb', 'Full-day workshop', 'waiting', { reason: 'quota', detail: 'space', phase: 'resolving' }),
      job('tc', 'Panel discussion', 'waiting', { reason: 'quota', detail: 'convert', phase: 'assembling' }),
      job('td', '年度回顧', 'waiting', { reason: 'target', detail: 'locked', phase: 'exporting' }),
      job('te', 'Seminar 4', 'waiting', { reason: 'source', detail: 'nothing-saved', phase: 'resolving' }),
      job('tf', 'Router admin capture', 'failed', { reason: 'not-allowed', detail: 'private-network' }),
      job('tg', 'Archive clip', 'failed', { reason: 'invalid-response', detail: 'status-400' }),
      job('th', 'Old recording', 'failed', { reason: 'stage-lost' }),
      job('ti', 'Short clip', 'failed', { reason: 'internal', detail: 'x is not a function' }),
      job('tj', 'Big file', 'failed', { reason: 'invalid-response', detail: 'range-ignored' }),
      job('tk', 'Odd codec', 'failed', { reason: 'assembly', detail: 'unsupported-codec' }),
    ] }, history: { route: 'history', ...history },
    'history-empty': { route: 'history', jobs: [], progress: {} }, settings: { route: 'settings', jobs: [], progress: {}, settings }, doctor: { route: 'doctor', jobs: [], progress: {}, doctor },
    'doctor-idle': { route: 'doctor', jobs: [], progress: {}, doctor: { runnable: true, checks: null } }, 'doctor-running': { route: 'doctor', jobs: [], progress: {}, doctor: doctorRunning } },
  panel: panels,
};
