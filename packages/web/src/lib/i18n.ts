import { en } from './locales/en';
import { zhCN } from './locales/zh-CN';
import { zhTW } from './locales/zh-TW';
import type { CopyDict } from './locales/types';

export type { CopyDict, CopyKey } from './locales/types';
export type Lang = 'zh-TW' | 'zh-CN' | 'en';

export interface LanguageOption {
  code: Lang;
  /** Native display name shown in the language menu (e.g. '简体中文'). */
  nativeLabel: string;
  /** Compact label for the header trigger pill (e.g. '繁中', '简中', 'EN'). */
  shortLabel: string;
  /** BCP-47 `html[lang]` attribute. */
  htmlLang: string;
  /** Intl locale string for date/number formatting. */
  intlLocale: string;
}

export const SUPPORTED_LANGUAGES: readonly LanguageOption[] = [
  { code: 'zh-TW', nativeLabel: '繁體中文', shortLabel: '繁中', htmlLang: 'zh-Hant', intlLocale: 'zh-TW' },
  { code: 'zh-CN', nativeLabel: '简体中文', shortLabel: '简中', htmlLang: 'zh-Hans', intlLocale: 'zh-CN' },
  { code: 'en', nativeLabel: 'English', shortLabel: 'EN', htmlLang: 'en', intlLocale: 'en-US' },
] as const;

export function isSupportedLang(value: unknown): value is Lang {
  return value === 'zh-TW' || value === 'zh-CN' || value === 'en';
}

export function getLanguageMeta(lang: Lang): LanguageOption {
  return SUPPORTED_LANGUAGES.find((item) => item.code === lang) ?? SUPPORTED_LANGUAGES[0];
}

export function isChineseLang(lang: Lang): boolean {
  return lang === 'zh-TW' || lang === 'zh-CN';
}

/**
 * Maps a raw BCP-47 browser locale or URL parameter (e.g. `zh-CN`, `zh-Hans-CN`,
 * `zh-SG`, `zh-TW`, `zh-HK`, `en-US`) to a supported `Lang`.
 */
export function resolveBrowserLang(rawLocale: string | null | undefined): Lang {
  const normalized = (rawLocale ?? '').trim().toLowerCase().replace(/_/g, '-');
  if (!normalized) return 'en';
  if (normalized === 'en' || normalized.startsWith('en-')) return 'en';
  if (normalized === 'zh-cn' || normalized.startsWith('zh-cn-')) return 'zh-CN';
  if (normalized === 'zh-sg' || normalized.startsWith('zh-sg-')) return 'zh-CN';
  if (normalized === 'zh-hans' || normalized.startsWith('zh-hans-')) return 'zh-CN';
  if (normalized === 'zh' || normalized.startsWith('zh-')) return 'zh-TW';
  return 'en';
}

const IS_TEST_ENV =
  typeof import.meta !== 'undefined' && import.meta.env?.MODE === 'test';

const loadedSet = new Set<Lang>(IS_TEST_ENV ? ['zh-TW', 'zh-CN', 'en'] : ['en']);

/**
 * Active locale dictionary registry.
 * In Vitest/SSR (`MODE === 'test'`), all three locales are eagerly available synchronously.
 * In production browser builds (`MODE === 'production'`), Vite tree-shakes `zhTW` and `zhCN`
 * out of the initial entry chunk and loads the active locale on demand via `ensureLocaleLoaded`.
 */
export const copy: Record<Lang, CopyDict> = {
  'zh-TW': IS_TEST_ENV ? zhTW : en,
  'zh-CN': IS_TEST_ENV ? zhCN : en,
  en,
};

export function isLocaleLoaded(lang: Lang): boolean {
  return loadedSet.has(lang);
}

const pendingLoads = new Map<Lang, Promise<CopyDict>>();

/** Lazily loads a locale chunk on demand and populates `copy[lang]`. */
export function ensureLocaleLoaded(lang: Lang): Promise<CopyDict> {
  if (loadedSet.has(lang)) {
    return Promise.resolve(copy[lang]);
  }
  const existing = pendingLoads.get(lang);
  if (existing) return existing;

  let loader: Promise<CopyDict>;
  if (lang === 'zh-TW') {
    loader = import('./locales/zh-TW').then((m) => {
      copy['zh-TW'] = m.zhTW;
      loadedSet.add('zh-TW');
      return m.zhTW;
    });
  } else if (lang === 'zh-CN') {
    loader = import('./locales/zh-CN').then((m) => {
      copy['zh-CN'] = m.zhCN;
      loadedSet.add('zh-CN');
      return m.zhCN;
    });
  } else {
    loadedSet.add('en');
    return Promise.resolve(en);
  }

  const tracked = loader.finally(() => {
    pendingLoads.delete(lang);
  });
  pendingLoads.set(lang, tracked);
  return tracked;
}

export function formatMinutes(min: number): string {
  const total = Math.max(0, Math.round(min));
  const h = Math.floor(total / 60);
  const m = total % 60;
  return h > 0 ? `${h}h ${m}m` : `${m}m`;
}
