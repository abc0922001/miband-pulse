export type TravelDirection = 'eastward' | 'westward';

export interface DailyTimezoneEntry {
  date: string;
  tzOffsetMin: number;
}

export interface TravelStatusResult {
  /** True when the user recently crossed >= 3h of timezone offset and is within the circadian adaptation window. */
  active: boolean;
  /** Established home/origin UTC offset in minutes before the timezone jump. */
  originOffsetMin: number | null;
  /** Current destination UTC offset in minutes. */
  currentOffsetMin: number | null;
  /** Signed shortest circadian shift in hours (positive = eastward, negative = westward; -12..+12). */
  circadianShiftHours: number | null;
  direction: TravelDirection | null;
  /** Local ISO calendar date (`YYYY-MM-DD`) of first recorded night/workout in the new timezone. */
  transitionDate: string | null;
  /** Elapsed calendar days since `transitionDate` (0 on arrival day). */
  daysSinceArrival: number | null;
  /** Estimated total days needed to adapt (2–7 days; eastward adapts slightly slower than westward). */
  estimatedAdaptationDays: number | null;
  /** Remaining adaptation days including today (`estimatedAdaptationDays - daysSinceArrival`). */
  remainingAdaptationDays: number | null;
}

const MIN_SHIFT_MIN = 180; // >= 3 hours (excludes 1h DST & Taipei<->Tokyo 1h hops)
const MAX_STALE_DAYS = 2;
const ORIGIN_LOOKBACK_DAYS = 30;
const MIN_ORIGIN_DAYS = 2;

function isValidTzOffsetMin(v: number | null | undefined): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v >= -720 && v <= 840;
}

function isoDateToUtcDayNumber(isoDate: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(isoDate);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const ms = Date.UTC(y, mo - 1, d);
  if (!Number.isFinite(ms)) return null;
  return Math.floor(ms / 86400000);
}

function isoDateDiffDays(fromIso: string, toIso: string): number | null {
  const a = isoDateToUtcDayNumber(fromIso);
  const b = isoDateToUtcDayNumber(toIso);
  if (a == null || b == null) return null;
  return b - a;
}

/**
 * Computes the shortest signed circadian phase shift on a 24-hour clock in `(-720, +720]` minutes.
 * Correctly handles International Date Line crossings:
 *   - Taipei (+480) -> Los Angeles (-480): +480 min (+8h eastward across the Pacific)
 *   - Los Angeles (-480) -> Taipei (+480): -480 min (-8h westward across the Pacific)
 *   - Taipei (+480) -> London (0): -480 min (-8h westward)
 */
export function circularTzShiftMin(originOffsetMin: number, currentOffsetMin: number): number {
  let diff = (((currentOffsetMin - originOffsetMin) % 1440) + 1440) % 1440;
  if (diff > 720) diff -= 1440;
  return diff;
}

/**
 * Formats a signed UTC offset in minutes as a compact UTC label (e.g. `UTC+8`, `UTC-8`, `UTC+5:30`, `UTC+0`).
 */
export function formatUtcOffset(offsetMin: number): string {
  const rounded = Math.round(offsetMin);
  if (rounded === 0) return 'UTC+0';
  const sign = rounded > 0 ? '+' : '-';
  const abs = Math.abs(rounded);
  const hours = Math.floor(abs / 60);
  const mins = abs % 60;
  if (mins === 0) return `UTC${sign}${hours}`;
  return `UTC${sign}${hours}:${String(mins).padStart(2, '0')}`;
}

export function createInactiveTravelStatus(): TravelStatusResult {
  return {
    active: false,
    originOffsetMin: null,
    currentOffsetMin: null,
    circadianShiftHours: null,
    direction: null,
    transitionDate: null,
    daysSinceArrival: null,
    estimatedAdaptationDays: null,
    remainingAdaptationDays: null,
  };
}

/**
 * Detects active cross-timezone travel (>= 3h circular circadian shift relative to an established
 * prior timezone of >= 2 days) and computes the circadian adaptation window:
 *   - Eastward (phase advance, harder): `clamp(ceil(hours / 1.2), 2, 7)` days
 *   - Westward (phase delay, easier): `clamp(ceil(hours / 1.5), 2, 7)` days
 *
 * Immune to 1-hour DST flips, 1–2h regional hops, and single-day firmware timezone glitches.
 */
