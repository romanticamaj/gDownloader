// Preferences shared by the downloads page and the panel: how the interface looks and how downloads behave.
import { LOCALES, pickLocale } from './strings.mjs';

/** The ceilings offered for the preferred quality. A source's own heights are whatever it declares. */
export const HEIGHTS = [2160, 1440, 1080, 720, 480, 360];

const KEYS = { locale: 'ui.locale', modePreference: 'ui.mode', parallel: 'engine.parallel', maxHeight: 'quality.maxHeight', notify: 'notify.enabled' };
const ALLOWED = { locale: LOCALES, modePreference: ['system', 'dark', 'light'], parallel: [1, 2, 3], maxHeight: [null, ...HEIGHTS], notify: [true, false] };
const DEFAULTS = { modePreference: 'system', parallel: 2, maxHeight: null, notify: false };

/** What is stored is not trusted: a value that is not one of the allowed ones counts as never set. */
export async function loadPrefs(storage, { uiLanguage }) {
  const stored = await storage.get(Object.values(KEYS));
  const valid = (name) => (ALLOWED[name].includes(stored[KEYS[name]]) ? stored[KEYS[name]] : null);
  return { locale: valid('locale') ?? pickLocale(uiLanguage),
    ...Object.fromEntries(Object.entries(DEFAULTS).map(([name, fallback]) => [name, valid(name) ?? fallback])) };
}

export async function savePref(storage, name, value) {
  if (!ALLOWED[name]) throw new Error(`Unknown preference: ${name}`);
  if (!ALLOWED[name].includes(value)) throw new Error(`Invalid ${name}: ${value}`);
  await storage.set({ [KEYS[name]]: value });
}

export const resolveMode = (preference, prefersDark) => (preference === 'system' ? (prefersDark ? 'dark' : 'light') : preference);
