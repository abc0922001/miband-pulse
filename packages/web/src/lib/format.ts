/**
 * Shared client-side date, time, and unit formatting helpers.
 */

const HHMM_FORMATTER = new Intl.DateTimeFormat(undefined, {
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

/** Shift a `YYYY-MM-DD` calendar string by `deltaDays` (UTC-based, DST-safe). */
export function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

/** Format a UTC offset in minutes as compact `UTC+8`, `UTC-5`, or `UTC+5:30`. */
export function formatUtcOffsetShort(offsetMin: number): string {
  const rounded = Math.round(offsetMin);
  const sign = rounded >= 0 ? '+' : '-';
  const abs = Math.abs(rounded);
  const h = Math.floor(abs / 60);
  const m = abs % 60;
  return m === 0 ? `UTC${sign}${h}` : `UTC${sign}${h}:${String(m).padStart(2, '0')}`;
}

/** Format a Unix timestamp in seconds as `HH:MM` in the local browser timezone. */
export function formatClockHm(tsSec: number): string {
  return HHMM_FORMATTER.format(new Date(tsSec * 1000));
}

/** Format a Unix timestamp in seconds as `HH:MM` in a specific UTC offset (minutes). */
export function formatClockHmWithOffset(tsSec: number, offsetMin: number): string {
  const shifted = new Date((tsSec + offsetMin * 60) * 1000);
  const hh = String(shifted.getUTCHours()).padStart(2, '0');
  const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm}`;
}

/** Format a Unix timestamp in seconds as `HH:MM` (or local offset if provided and valid). */
export function formatTimeStamp(tsSec: number, tzOffsetMin?: number | null): string {
  if (tzOffsetMin != null && Number.isFinite(tzOffsetMin) && Math.abs(tzOffsetMin) <= 840) {
    return formatClockHmWithOffset(tsSec, tzOffsetMin);
  }
  return formatClockHm(tsSec);
}
