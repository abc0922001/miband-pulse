/**
 * Single source of truth for timezone, UTC-offset, and ISO calendar-date utilities
 * across `@miband-pulse/core` (`miclient`, `storage`, `analytics`, `sync`).
 *
 * All `Intl.DateTimeFormat` caches are bounded to 64 entries so long-running multi-user
 * servers never leak memory across arbitrary client timezones.
 */

const MAX_FORMATTER_CACHE = 64;

const dateFormatterCache = new Map<string, Intl.DateTimeFormat>();
const minuteFormatterCache = new Map<string, Intl.DateTimeFormat>();
const hourFormatterCache = new Map<string, Intl.DateTimeFormat>();
const clockFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getDateFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = dateFormatterCache.get(timeZone);
  if (!fmt) {
    if (dateFormatterCache.size >= MAX_FORMATTER_CACHE) dateFormatterCache.clear();
    fmt = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    });
    dateFormatterCache.set(timeZone, fmt);
  }
  return fmt;
}

function getMinuteFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = minuteFormatterCache.get(timeZone);
  if (!fmt) {
    if (minuteFormatterCache.size >= MAX_FORMATTER_CACHE) minuteFormatterCache.clear();
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      minute: 'numeric',
    });
    minuteFormatterCache.set(timeZone, fmt);
  }
  return fmt;
}

function getHourFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = hourFormatterCache.get(timeZone);
  if (!fmt) {
    if (hourFormatterCache.size >= MAX_FORMATTER_CACHE) hourFormatterCache.clear();
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour: 'numeric',
      hourCycle: 'h23',
    });
    hourFormatterCache.set(timeZone, fmt);
  }
  return fmt;
}

function getClockFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = clockFormatterCache.get(timeZone);
  if (!fmt) {
    if (clockFormatterCache.size >= MAX_FORMATTER_CACHE) clockFormatterCache.clear();
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    });
    clockFormatterCache.set(timeZone, fmt);
  }
  return fmt;
}

export function isValidTzOffsetMin(v: number | null | undefined): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= -720 && v <= 840;
}

export function formatDateInTz(epochSec: number, timeZone: string): string {
  return getDateFormatter(timeZone).format(new Date(epochSec * 1000));
}

/**
 * Formats an epoch-second timestamp into `YYYY-MM-DD` using the record's own UTC offset
 * (`tzOffsetMin`) when present, falling back to `fallbackTimeZone` for legacy rows without offset.
 */
export function formatDateWithTzOffset(
  epochSec: number,
  tzOffsetMin: number | null | undefined,
  fallbackTimeZone: string,
): string {
  if (isValidTzOffsetMin(tzOffsetMin)) {
    const shifted = new Date((Math.floor(epochSec) + Math.round(tzOffsetMin) * 60) * 1000);
    const y = shifted.getUTCFullYear();
    const m = String(shifted.getUTCMonth() + 1).padStart(2, '0');
    const d = String(shifted.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return formatDateInTz(epochSec, fallbackTimeZone);
}

/**
 * Floors an epoch-second timestamp to the start of its local wall-clock hour in `timeZone`.
 * Matches `Math.floor(ts / 3600) * 3600` for whole-hour zones and aligns half-hour/45-min
 * zones (e.g. `Asia/Kolkata` UTC+5:30, `Asia/Kathmandu` UTC+5:45) so buckets never cross
 * local midnight.
 */
export function floorToLocalHourSec(epochSec: number, timeZone?: string): number {
  const ts = Math.floor(epochSec);
  if (!timeZone) {
    return Math.floor(ts / 3600) * 3600;
  }
  const sec = ((ts % 60) + 60) % 60;
  const localMin = Number(getMinuteFormatter(timeZone).format(new Date(ts * 1000)));
  if (!Number.isFinite(localMin)) {
    return Math.floor(ts / 3600) * 3600;
  }
  return ts - localMin * 60 - sec;
}

export function floorToLocalHourWithOffset(
  epochSec: number,
  tzOffsetMin: number | null | undefined,
  fallbackTimeZone?: string,
): number {
  if (isValidTzOffsetMin(tzOffsetMin)) {
    const ts = Math.floor(epochSec);
    const localSec = ts + Math.round(tzOffsetMin) * 60;
    const rem = ((localSec % 3600) + 3600) % 3600;
    return ts - rem;
  }
  return floorToLocalHourSec(epochSec, fallbackTimeZone);
}

export function getLocalHourInTz(epochSec: number, timeZone: string): number {
  const parsed = Number(getHourFormatter(timeZone).format(new Date(epochSec * 1000)));
  return Number.isFinite(parsed) ? parsed : 12;
}

export function getLocalMinutesOfDay(epochSec: number, timeZone: string): number {
  const parts = getClockFormatter(timeZone).formatToParts(new Date(epochSec * 1000));
  const h = Number(parts.find((p) => p.type === 'hour')?.value ?? '0') % 24;
  const m = Number(parts.find((p) => p.type === 'minute')?.value ?? '0');
  return h * 60 + m;
}

export function getLocalMinutesWithOffset(
  epochSec: number,
  tzOffsetMin: number | null | undefined,
  timeZone: string,
): number {
  if (isValidTzOffsetMin(tzOffsetMin)) {
    const dt = new Date((epochSec + tzOffsetMin * 60) * 1000);
    return dt.getUTCHours() * 60 + dt.getUTCMinutes();
  }
  return getLocalMinutesOfDay(epochSec, timeZone);
}

export function shiftIsoDate(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(dt.getUTCDate()).padStart(2, '0');
  return `${yy}-${mm}-${dd}`;
}

export function buildDateList(endDate: string, count: number): string[] {
  const dates: string[] = [];
  for (let i = count - 1; i >= 0; i--) {
    dates.push(shiftIsoDate(endDate, -i));
  }
  return dates;
}