export function calculateTravelStatus(
  dailyOffsets: DailyTimezoneEntry[],
  effectiveDate: string,
): TravelStatusResult {
  if (!effectiveDate || dailyOffsets.length < 3) {
    return createInactiveTravelStatus();
  }

  // Deduplicate by date (keep latest entry per date) and filter to <= effectiveDate
  const byDate = new Map<string, number>();
  for (const entry of dailyOffsets) {
    if (!entry.date || entry.date > effectiveDate) continue;
    if (!isValidTzOffsetMin(entry.tzOffsetMin)) continue;
    byDate.set(entry.date, Math.round(entry.tzOffsetMin));
  }

  const entries: DailyTimezoneEntry[] = [...byDate.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .map(([date, tzOffsetMin]) => ({ date, tzOffsetMin }));

  if (entries.length < 3) {
    return createInactiveTravelStatus();
  }

  const latest = entries[entries.length - 1];
  const staleDays = isoDateDiffDays(latest.date, effectiveDate);
  if (staleDays == null || staleDays < 0 || staleDays > MAX_STALE_DAYS) {
    return createInactiveTravelStatus();
  }

  const currentOffsetMin = latest.tzOffsetMin;

  // Walk backward across contiguous records within < 3h of currentOffsetMin to find arrival date.
  let arrivalIdx = entries.length - 1;
  while (
    arrivalIdx > 0 &&
    Math.abs(circularTzShiftMin(entries[arrivalIdx - 1].tzOffsetMin, currentOffsetMin)) <
      MIN_SHIFT_MIN
  ) {
    arrivalIdx -= 1;
  }

  if (arrivalIdx === 0) {
    return createInactiveTravelStatus();
  }

  const transitionDate = entries[arrivalIdx].date;
  const daysSinceArrival = isoDateDiffDays(transitionDate, effectiveDate);
  if (daysSinceArrival == null || daysSinceArrival < 0 || daysSinceArrival >= 7) {
    return createInactiveTravelStatus();
  }

  // Find the most recent established timezone (>= 2 days within 30d window, allowing <= 60m DST variance)
  // preceding arrivalIdx. Automatically skips 1-day layovers and single-day firmware glitches.
  let originOffsetMin: number | null = null;
  for (let i = arrivalIdx - 1; i >= 0; i--) {
    const candidate = entries[i];
    const gapToTransition = isoDateDiffDays(candidate.date, transitionDate);
    if (gapToTransition == null || gapToTransition > ORIGIN_LOOKBACK_DAYS) break;

    let matchingDays = 0;
    for (let j = i; j >= 0; j--) {
      const lookbackToTransition = isoDateDiffDays(entries[j].date, transitionDate);
      if (lookbackToTransition == null || lookbackToTransition > ORIGIN_LOOKBACK_DAYS) break;
      if (Math.abs(circularTzShiftMin(entries[j].tzOffsetMin, candidate.tzOffsetMin)) <= 60) {
        matchingDays += 1;
      }
    }
    if (matchingDays >= MIN_ORIGIN_DAYS) {
      originOffsetMin = candidate.tzOffsetMin;
      break;
    }
  }

  if (originOffsetMin == null) {
    return createInactiveTravelStatus();
  }

  const shiftMin = circularTzShiftMin(originOffsetMin, currentOffsetMin);
  if (Math.abs(shiftMin) < MIN_SHIFT_MIN) {
    return createInactiveTravelStatus();
  }

  const direction: TravelDirection = shiftMin > 0 ? 'eastward' : 'westward';
  const absHours = Math.abs(shiftMin) / 60;
  const circadianShiftHours = Math.round((shiftMin / 60) * 10) / 10;
  const rawAdaptationDays =
    direction === 'eastward' ? Math.ceil(absHours / 1.2) : Math.ceil(absHours / 1.5);
  const estimatedAdaptationDays = Math.max(2, Math.min(7, rawAdaptationDays));

  if (daysSinceArrival >= estimatedAdaptationDays) {
    return createInactiveTravelStatus();
  }

  return {
    active: true,
    originOffsetMin,
    currentOffsetMin,
    circadianShiftHours,
    direction,
    transitionDate,
    daysSinceArrival,
    estimatedAdaptationDays,
    remainingAdaptationDays: Math.max(1, estimatedAdaptationDays - daysSinceArrival),
  };
}
