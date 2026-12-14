export const IS_DEMO_MODE = import.meta.env.VITE_DEMO_MODE === 'true';

/** Number of days back from today where Demo mode simulates a Health Monitor alert day. */
export const DEMO_HEALTH_ALERT_DAYS_AGO = 10;

/** Number of days back from today where Demo mode simulates a cross-timezone travel / jet-lag day. */
export const DEMO_TRAVEL_DAYS_AGO = 5;

function shiftDemoDateBack(todayIso: string, daysAgo: number): string | null {
  if (!todayIso || !/^\d{4}-\d{2}-\d{2}$/.test(todayIso)) return null;
  const [y, m, d] = todayIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d - daysAgo));
  return dt.toISOString().slice(0, 10);
}

export function getDemoHealthAlertDate(todayIso: string): string | null {
  return shiftDemoDateBack(todayIso, DEMO_HEALTH_ALERT_DAYS_AGO);
}

export function getDemoTravelDate(todayIso: string): string | null {
  return shiftDemoDateBack(todayIso, DEMO_TRAVEL_DAYS_AGO);
}

export type DemoPreviewPreset = 'alert' | 'travel';

export function parseDemoPreviewParam(
  search: string,
  demoMode: boolean = IS_DEMO_MODE,
): DemoPreviewPreset | null {
  if (!demoMode) return null;
  const raw = new URLSearchParams(search).get('preview')?.trim().toLowerCase();
  return raw === 'alert' || raw === 'travel' ? raw : null;
}

export function getDemoPreviewDate(todayIso: string, preset: DemoPreviewPreset): string | null {
  return preset === 'alert' ? getDemoHealthAlertDate(todayIso) : getDemoTravelDate(todayIso);
}
