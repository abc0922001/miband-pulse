export const IS_DEMO_MODE = import.meta.env.VITE_DEMO_MODE === 'true';

/** Number of days back from today where Demo mode simulates a Health Monitor alert day. */
export const DEMO_HEALTH_ALERT_DAYS_AGO = 10;

export function getDemoHealthAlertDate(todayIso: string): string | null {
  if (!todayIso || !/^\d{4}-\d{2}-\d{2}$/.test(todayIso)) return null;
  const [y, m, d] = todayIso.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d - DEMO_HEALTH_ALERT_DAYS_AGO));
  return dt.toISOString().slice(0, 10);
}
