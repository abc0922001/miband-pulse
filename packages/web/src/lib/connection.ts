import { isSupportedLang, Lang, resolveBrowserLang } from './i18n';
import { AuthUser } from './types';

const STORAGE_KEY = 'miband_pulse_session_v1';
const LEGACY_STORAGE_KEY = 'miband_pulse_connection_v1';
const LANG_KEY = 'miband_pulse_lang_v1';

export interface SavedSession {
  token: string;
  authRequired: boolean;
  user?: AuthUser | null;
}

export function loadSession(): SavedSession | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem(LEGACY_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedSession>;
    if (typeof parsed.token !== 'string') {
      return null;
    }
    return {
      token: parsed.token,
      authRequired: Boolean(parsed.authRequired),
      user: parsed.user ?? null,
    };
  } catch {
    return null;
  }
}

export function saveSession(session: SavedSession): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  } catch {
    // Ignore storage quota or restricted-WebView errors
  }
}

export function clearSession(): void {
  try {
    localStorage.removeItem(STORAGE_KEY);
    localStorage.removeItem(LEGACY_STORAGE_KEY);
  } catch {
    // Ignore storage errors
  }
}

export function loadSavedLang(): Lang {
  try {
    const raw = localStorage.getItem(LANG_KEY);
    if (isSupportedLang(raw)) return raw;
  } catch {
    // Ignore storage errors
  }
  const browserLang = typeof navigator !== 'undefined' ? navigator.language ?? '' : '';
  return resolveBrowserLang(browserLang);
}

export function saveLang(lang: Lang): void {
  try {
    localStorage.setItem(LANG_KEY, lang);
  } catch {
    // Ignore storage errors
  }
}

export function resolveInitialLang(): Lang {
  if (typeof window !== 'undefined' && window.location?.search) {
    const param = new URLSearchParams(window.location.search).get('lang');
    if (param) {
      if (isSupportedLang(param)) return param;
      const normalized = param.trim().toLowerCase();
      if (normalized === 'en' || normalized.startsWith('zh')) {
        return resolveBrowserLang(param);
      }
    }
  }
  return loadSavedLang();
}
