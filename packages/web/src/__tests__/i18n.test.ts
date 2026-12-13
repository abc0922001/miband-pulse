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

  it('keeps interpolation placeholders ({var}) identical across all supported languages', () => {
    const extractPlaceholders = (text: string) =>
      Array.from(new Set(text.match(/\{[a-zA-Z0-9_]+\}/g) ?? [])).sort();

    const baseDict = copy['zh-TW'];
    for (const key of Object.keys(baseDict) as (keyof typeof baseDict)[]) {
      const expected = extractPlaceholders(baseDict[key]);
      for (const lang of SUPPORTED_LANGUAGES) {
        const actual = extractPlaceholders(copy[lang.code][key]);
        expect(actual, `${lang.code}.${key} placeholders mismatch`).toEqual(expected);
      }
    }
  });

  it('enforces single-line display-width budgets so compact badges, headers, and forms stay balanced across all locales', () => {
    // Approximate rendered display width: CJK / full-width chars ≈ 1.7× Latin chars
    const visualWidth = (text: string): number => {
      let width = 0;
      for (const ch of text) {
        width += /[\u3000-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(ch) ? 1.7 : 1;
      }
      return Math.round(width * 10) / 10;
    };

    type CopyKey = keyof (typeof copy)['zh-TW'];

    const compactBadges: CopyKey[] = [
      'miConnected',
      'miDisconnected',
      'targetInZoneBadge',
      'targetBelowBadge',
      'targetAboveBadge',
      'loadStatusProductive',
      'loadStatusMaintaining',
      'loadStatusUndertraining',
      'loadStatusOverreaching',
      'loadStatusCalibrating',
      'loadStatusWeeklyNeeded',
      'ratingSuperior',
      'ratingExcellent',
      'ratingGood',
      'ratingFair',
      'ratingPoor',
      'estimatedBadge',
      'standaloneBadge',
      'nightlyChannelBadge',
      'syncLatestBadge',
      'roleAdmin',
      'roleMember',
      'healthStatusAlert',
      'healthStatusWatch',
      'stressBalanceRestorative',
      'stressBalanceBalanced',
      'stressBalanceStrained',
    ];

    const cardHeaderTitles: CopyKey[] = [
      'trainingLoadTitle',
      'cardioFitnessTitle',
      'targetStrainTitle',
      'sleepStages',
      'recoveryBreakdown',
      'hrCurve',
      'dailyBurnTitle',
      'workoutsTitle',
      'updateSectionTitle',
      'standaloneSection',
      'analyticsToggleTitle',
      'miAccountSection',
      'profileSection',
      'trendsTitle',
      'healthMonitorTitle',
      'daytimeStressTitle',
      'stressTrendTitle',
      'travelTitle',
      'activityTitle',
      'comparisonTitle',
    ];

    const compactLabelsAndBtns: CopyKey[] = [
      'syncNow',
      'syncLatestBtn',
      'checkUpdateBtn',
      'saveProfile',
      'disconnectMi',
      'sex',
      'age',
      'heightCmLabel',
      'weightKgLabel',
      'baseSleepNeed',
      'stepGoalLabel',
      'language',
      'sleepNeed',
      'vo2NormRangeLabel',
      'targetRangeLabel',
      'targetCurrentLabel',
      'lockSession',
      'clearLocalCacheBtn',
      'sleepLatencyLabel',
      'awakeningsLabel',
      'sleepRegularityLabel',
      'breathRateLabel',
      'avgStressLabel',
      'elevationGainLabel',
      'elevationLossLabel',
      'aerobicEffectLabel',
      'anaerobicEffectLabel',
      'recoveryTimeLabel',
      'cadenceLabel',
      'strideLabel',
      'gctLabel',
      'tabActivity',
      'comparisonColMetric',
      'comparisonColToday',
      'comparisonCol7d',
      'comparisonCol30d',
      'stepsOverlayLabel',
      'workoutFilterAll',
      'workoutFilterRun',
      'workoutFilterRide',
      'workoutFilterWalk',
      'workoutFilterOther',
    ];

    // Paired header + badge/button rows that share a single horizontal line on 390px phones
    const pairedHeaderRows: Array<[CopyKey, CopyKey, number]> = [
      ['trainingLoadTitle', 'loadStatusProductive', 36],
      ['trainingLoadTitle', 'loadStatusUndertraining', 36],
      ['trainingLoadTitle', 'loadStatusMaintaining', 36],
      ['trainingLoadTitle', 'loadStatusOverreaching', 36],
      ['trainingLoadTitle', 'loadStatusWeeklyNeeded', 36],
      ['cardioFitnessTitle', 'ratingExcellent', 34],
      ['cardioFitnessTitle', 'ratingPoor', 34],
      ['targetStrainTitle', 'targetInZoneBadge', 34],
      ['targetStrainTitle', 'targetBelowBadge', 34],
      ['targetStrainTitle', 'targetAboveBadge', 34],
      ['miAccountSection', 'miConnected', 34],
      ['miAccountSection', 'miDisconnected', 34],
      ['updateSectionTitle', 'checkUpdateBtn', 34],
      ['standaloneSection', 'standaloneBadge', 34],
      ['healthMonitorTitle', 'healthStatusAlert', 34],
      ['healthMonitorTitle', 'healthStatusWatch', 34],
      ['daytimeStressTitle', 'stressBalanceRestorative', 34],
      ['daytimeStressTitle', 'stressBalanceBalanced', 34],
      ['daytimeStressTitle', 'stressBalanceStrained', 34],
      ['stressTrendTitle', 'avgStressLabel', 34],
    ];

    const violations: string[] = [];
    for (const lang of SUPPORTED_LANGUAGES) {
      const dict = copy[lang.code];
      for (const key of compactBadges) {
        const w = visualWidth(dict[key]);
        if (w > 21) {
          violations.push(`${lang.code}.${key} ("${dict[key]}") width ${w} > 21 (badge)`);
        }
      }
      for (const key of cardHeaderTitles) {
        const w = visualWidth(dict[key]);
        if (w > 24) {
          violations.push(`${lang.code}.${key} ("${dict[key]}") width ${w} > 24 (title)`);
        }
      }
      for (const key of compactLabelsAndBtns) {
        const w = visualWidth(dict[key]);
        if (w > 22) {
          violations.push(`${lang.code}.${key} ("${dict[key]}") width ${w} > 22 (label/btn)`);
        }
      }
      for (const [titleKey, badgeKey, maxCombined] of pairedHeaderRows) {
        const combined = Math.round((visualWidth(dict[titleKey]) + visualWidth(dict[badgeKey])) * 10) / 10;
        if (combined > maxCombined) {
          violations.push(
            `${lang.code} paired ${titleKey} ("${dict[titleKey]}") + ${badgeKey} ("${dict[badgeKey]}") = ${combined} > ${maxCombined}`,
          );
        }
      }
    }
    expect(violations, violations.join('\n')).toEqual([]);
  });
});
