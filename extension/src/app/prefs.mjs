// Interface preferences shared by the downloads page and the panel.
import { LOCALES, pickLocale } from './strings.mjs';

const KEYS = { locale: 'ui.locale', modePreference: 'ui.mode' };
const ALLOWED = { locale: LOCALES, modePreference: ['system', 'dark', 'light'] };

export async function loadPrefs(storage, { uiLanguage }) {
  const stored = await storage.get(Object.values(KEYS));
  const valid = (name) => (ALLOWED[name].includes(stored[KEYS[name]]) ? stored[KEYS[name]] : null);
  return { locale: valid('locale') ?? pickLocale(uiLanguage), modePreference: valid('modePreference') ?? 'system' };
}

export async function savePref(storage, name, value) {
  if (!ALLOWED[name]) throw new Error(`Unknown preference: ${name}`);
  if (!ALLOWED[name].includes(value)) throw new Error(`Invalid ${name}: ${value}`);
  await storage.set({ [KEYS[name]]: value });
}

export const resolveMode = (preference, prefersDark) => (preference === 'system' ? (prefersDark ? 'dark' : 'light') : preference);
