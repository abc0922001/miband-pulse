import { readFileSync } from 'node:fs';
import { createElement } from 'react';
import { renderToString } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { App } from '../App';
import { ActivityView } from '../components/ActivityView';
import { TodayView } from '../components/TodayView';
import { TrendsView } from '../components/TrendsView';
import { demoApiRequest } from '../lib/demoData';
import { copy, formatMinutes, SUPPORTED_LANGUAGES } from '../lib/i18n';
import type { DailyOverview, TrendsResponse } from '../lib/types';

describe('App render smoke check', () => {
  const prevWindow = (globalThis as { window?: unknown }).window;
  const prevStorage = (globalThis as { localStorage?: unknown }).localStorage;

  beforeEach(() => {
    const store = new Map<string, string>();
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => store.set(k, v),
        removeItem: (k: string) => store.delete(k),
      },
    });
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        location: { search: '' },
        matchMedia: () => ({
          matches: false,
          addEventListener: () => {},
          removeEventListener: () => {},
        }),
      },
    });
  });

  afterEach(() => {
    if (prevWindow === undefined) {
      delete (globalThis as { window?: unknown }).window;
    } else {
      Object.defineProperty(globalThis, 'window', { configurable: true, value: prevWindow });
    }
    if (prevStorage === undefined) {
      delete (globalThis as { localStorage?: unknown }).localStorage;
    } else {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prevStorage });
    }
  });

  it('renders App root without React hook or runtime initialization errors', () => {
    const html = renderToString(createElement(App));
    expect(html).toContain('MiBand Pulse');

    // Enforce React Rules of Hooks in App(): no top-level hook calls after the `if (booting)` early return.
    const appSource = readFileSync(new URL('../App.tsx', import.meta.url), 'utf8');
    const earlyReturnIdx = appSource.indexOf('if (booting)');
    expect(earlyReturnIdx).toBeGreaterThan(0);
    const tail = appSource.slice(earlyReturnIdx);
    expect(tail).not.toMatch(/\buse(State|Effect|Ref|Memo|Callback)\s*\(/);
  });

  it('keeps zh-TW and en i18n keys in parity and formats minutes without 60m rollover', () => {
    const zhKeys = Object.keys(copy['zh-TW']).sort();
    const enKeys = Object.keys(copy.en).sort();
    expect(zhKeys).toEqual(enKeys);

    expect(formatMinutes(419.6)).toBe('7h 0m');
    expect(formatMinutes(59.6)).toBe('1h 0m');
    expect(formatMinutes(0)).toBe('0m');
    expect(formatMinutes(458)).toBe('7h 38m');
  });

  it('renders TodayView (sleep depth, health monitor alert, daytime stress) and TrendsView (stress trend + HRV correlation) across all 3 locales', async () => {
    const today = await demoApiRequest<DailyOverview>('/api/dashboard/today');
    const alertDay: DailyOverview = {
      ...today,
      recovery: {
        ...today.recovery,
        notes: [...today.recovery.notes, 'jet_lag_protected'],
      },
      travelStatus: {
        active: true,
        originOffsetMin: 480,
        currentOffsetMin: -480,
        circadianShiftHours: 8,
        direction: 'eastward',
        transitionDate: today.date,
        daysSinceArrival: 1,
        estimatedAdaptationDays: 7,
        remainingAdaptationDays: 6,
      },
      healthMonitor: {
        status: 'alert',
        flaggedCount: 2,
        signals: [
          { key: 'rhr', severity: 'alert', value: 60, baselineMean: 52, zScore: 2.5, delta: 8 },
          { key: 'hrv', severity: 'alert', value: 44, baselineMean: 64, zScore: -2.0, delta: -31 },
        ],
        reasonCodes: ['rhr_hrv_strain'],
        recommendRest: true,
      },
    };
    const trends = await demoApiRequest<TrendsResponse>('/api/dashboard/trends?days=30');

    for (const { code: lang } of SUPPORTED_LANGUAGES) {
      const t = copy[lang];
      const todayHtml = renderToString(
        createElement(TodayView, {
          lang,
          data: alertDay,
          loading: false,
          syncing: false,
          selectedDate: alertDay.date,
          todayDate: alertDay.date,
          isToday: true,
          onShiftDate: () => {},
          onSelectDate: () => {},
          onGoToday: () => {},
          onSyncNow: () => {},
          onGoSettings: () => {},
        }),
      );
      expect(todayHtml).toContain(t.travelTitle);
      expect(todayHtml).toContain('UTC+8 → UTC-8');
      expect(todayHtml).toContain(t.jetLagRecoveryNote);
      expect(todayHtml).toContain(t.healthMonitorTitle);
      expect(todayHtml).toContain(t.healthStatusAlert);
      expect(todayHtml).toContain(t.sleepLatencyLabel);
      expect(todayHtml).toContain(t.sleepRegularityLabel);
      expect(todayHtml).toContain(t.breathRateLabel);
      expect(todayHtml).toContain(t.daytimeStressTitle);
      expect(todayHtml).toContain(t.workoutDetailsExpand);

      const trendsHtml = renderToString(
        createElement(TrendsView, {
          lang,
          trends,
          days: 30,
          onChangeDays: () => {},
        }),
      );
      expect(trendsHtml).toContain(t.comparisonTitle);
      expect(trendsHtml).toContain(t.stressTrendTitle);
      expect(trendsHtml).toContain(t.stressHrvCalloutTitle);

      const activityHtml = renderToString(
        createElement(ActivityView, {
          lang,
          trends,
          days: 30,
          onChangeDays: () => {},
        }),
      );
      expect(activityHtml.replaceAll('&amp;', '&')).toContain(t.activityTitle);
      expect(activityHtml).toContain(t.trainingLoadTitle);
      expect(activityHtml).toContain(t.cardioFitnessTitle);
      expect(activityHtml).toContain(t.cardioFitnessHillyExcludedHint.replace('{n}', '1'));
      expect(activityHtml).toContain(t.workoutDetailsExpand);
      expect(activityHtml).toContain(t.workoutFilterAll);
    }
  });

  it('runs real Core analytics in Demo mode and recalculates BMR live on profile edits', async () => {
    const before = await demoApiRequest<DailyOverview>('/api/dashboard/today');
    await demoApiRequest('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ weightKg: 90 }),
    });
    const after = await demoApiRequest<DailyOverview>('/api/dashboard/today');
    expect(after.bmrCalories).toBeGreaterThan(before.bmrCalories ?? 0);
    // Restore default demo weight
    await demoApiRequest('/api/settings', {
      method: 'PUT',
      body: JSON.stringify({ weightKg: 72 }),
    });
  });

  it('resolves ?preview=alert and ?preview=travel deep-link presets only in Demo mode', async () => {
    const { parseDemoPreviewParam, getDemoPreviewDate } = await import('../lib/demoMode');
    expect(parseDemoPreviewParam('?preview=alert', false)).toBeNull();
    expect(parseDemoPreviewParam('?preview=alert', true)).toBe('alert');
    expect(parseDemoPreviewParam('?lang=zh-TW&preview=TRAVEL', true)).toBe('travel');
    expect(parseDemoPreviewParam('?preview=unknown', true)).toBeNull();

    const today = await demoApiRequest<DailyOverview>('/api/dashboard/today');
    const alertDate = getDemoPreviewDate(today.date, 'alert');
    const travelDate = getDemoPreviewDate(today.date, 'travel');
    expect(alertDate).toBeTruthy();
    expect(travelDate).toBeTruthy();

    const alertOverview = await demoApiRequest<DailyOverview>(`/api/dashboard/day/${alertDate}`);
    expect(alertOverview.healthMonitor?.status).toBe('alert');
    expect(alertOverview.healthMonitor?.recommendRest).toBe(true);
    expect(alertOverview.targetStrain?.maxPct).toBe(25);

    const travelOverview = await demoApiRequest<DailyOverview>(`/api/dashboard/day/${travelDate}`);
    expect(travelOverview.travelStatus?.active).toBe(true);
  });

  it('guards NaN chart values and zero weeklyAerobicGoalMin without emitting NaN or Infinity in SVG/HTML', async () => {
    const trends = await demoApiRequest<TrendsResponse>('/api/dashboard/trends?days=7');
    const poisonedTrends: TrendsResponse = {
      ...trends,
      hrvBaselineMean: Number.NaN,
      hrvBaselineStd: Number.NaN,
      rhrBaselineMean: Number.NaN,
      avgActiveCalories: Number.NaN,
      trainingLoad: trends.trainingLoad
        ? { ...trends.trainingLoad, weeklyAerobicGoalMin: 0 }
        : trends.trainingLoad,
      workouts: trends.workouts.map((w, idx) =>
        idx === 0
          ? {
              ...w,
              zonesSec: undefined as unknown as typeof w.zonesSec,
            }
          : w,
      ),
      points: trends.points.map((p, idx) =>
        idx === 0
          ? {
              ...p,
              hrvMs: Number.NaN,
              restingHrBpm: Number.NaN,
              recoveryScore: Number.NaN,
              strainPct: Number.NaN,
              activeCalories: Number.NaN,
            }
          : p,
      ),
    };
    const trendsHtml = renderToString(
      createElement(TrendsView, {
        lang: 'en',
        trends: poisonedTrends,
        days: 7,
        onChangeDays: () => {},
      }),
    );
    const activityHtml = renderToString(
      createElement(ActivityView, {
        lang: 'en',
        trends: poisonedTrends,
        days: 7,
        onChangeDays: () => {},
      }),
    );
    expect(trendsHtml).not.toMatch(/\bNaN\b|\bInfinity\b/);
    expect(activityHtml).not.toMatch(/\bNaN\b|\bInfinity\b/);
  });
});
