import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { DEFAULT_USER_PROFILE, normalizeUserProfilePatch } from '@miband-pulse/core';
import {
  copy,
  getLanguageMeta,
  isSupportedLang,
  resolveBrowserLang,
  SUPPORTED_LANGUAGES,
} from '../lib/i18n';
import { LanguageSwitcher } from '../components/LanguageSwitcher';
import { AppFooter } from '../components/AppFooter';

describe('i18n multi-language support (zh-TW, zh-CN, en)', () => {
  it('keeps 100% key parity across all supported language dictionaries', () => {
    const zhTwKeys = Object.keys(copy['zh-TW']).sort();
    const zhCnKeys = Object.keys(copy['zh-CN']).sort();
    const enKeys = Object.keys(copy.en).sort();

    expect(zhCnKeys).toEqual(zhTwKeys);
    expect(enKeys).toEqual(zhTwKeys);

    // Every registered language has a matching dictionary entry
    expect(SUPPORTED_LANGUAGES.map((l) => l.code).sort()).toEqual(Object.keys(copy).sort());

    // Ensure no accidental blank translations (except intentional `en.weightShort`)
    for (const lang of SUPPORTED_LANGUAGES) {
      const dict = copy[lang.code];
      for (const [key, val] of Object.entries(dict)) {
        if (lang.code === 'en' && key === 'weightShort') continue;
        expect(val.trim().length, `${lang.code}.${key} should be non-empty`).toBeGreaterThan(0);
      }
    }
  });

  it('resolves browser locales accurately for Simplified Chinese, Traditional Chinese, and English', () => {
    expect(resolveBrowserLang('zh-CN')).toBe('zh-CN');
    expect(resolveBrowserLang('zh_CN')).toBe('zh-CN');
    expect(resolveBrowserLang('zh-Hans')).toBe('zh-CN');
    expect(resolveBrowserLang('zh-Hans-CN')).toBe('zh-CN');
    expect(resolveBrowserLang('zh-SG')).toBe('zh-CN');
    expect(resolveBrowserLang('zh-TW')).toBe('zh-TW');
    expect(resolveBrowserLang('zh-HK')).toBe('zh-TW');
    expect(resolveBrowserLang('zh-MO')).toBe('zh-TW');
    expect(resolveBrowserLang('zh-Hant-TW')).toBe('zh-TW');
    expect(resolveBrowserLang('zh')).toBe('zh-TW');
    expect(resolveBrowserLang('en-US')).toBe('en');
    expect(resolveBrowserLang('ja-JP')).toBe('en');
    expect(resolveBrowserLang('')).toBe('en');
  });

  it('validates supported language codes and profile persistence', () => {
    expect(isSupportedLang('zh-CN')).toBe(true);
    expect(isSupportedLang('zh-TW')).toBe(true);
    expect(isSupportedLang('en')).toBe(true);
    expect(isSupportedLang('fr')).toBe(false);

    expect(getLanguageMeta('zh-CN')).toMatchObject({
      code: 'zh-CN',
      nativeLabel: '简体中文',
      shortLabel: '简中',
      htmlLang: 'zh-Hans',
    });

    const updated = normalizeUserProfilePatch(DEFAULT_USER_PROFILE, { language: 'zh-CN' });
    expect(updated.language).toBe('zh-CN');
    const invalid = normalizeUserProfilePatch(updated, {
      language: 'invalid' as unknown as 'zh-CN',
    });
    expect(invalid.language).toBe('zh-CN');
  });

  it('renders LanguageSwitcher and AppFooter cleanly in Simplified Chinese', () => {
    const switcherHtml = renderToStaticMarkup(
      createElement(LanguageSwitcher, { lang: 'zh-CN', onChangeLang: () => {} }),
    );
    expect(switcherHtml).toContain('简中');
    expect(switcherHtml).toContain('界面语言');

    const footerHtml = renderToStaticMarkup(createElement(AppFooter, { lang: 'zh-CN' }));
    expect(footerHtml).toContain('请作者喝杯咖啡');
  });
});
