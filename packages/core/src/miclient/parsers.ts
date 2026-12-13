import {
  CaloriesRecord,
  HeartRateSample,
  RawFitnessEntry,
  RawSportRecord,
  RestingHrSample,
  SleepSession,
  SleepStage,
  SpO2Sample,
  StepsRecord,
  StressSample,
  WorkoutRecord,
} from './types.js';

const HRV_MS_MIN = 5;
const HRV_MS_MAX = 300;
const BREATH_RATE_MIN = 6;
const BREATH_RATE_MAX = 40;
const SLEEP_KEYS = new Set(['sleep', 'watch_night_sleep', 'watch_daytime_sleep']);

function isValidEpochSec(v: number | null | undefined): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function numField(obj: Record<string, unknown>, ...keys: string[]): number | null {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.trim() !== '') {
      const n = Number(v);
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

function isPhoneStream(sid?: string): boolean {
  if (!sid) return false;
  const lower = sid.trim().toLowerCase();
  return (
    lower.startsWith('hlth.gen_') ||
    lower.startsWith('mihlth.xiaomi.fitness.') ||
    lower === 'xiaomiwear_app' ||
    lower === 'xiaomiwear_app_manually' ||
    lower.endsWith('.phone') ||
    lower.endsWith('.app') ||
    lower.endsWith('.manually')
  );
}

const dateFormatterCache = new Map<string, Intl.DateTimeFormat>();
const minuteFormatterCache = new Map<string, Intl.DateTimeFormat>();

function getDateFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = dateFormatterCache.get(timeZone);
  if (!fmt) {
    if (dateFormatterCache.size >= 64) dateFormatterCache.clear();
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
    if (minuteFormatterCache.size >= 64) minuteFormatterCache.clear();
    fmt = new Intl.DateTimeFormat('en-US', {
      timeZone,
      minute: 'numeric',
    });
    minuteFormatterCache.set(timeZone, fmt);
  }
  return fmt;
}

/**
 * Normalizes Xiaomi timezone metadata into signed UTC offset minutes (`-720 .. +840`):
 *  - Envelope / JSON `zone_offset` is reported in seconds (e.g. `28800` -> `+480`, `-28800` -> `-480`).
 *  - JSON `timezone` / `tz` is reported in 15-minute ticks (e.g. `32` -> `+480`, `36` -> `+540`).
 * When one field is `0` and the other is a valid non-zero offset (firmware default-zero bug),
 * prefers the valid non-zero offset.
 */
export function normalizeTzOffsetMin(input: {
  zoneOffsetSec?: number | null;
  tzIn15Min?: number | null;
}): number | null {
  let fromSec: number | null = null;
  const rawSec = input.zoneOffsetSec;
  if (
    typeof rawSec === 'number' &&
    Number.isFinite(rawSec) &&
    rawSec >= -43200 &&
    rawSec <= 50400 &&
    rawSec % 900 === 0
  ) {
    fromSec = Math.round(rawSec / 60);
  }

  let from15Min: number | null = null;
  const raw15 = input.tzIn15Min;
  if (
    typeof raw15 === 'number' &&
    Number.isFinite(raw15) &&
    Number.isInteger(raw15) &&
    raw15 >= -48 &&
    raw15 <= 56
  ) {
    from15Min = raw15 * 15;
  }

  if (fromSec != null && from15Min != null) {
    if (fromSec === 0 && from15Min !== 0) return from15Min;
    if (from15Min === 0 && fromSec !== 0) return fromSec;
    return fromSec;
  }
  return fromSec ?? from15Min;
}

function extractEntryTzOffsetMin(
  obj: Record<string, unknown>,
  envelopeZoneOffset?: number,
): number | null {
  const fromEnvelope = normalizeTzOffsetMin({ zoneOffsetSec: envelopeZoneOffset });
  const fromPayloadSec = normalizeTzOffsetMin({
    zoneOffsetSec: numField(obj, 'zone_offset', 'zoneOffset'),
  });
  const from15Min = normalizeTzOffsetMin({ tzIn15Min: numField(obj, 'timezone', 'tz') });

  // Prefer a valid non-zero offset over a firmware default-zero (0) across all three sources.
  const candidates = [fromEnvelope, fromPayloadSec, from15Min].filter(
    (v): v is number => v != null,
  );
  if (candidates.length === 0) return null;
  const nonZero = candidates.find((v) => v !== 0);
  return nonZero ?? candidates[0];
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
  if (
    typeof tzOffsetMin === 'number' &&
    Number.isFinite(tzOffsetMin) &&
    tzOffsetMin >= -720 &&
    tzOffsetMin <= 840
  ) {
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
  if (
    typeof tzOffsetMin === 'number' &&
    Number.isFinite(tzOffsetMin) &&
    tzOffsetMin >= -720 &&
    tzOffsetMin <= 840
  ) {
    const ts = Math.floor(epochSec);
    const localSec = ts + Math.round(tzOffsetMin) * 60;
    const rem = ((localSec % 3600) + 3600) % 3600;
    return ts - rem;
  }
  return floorToLocalHourSec(epochSec, fallbackTimeZone);
}

export function parseHeartRateSamples(entries: RawFitnessEntry[]): HeartRateSample[] {
  const map = new Map<number, HeartRateSample>();
  for (const entry of entries) {
    try {
      const obj = JSON.parse(entry.value) as Record<string, unknown>;
      const bpm = numField(obj, 'bpm', 'hr');
      const ts = numField(obj, 'time') ?? entry.time;
      if (bpm == null || bpm < 25 || bpm > 240 || !isValidEpochSec(ts)) continue;
      const tzOffsetMin = extractEntryTzOffsetMin(obj, entry.zoneOffset);
      map.set(Math.floor(ts), {
        timestamp: Math.floor(ts),
        bpm: Math.round(bpm),
        source: entry.key ?? 'heart_rate',
        ...(tzOffsetMin != null ? { tzOffsetMin } : {}),
      });
    } catch {
      // skip malformed row
    }
  }
  return [...map.values()].sort((a, b) => a.timestamp - b.timestamp);
}

export function parseRestingHeartRateSamples(
  entries: RawFitnessEntry[],
  timeZone = 'Asia/Taipei',
): RestingHrSample[] {
  const byDate = new Map<string, { sample: RestingHrSample; phone: boolean }>();
  for (const entry of entries) {
    try {
      const obj = JSON.parse(entry.value) as Record<string, unknown>;
      const bpm = numField(obj, 'bpm', 'hr');
      const ts = numField(obj, 'date_time', 'time') ?? entry.time;
      if (bpm == null || bpm < 30 || bpm > 130 || !isValidEpochSec(ts)) continue;
      const tzOffsetMin = extractEntryTzOffsetMin(obj, entry.zoneOffset);
      const date = formatDateWithTzOffset(ts, tzOffsetMin, timeZone);
      const phone = isPhoneStream(entry.sid);
      const existing = byDate.get(date);
      const sample: RestingHrSample = {
        timestamp: Math.floor(ts),
        date,
        bpm: Math.round(bpm),
        ...(tzOffsetMin != null ? { tzOffsetMin } : {}),
      };
      // Prefer wearable RHR over phone stream for the same date; break ties by latest timestamp.
      if (
        !existing ||
        (existing.phone && !phone) ||
        (existing.phone === phone && ts >= existing.sample.timestamp)
      ) {
        byDate.set(date, { sample, phone });
      }
    } catch {
      // skip malformed row
    }
  }
  return [...byDate.values()]
    .map((v) => v.sample)
    .sort((a, b) => a.date.localeCompare(b.date));
}

function fillAwakeGaps(rawStages: SleepStage[]): SleepStage[] {
  const sorted = [...rawStages].sort((a, b) => a.startTime - b.startTime);
  const out: SleepStage[] = [];
  for (let i = 0; i < sorted.length; i++) {
    if (i > 0) {
      const gap = sorted[i].startTime - sorted[i - 1].endTime;
      if (gap >= 60) {
        out.push({
          startTime: sorted[i - 1].endTime,
          endTime: sorted[i].startTime,
          stage: 5,
        });
      }
    }
    out.push(sorted[i]);
  }
  return out;
}

export function parseSleepSessions(entries: RawFitnessEntry[]): SleepSession[] {
  interface Candidate {
    session: SleepSession;
    phone: boolean;
  }
  const candidates: Candidate[] = [];

  for (const entry of entries) {
    if (entry.key && !SLEEP_KEYS.has(entry.key)) continue;
    try {
      const obj = JSON.parse(entry.value) as Record<string, unknown>;
      const rawItems = Array.isArray(obj.items) ? obj.items : [];
      const rawStages: SleepStage[] = [];

      for (const item of rawItems) {
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;
        const startTime = numField(rec, 'start_time', 'startTime');
        const endTime = numField(rec, 'end_time', 'endTime');
        const state = numField(rec, 'state', 'stage');
        if (
          startTime != null &&
          endTime != null &&
          startTime > 0 &&
          endTime > startTime &&
          state != null
        ) {
          rawStages.push({
            startTime: Math.floor(startTime),
            endTime: Math.floor(endTime),
            stage: Math.round(state),
          });
        }
      }

      const stages = fillAwakeGaps(rawStages);
      const rawStart = numField(obj, 'bedtime', 'start_time') ?? entry.time;
      const rawEnd = numField(obj, 'wake_up_time', 'end_time') ?? entry.time;
      if (!isValidEpochSec(rawStart) || !isValidEpochSec(rawEnd)) continue;
      const startTime = Math.floor(rawStart);
      const endTime = Math.floor(rawEnd);
      if (endTime <= startTime) continue;

      const rawBed = numField(obj, 'bed_timestamp');
      const rawOutBed = numField(obj, 'out_bed_timestamp');
      const inBedStartTs =
        rawBed != null && rawBed > 0 && rawBed <= startTime && startTime - rawBed <= 12 * 3600
          ? Math.floor(rawBed)
          : null;
      const inBedEndTs =
        rawOutBed != null && rawOutBed >= endTime && rawOutBed - endTime <= 12 * 3600
          ? Math.floor(rawOutBed)
          : null;
      const inBedStart = inBedStartTs ?? startTime;
      const inBedEnd = inBedEndTs ?? endTime;

      const stageSumMin = (code: number) =>
        stages.filter((s) => s.stage === code).reduce((a, s) => a + (s.endTime - s.startTime) / 60, 0);
      const rawDeep = numField(obj, 'sleep_deep_duration');
      const rawLight = numField(obj, 'sleep_light_duration');
      const rawRem = numField(obj, 'sleep_rem_duration');
      const rawAwake = numField(obj, 'sleep_awake_duration');
      const deepMin = Math.max(0, Math.round(rawDeep != null && rawDeep >= 0 ? rawDeep : stageSumMin(3)));
      const lightMin = Math.max(0, Math.round(rawLight != null && rawLight >= 0 ? rawLight : stageSumMin(2)));
      const remMin = Math.max(0, Math.round(rawRem != null && rawRem >= 0 ? rawRem : stageSumMin(4)));
      const awakeMin = Math.max(0, Math.round(rawAwake != null && rawAwake >= 0 ? rawAwake : stageSumMin(5)));

      // Note: `sleep_duration` in Mi Band 11 payloads is the user's target duration (e.g. 480m),
      // while `duration` is the actual sleep duration.
      const rawDuration = numField(obj, 'duration');
      const validDuration = rawDuration != null && rawDuration > 0 ? Math.round(rawDuration) : 0;
      const totalAsleepMin =
        validDuration ||
        deepMin + lightMin + remMin ||
        Math.max(0, Math.round((endTime - startTime) / 60) - awakeMin);

      const inBedMin = Math.max(totalAsleepMin, Math.round((inBedEnd - inBedStart) / 60));
      const reportedEff = numField(obj, 'sleep_efficiency');
      const efficiency =
        reportedEff != null && reportedEff >= 1 && reportedEff <= 100
          ? Math.round(reportedEff)
          : inBedMin > 0
            ? Math.min(100, Math.round((totalAsleepMin / inBedMin) * 100))
            : 0;

      const rawAvgHrv = numField(obj, 'avg_hrv', 'avgHrv');
      const avgHrvMs =
        rawAvgHrv != null && rawAvgHrv >= HRV_MS_MIN && rawAvgHrv <= HRV_MS_MAX
          ? Math.round(rawAvgHrv * 10) / 10
          : null;
      const rawMinHrv = numField(obj, 'min_hrv', 'minHrv');
      const minHrvMs =
        rawMinHrv != null && rawMinHrv >= HRV_MS_MIN && rawMinHrv <= HRV_MS_MAX
          ? Math.round(rawMinHrv * 10) / 10
          : null;
      const rawMaxHrv = numField(obj, 'max_hrv', 'maxHrv');
      const maxHrvMs =
        rawMaxHrv != null && rawMaxHrv >= HRV_MS_MIN && rawMaxHrv <= HRV_MS_MAX
          ? Math.round(rawMaxHrv * 10) / 10
          : null;
      const hrvAnalysisTimeSec = numField(obj, 'hrv_analysis_timestamp', 'hrvAnalysisTimestamp');
      const rawAvgHr = numField(obj, 'avg_hr', 'avgHr');
      const avgHr =
        rawAvgHr != null && rawAvgHr >= 25 && rawAvgHr <= 220 ? Math.round(rawAvgHr) : null;
      const rawBreathRate = numField(
        obj,
        'avg_breath_rate',
        'avgBreathRate',
        'breath_rate',
        'respiratory_rate',
        'avg_respiratory_rate',
      );
      const breathRate =
        rawBreathRate != null && rawBreathRate >= BREATH_RATE_MIN && rawBreathRate <= BREATH_RATE_MAX
          ? Math.round(rawBreathRate * 10) / 10
          : null;
      const rawBreathQuality = numField(
        obj,
        'breath_quality',
        'breathQuality',
        'sleep_breath_quality',
        'breathing_score',
        'breath_score',
      );
      const breathQuality =
        rawBreathQuality != null && rawBreathQuality >= 1 && rawBreathQuality <= 100
          ? Math.round(rawBreathQuality)
          : null;
      const tzIn15Min = numField(obj, 'timezone', 'tz');
      const tzOffsetMin = extractEntryTzOffsetMin(obj, entry.zoneOffset);

      candidates.push({
        session: {
          startTime,
          endTime,
          inBedStart,
          inBedEnd,
          inBedStartTs,
          inBedEndTs,
          durationMin: totalAsleepMin,
          deepMin,
          lightMin,
          remMin,
          awakeMin,
          efficiency,
          stages,
          avgHrvMs,
          minHrvMs,
          maxHrvMs,
          hrvAnalysisTimeSec:
            hrvAnalysisTimeSec != null && hrvAnalysisTimeSec > 0
              ? Math.floor(hrvAnalysisTimeSec)
              : null,
          avgHr,
          breathRate,
          breathQuality,
          tzIn15Min,
          tzOffsetMin,
        },
        phone: isPhoneStream(entry.sid),
      });
    } catch {
      // skip malformed sleep row
    }
  }

  if (candidates.length === 0) return [];

  const sleepOverlaps = (a: SleepSession, b: SleepSession): boolean => {
    const overlapSec = Math.min(a.endTime, b.endTime) - Math.max(a.startTime, b.startTime);
    if (overlapSec <= 0) return false;
    const minSpan = Math.max(1, Math.min(a.endTime - a.startTime, b.endTime - b.startTime));
    return overlapSec / minSpan >= 0.5 || Math.abs(a.startTime - b.startTime) <= 300;
  };

  const donateSignals = (target: SleepSession, donor: SleepSession): void => {
    if (target.avgHrvMs == null && donor.avgHrvMs != null) target.avgHrvMs = donor.avgHrvMs;
    if (target.minHrvMs == null && donor.minHrvMs != null) target.minHrvMs = donor.minHrvMs;
    if (target.maxHrvMs == null && donor.maxHrvMs != null) target.maxHrvMs = donor.maxHrvMs;
    if (target.hrvAnalysisTimeSec == null && donor.hrvAnalysisTimeSec != null) {
      target.hrvAnalysisTimeSec = donor.hrvAnalysisTimeSec;
    }
    if (target.avgHr == null && donor.avgHr != null) target.avgHr = donor.avgHr;
    if (target.breathRate == null && donor.breathRate != null) target.breathRate = donor.breathRate;
    if (target.breathQuality == null && donor.breathQuality != null) {
      target.breathQuality = donor.breathQuality;
    }
    if (target.tzOffsetMin == null && donor.tzOffsetMin != null) {
      target.tzOffsetMin = donor.tzOffsetMin;
    }
    if (target.tzIn15Min == null && donor.tzIn15Min != null) {
      target.tzIn15Min = donor.tzIn15Min;
    }
    if (
      target.inBedStartTs == null &&
      donor.inBedStartTs != null &&
      donor.inBedStartTs <= target.startTime &&
      Math.abs(donor.startTime - target.startTime) <= 600
    ) {
      target.inBedStartTs = donor.inBedStartTs;
      target.inBedStart = donor.inBedStartTs;
    }
    if (
      target.inBedEndTs == null &&
      donor.inBedEndTs != null &&
      donor.inBedEndTs >= target.endTime &&
      Math.abs(donor.endTime - target.endTime) <= 600
    ) {
      target.inBedEndTs = donor.inBedEndTs;
      target.inBedEnd = donor.inBedEndTs;
    }
  };

  const mergeCluster = (cluster: Candidate[]): SleepSession => {
    const ranked = [...cluster].sort((a, b) => {
      if (a.phone !== b.phone) return a.phone ? 1 : -1;
      const aHasStages =
        a.session.deepMin + a.session.lightMin + a.session.remMin > 0 || a.session.stages.length > 0
          ? 1
          : 0;
      const bHasStages =
        b.session.deepMin + b.session.lightMin + b.session.remMin > 0 || b.session.stages.length > 0
          ? 1
          : 0;
      if (aHasStages !== bHasStages) return bHasStages - aHasStages;
      // When durations differ materially (> 15%), never let a short HRV fragment truncate a full night.
      const maxDur = Math.max(a.session.durationMin, b.session.durationMin, 1);
      const durDiffRatio = Math.abs(a.session.durationMin - b.session.durationMin) / maxDur;
      if (durDiffRatio > 0.15) return b.session.durationMin - a.session.durationMin;
      const aDetailed = a.session.stages.length > 0 ? 1 : 0;
      const bDetailed = b.session.stages.length > 0 ? 1 : 0;
      if (aDetailed !== bDetailed) return bDetailed - aDetailed;
      const aHasHrv = a.session.avgHrvMs != null ? 1 : 0;
      const bHasHrv = b.session.avgHrvMs != null ? 1 : 0;
      if (aHasHrv !== bHasHrv) return bHasHrv - aHasHrv;
      return b.session.durationMin - a.session.durationMin;
    });

    const primary = { ...ranked[0].session };
    for (let i = 1; i < ranked.length; i++) {
      const donor = ranked[i].session;
      donateSignals(primary, donor);
      if (
        primary.deepMin + primary.lightMin + primary.remMin === 0 &&
        donor.deepMin + donor.lightMin + donor.remMin > 0
      ) {
        primary.deepMin = donor.deepMin;
        primary.lightMin = donor.lightMin;
        primary.remMin = donor.remMin;
        primary.awakeMin = donor.awakeMin;
        if (donor.efficiency > 0) primary.efficiency = donor.efficiency;
        if (donor.durationMin > primary.durationMin) {
          primary.durationMin = donor.durationMin;
          primary.startTime = Math.min(primary.startTime, donor.startTime);
          primary.endTime = Math.max(primary.endTime, donor.endTime);
        }
      }
      if (primary.stages.length === 0 && donor.stages.length > 0) primary.stages = donor.stages;
    }
    return primary;
  };

  const hasStages = (s: SleepSession): boolean =>
    s.deepMin + s.lightMin + s.remMin > 0 || s.stages.length > 0;

  const mergedSpanSec = (intervals: Array<{ start: number; end: number }>): number => {
    const valid = intervals
      .filter((iv) => iv.end > iv.start)
      .sort((a, b) => a.start - b.start);
    if (valid.length === 0) return 0;
    let total = 0;
    let curStart = valid[0].start;
    let curEnd = valid[0].end;
    for (let i = 1; i < valid.length; i++) {
      if (valid[i].start <= curEnd) {
        curEnd = Math.max(curEnd, valid[i].end);
      } else {
        total += curEnd - curStart;
        curStart = valid[i].start;
        curEnd = valid[i].end;
      }
    }
    return total + (curEnd - curStart);
  };

  const donateStagesIfMissing = (target: SleepSession, donor: SleepSession): void => {
    if (
      target.deepMin + target.lightMin + target.remMin === 0 &&
      donor.deepMin + donor.lightMin + donor.remMin > 0
    ) {
      target.deepMin = donor.deepMin;
      target.lightMin = donor.lightMin;
      target.remMin = donor.remMin;
      target.awakeMin = donor.awakeMin;
      if (donor.efficiency > 0) target.efficiency = donor.efficiency;
      if (donor.durationMin > target.durationMin) {
        target.durationMin = donor.durationMin;
        target.startTime = Math.min(target.startTime, donor.startTime);
        target.endTime = Math.max(target.endTime, donor.endTime);
      }
    }
    if (target.stages.length === 0 && donor.stages.length > 0) target.stages = donor.stages;
  };

  const clusterGroup = (items: Candidate[]): SleepSession[] => {
    if (items.length === 0) return [];
    // Detect spanning summaries that bridge >= 2 strictly disjoint shorter segments covering
    // >= 50% of its span with comparable combined duration and without sacrificing stages.
    const sorted = [...items].sort((a, b) => a.session.startTime - b.session.startTime);
    const spanningIdx = new Set<number>();
    for (let i = 0; i < sorted.length; i++) {
      const s = sorted[i].session;
      const sSpan = Math.max(1, s.endTime - s.startTime);
      const covered = sorted
        .map((c, idx) => ({ c, idx }))
        .filter(
          ({ c, idx }) =>
            idx !== i &&
            c.session.endTime - c.session.startTime < sSpan &&
            Math.min(s.endTime, c.session.endTime) - Math.max(s.startTime, c.session.startTime) > 0,
        );
      if (covered.length < 2) continue;
      const disjoint: SleepSession[] = [];
      for (const { c } of covered) {
        const hasAnyOverlap = disjoint.some(
          (d) => Math.min(d.endTime, c.session.endTime) > Math.max(d.startTime, c.session.startTime),
        );
        if (!hasAnyOverlap) {
          disjoint.push(c.session);
        }
      }
      if (disjoint.length < 2) continue;
      const coveredSec = mergedSpanSec(
        disjoint.map((seg) => ({
          start: Math.max(s.startTime, seg.startTime),
          end: Math.min(s.endTime, seg.endTime),
        })),
      );
      const combinedDurationMin = disjoint.reduce((sum, seg) => sum + seg.durationMin, 0);
      const sStaged = hasStages(s);
      const disjointStaged = disjoint.some((seg) => hasStages(seg));
      if (
        coveredSec / sSpan >= 0.5 &&
        combinedDurationMin >= s.durationMin * 0.8 &&
        (!sStaged || disjointStaged)
      ) {
        spanningIdx.add(i);
      }
    }

    const clusters: Candidate[][] = [];
    for (let i = 0; i < sorted.length; i++) {
      if (spanningIdx.has(i)) continue;
      const item = sorted[i];
      let matchedCluster: Candidate[] | null = null;
      for (const cluster of clusters) {
        if (cluster.some(({ session: other }) => sleepOverlaps(item.session, other))) {
          matchedCluster = cluster;
          break;
        }
      }
      if (matchedCluster) matchedCluster.push(item);
      else clusters.push([item]);
    }

    const mergedGroup = clusters.map(mergeCluster);
    for (const idx of spanningIdx) {
      const donor = sorted[idx].session;
      for (const seg of mergedGroup) {
        if (Math.min(seg.endTime, donor.endTime) - Math.max(seg.startTime, donor.startTime) > 0) {
          donateSignals(seg, donor);
        }
      }
    }
    return mergedGroup;
  };

  // Cluster wearable rows first so a spanning phone mirror can never bridge disjoint wearable segments.
  const wearableSessions = clusterGroup(candidates.filter((c) => !c.phone));
  const survivingPhone: Candidate[] = [];
  for (const pc of candidates.filter((c) => c.phone)) {
    const p = pc.session;
    const pSpan = Math.max(1, p.endTime - p.startTime);
    let coveredSec = 0;
    const overlappingWearables: SleepSession[] = [];
    for (const w of wearableSessions) {
      const ov = Math.min(p.endTime, w.endTime) - Math.max(p.startTime, w.startTime);
      if (ov > 0 || Math.abs(p.startTime - w.startTime) <= 300) {
        coveredSec += Math.max(0, ov);
        overlappingWearables.push(w);
      }
    }
    if (
      overlappingWearables.length > 0 &&
      (coveredSec / pSpan >= 0.5 ||
        overlappingWearables.some((w) => Math.abs(p.startTime - w.startTime) <= 300))
    ) {
      for (const w of overlappingWearables) donateSignals(w, p);
      if (overlappingWearables.length === 1) {
        donateStagesIfMissing(overlappingWearables[0], p);
      }
    } else {
      survivingPhone.push(pc);
    }
  }
  const phoneSessions = clusterGroup(survivingPhone);
  return [...wearableSessions, ...phoneSessions].sort((a, b) => a.startTime - b.startTime);
}

export function parseSpO2Samples(entries: RawFitnessEntry[]): SpO2Sample[] {
  const map = new Map<number, SpO2Sample>();
  for (const entry of entries) {
    try {
      const obj = JSON.parse(entry.value) as Record<string, unknown>;
      const val = numField(obj, 'spo2', 'value');
      const ts = numField(obj, 'time') ?? entry.time;
      if (val == null || val < 70 || val > 100 || !isValidEpochSec(ts)) continue;
      const tzOffsetMin = extractEntryTzOffsetMin(obj, entry.zoneOffset);
      map.set(Math.floor(ts), {
        timestamp: Math.floor(ts),
        value: Math.round(val),
        ...(tzOffsetMin != null ? { tzOffsetMin } : {}),
      });
    } catch {
      // skip malformed row
    }
  }
  return [...map.values()].sort((a, b) => a.timestamp - b.timestamp);
}

/**
 * Parses Xiaomi Mi Fitness `stress` and `single_stress` readings (1–100 scale).
 * Rejects 0/255 sentinel values and prefers wearable readings over phone mirrors at identical timestamps.
 */
export function parseStressSamples(entries: RawFitnessEntry[]): StressSample[] {
  const byTs = new Map<number, { sample: StressSample; phone: boolean }>();
  for (const entry of entries) {
    try {
      const obj = JSON.parse(entry.value) as Record<string, unknown>;
      const val = numField(obj, 'stress', 'value', 'score');
      const ts = numField(obj, 'time') ?? entry.time;
      if (val == null || val < 1 || val > 100 || !isValidEpochSec(ts)) continue;
      const floored = Math.floor(ts);
      const phone = isPhoneStream(entry.sid);
      const tzOffsetMin = extractEntryTzOffsetMin(obj, entry.zoneOffset);
      const existing = byTs.get(floored);
      if (!existing || (existing.phone && !phone) || existing.phone === phone) {
        byTs.set(floored, {
          sample: {
            timestamp: floored,
            value: Math.round(val),
            source: entry.key ?? 'stress',
            ...(tzOffsetMin != null ? { tzOffsetMin } : {}),
          },
          phone,
        });
      }
    } catch {
      // skip malformed row
    }
  }
  return [...byTs.values()]
    .map((v) => v.sample)
    .sort((a, b) => a.timestamp - b.timestamp);
}

function aggregateHourlyMetric(
  entries: RawFitnessEntry[],
  fieldNames: string[],
  timeZone?: string,
): Array<{ timestamp: number; total: number; tzOffsetMin?: number }> {
  // Partition both hardware wearable and phone streams by `sid` per local-hour bucket so
  // distinct sources never double-count, and an off-wrist `0` heartbeat never wipes phone steps.
  const buckets = new Map<
    number,
    {
      wearableBySid: Map<string, Map<number, number>>;
      phoneBySid: Map<string, Map<number, number>>;
      tzOffsetMin?: number;
    }
  >();

  for (const entry of entries) {
    try {
      const obj = JSON.parse(entry.value) as Record<string, unknown>;
      const val = numField(obj, ...fieldNames);
      const ts = numField(obj, 'time') ?? entry.time;
      if (val == null || val < 0 || !isValidEpochSec(ts)) continue;
      const t = Math.floor(ts);
      const tzOffsetMin = extractEntryTzOffsetMin(obj, entry.zoneOffset);
      const hourTs = floorToLocalHourWithOffset(t, tzOffsetMin, timeZone);
      let bucket = buckets.get(hourTs);
      if (!bucket) {
        bucket = { wearableBySid: new Map(), phoneBySid: new Map() };
        buckets.set(hourTs, bucket);
      }
      if (tzOffsetMin != null && bucket.tzOffsetMin == null) {
        bucket.tzOffsetMin = tzOffsetMin;
      }
      const sidKey = (entry.sid ?? '').trim();
      const targetMap = isPhoneStream(entry.sid) ? bucket.phoneBySid : bucket.wearableBySid;
      let stream = targetMap.get(sidKey);
      if (!stream) {
        stream = new Map();
        targetMap.set(sidKey, stream);
      }
      stream.set(t, Math.max(stream.get(t) ?? 0, Math.round(val)));
    } catch {
      // skip malformed row
    }
  }

  const out: Array<{ timestamp: number; total: number; tzOffsetMin?: number }> = [];
  for (const [hourTs, bucket] of buckets.entries()) {
    let bestWearableTotal = 0;
    for (const stream of bucket.wearableBySid.values()) {
      let sum = 0;
      for (const v of stream.values()) sum += v;
      if (sum > bestWearableTotal) bestWearableTotal = sum;
    }
    let bestPhoneTotal = 0;
    for (const stream of bucket.phoneBySid.values()) {
      let sum = 0;
      for (const v of stream.values()) sum += v;
      if (sum > bestPhoneTotal) bestPhoneTotal = sum;
    }
    const total = bestWearableTotal > 0 ? bestWearableTotal : bestPhoneTotal;
    out.push({
      timestamp: hourTs,
      total,
      ...(bucket.tzOffsetMin != null ? { tzOffsetMin: bucket.tzOffsetMin } : {}),
    });
  }
  return out.sort((a, b) => a.timestamp - b.timestamp);
}

export function parseStepsRecords(entries: RawFitnessEntry[], timeZone?: string): StepsRecord[] {
  return aggregateHourlyMetric(entries, ['steps', 'step'], timeZone).map(
    ({ timestamp, total, tzOffsetMin }) => ({
      timestamp,
      steps: total,
      ...(tzOffsetMin != null ? { tzOffsetMin } : {}),
    }),
  );
}

export function parseCaloriesRecords(
  entries: RawFitnessEntry[],
  timeZone?: string,
): CaloriesRecord[] {
  return aggregateHourlyMetric(entries, ['calories', 'calorie', 'cal'], timeZone).map(
    ({ timestamp, total, tzOffsetMin }) => ({
      timestamp,
      calories: total,
      ...(tzOffsetMin != null ? { tzOffsetMin } : {}),
    }),
  );
}

function workoutRichnessScore(record: WorkoutRecord, phone: boolean): number {
  let score = phone ? 0 : 100;
  if (record.avgHr != null) score += 10;
  if (record.maxHr != null) score += 5;
  if (record.distanceM != null) score += 8;
  if (record.calories != null) score += 5;
  if (record.avgPaceSecPerKm != null) score += 5;
  if (record.steps != null) score += 3;
  if (record.elevationGainM != null || record.elevationLossM != null) score += 4;
  if (record.aerobicEffect != null || record.anaerobicEffect != null) score += 4;
  if (record.recoveryTimeHours != null) score += 2;
  if (record.avgStrideCm != null || record.avgGroundContactMs != null) score += 3;
  if (
    record.zonesSec.warmup +
      record.zonesSec.fatBurn +
      record.zonesSec.aerobic +
      record.zonesSec.anaerobic +
      record.zonesSec.extreme >
    0
  ) {
    score += 10;
  }
  return score;
}

function donateWorkoutSignals<T extends WorkoutRecord>(target: T, donor: T): void {
  if (target.elevationGainM == null && donor.elevationGainM != null) {
    target.elevationGainM = donor.elevationGainM;
  }
  if (target.elevationLossM == null && donor.elevationLossM != null) {
    target.elevationLossM = donor.elevationLossM;
  }
  if (target.aerobicEffect == null && donor.aerobicEffect != null) {
    target.aerobicEffect = donor.aerobicEffect;
  }
  if (target.anaerobicEffect == null && donor.anaerobicEffect != null) {
    target.anaerobicEffect = donor.anaerobicEffect;
  }
  if (target.recoveryTimeHours == null && donor.recoveryTimeHours != null) {
    target.recoveryTimeHours = donor.recoveryTimeHours;
  }
  if (target.avgStrideCm == null && donor.avgStrideCm != null) {
    target.avgStrideCm = donor.avgStrideCm;
  }
  if (target.avgGroundContactMs == null && donor.avgGroundContactMs != null) {
    target.avgGroundContactMs = donor.avgGroundContactMs;
  }
  if (target.tzOffsetMin == null && donor.tzOffsetMin != null) {
    target.tzOffsetMin = donor.tzOffsetMin;
  }
}

function parseElevationMeters(raw: number | null): number | null {
  if (raw == null || !Number.isFinite(raw) || raw < 0 || raw > 10000) return null;
  return Math.round(raw * 10) / 10;
}

function parseTrainingEffect(raw: number | null): number | null {
  if (raw == null || !Number.isFinite(raw) || raw <= 0 || raw > 5.0) return null;
  const rounded = Math.round(raw * 10) / 10;
  return rounded > 0 ? rounded : null;
}

function parseStrideCm(raw: number | null): number | null {
  if (raw == null || !Number.isFinite(raw)) return null;
  // Unambiguously normalize meters (0.3–2.5 m) vs centimeters (30–250 cm)
  if (raw >= 0.3 && raw <= 2.5) return Math.round(raw * 100);
  if (raw >= 30 && raw <= 250) return Math.round(raw);
  return null;
}

export function parseSportRecords(rawList: RawSportRecord[]): WorkoutRecord[] {
  const deduped = new Map<string, { record: WorkoutRecord; richness: number }>();

  for (const item of rawList) {
    try {
      const obj = (
        typeof item.value === 'string' ? JSON.parse(item.value) : item.value
      ) as Record<string, unknown>;
      const startRaw = numField(obj, 'start_time', 'time') ?? item.time;
      const endRaw = numField(obj, 'end_time');
      const durRaw = numField(obj, 'duration');
      if (!isValidEpochSec(startRaw)) continue;

      const startTime = Math.floor(startRaw);
      const rawDuration =
        durRaw != null && durRaw > 0
          ? durRaw
          : endRaw != null && endRaw > startTime
            ? endRaw - startTime
            : 0;
      const durationSec = Number.isFinite(rawDuration) ? Math.round(rawDuration) : 0;
      if (startTime <= 0 || durationSec <= 0) continue;

      const endTime = Math.floor(endRaw != null && endRaw > startTime ? endRaw : startTime + durationSec);
      const sportKey = (item.key || item.category || 'workout').trim();
      const category = (item.category || item.key || 'workout').trim();

      const distanceRaw = numField(obj, 'distance');
      const caloriesRaw = numField(obj, 'calories');
      const avgHrRaw = numField(obj, 'avg_hrm', 'avg_hr');
      const maxHrRaw = numField(obj, 'max_hrm', 'max_hr');
      const minHrRaw = numField(obj, 'min_hrm', 'min_hr');
      const avgPaceRaw = numField(obj, 'avg_pace');
      const maxSpeedRaw = numField(obj, 'max_speed');
      const stepsRaw = numField(obj, 'steps');
      const avgCadenceRaw = numField(obj, 'avg_cadence');
      const sportTypeRaw = numField(obj, 'sport_type');

      const elevationGainM = parseElevationMeters(
        numField(obj, 'rise_height', 'elevation_gain', 'total_ascent', 'ascent'),
      );
      const elevationLossM = parseElevationMeters(
        numField(obj, 'fall_height', 'elevation_loss', 'total_descent', 'descent'),
      );
      const aerobicEffect = parseTrainingEffect(
        numField(obj, 'aerobic_effect', 'aerobic_train_effect', 'train_effect', 'training_effect'),
      );
      const anaerobicEffect = parseTrainingEffect(
        numField(obj, 'anaerobic_effect', 'anaerobic_train_effect'),
      );
      const recRaw = numField(obj, 'recover_time', 'recovery_time');
      const recRounded = recRaw != null && Number.isFinite(recRaw) ? Math.round(recRaw) : null;
      const recoveryTimeHours =
        recRounded != null && recRounded >= 1 && recRounded <= 168 ? recRounded : null;
      const avgStrideCm = parseStrideCm(
        numField(obj, 'avg_stride', 'avg_stride_length', 'stride_length'),
      );
      const gctRaw = numField(obj, 'avg_ground_contact_time', 'ground_contact_time', 'avg_gct');
      const avgGroundContactMs =
        gctRaw != null && gctRaw >= 100 && gctRaw <= 600 ? Math.round(gctRaw) : null;
      const tzOffsetMin = extractEntryTzOffsetMin(obj, item.zoneOffset);

      const record: WorkoutRecord = {
        startTime,
        endTime,
        sportKey,
        category,
        sportType: sportTypeRaw != null ? Math.round(sportTypeRaw) : null,
        durationSec,
        distanceM: distanceRaw != null && distanceRaw > 0 ? Math.round(distanceRaw) : null,
        calories: caloriesRaw != null && caloriesRaw > 0 ? Math.round(caloriesRaw) : null,
        avgHr: avgHrRaw != null && avgHrRaw >= 25 && avgHrRaw <= 240 ? Math.round(avgHrRaw) : null,
        maxHr: maxHrRaw != null && maxHrRaw >= 25 && maxHrRaw <= 240 ? Math.round(maxHrRaw) : null,
        minHr: minHrRaw != null && minHrRaw >= 25 && minHrRaw <= 240 ? Math.round(minHrRaw) : null,
        avgPaceSecPerKm: avgPaceRaw != null && avgPaceRaw > 0 ? Math.round(avgPaceRaw) : null,
        maxSpeedKmh: maxSpeedRaw != null && maxSpeedRaw > 0 ? Math.round(maxSpeedRaw * 10) / 10 : null,
        steps: stepsRaw != null && stepsRaw > 0 ? Math.round(stepsRaw) : null,
        avgCadence: avgCadenceRaw != null && avgCadenceRaw > 0 ? Math.round(avgCadenceRaw) : null,
        zonesSec: {
          warmup: Math.max(0, Math.round(numField(obj, 'hrm_warm_up_duration') ?? 0)),
          fatBurn: Math.max(0, Math.round(numField(obj, 'hrm_fat_burning_duration') ?? 0)),
          aerobic: Math.max(0, Math.round(numField(obj, 'hrm_aerobic_duration') ?? 0)),
          anaerobic: Math.max(0, Math.round(numField(obj, 'hrm_anaerobic_duration') ?? 0)),
          extreme: Math.max(0, Math.round(numField(obj, 'hrm_extreme_duration') ?? 0)),
        },
        elevationGainM,
        elevationLossM,
        aerobicEffect,
        anaerobicEffect,
        recoveryTimeHours,
        avgStrideCm,
        avgGroundContactMs,
        tzOffsetMin,
      };

      const key = `${startTime}:${sportKey}`;
      const richness = workoutRichnessScore(record, isPhoneStream(item.sid));
      const existing = deduped.get(key);
      if (!existing || richness > existing.richness) {
        if (existing) donateWorkoutSignals(record, existing.record);
        deduped.set(key, { record, richness });
      } else {
        donateWorkoutSignals(existing.record, record);
      }
    } catch {
      // skip malformed sport record
    }
  }

  // Cluster overlapping wearable/app workout mirrors (e.g. `outdoor_running` at t vs `running` at t+2)
  // and keep the highest-richness entry per cluster.
  const candidates = [...deduped.values()].sort((a, b) => a.record.startTime - b.record.startTime);
  const clusters: Array<Array<{ record: WorkoutRecord; richness: number }>> = [];
  for (const item of candidates) {
    let matched: Array<{ record: WorkoutRecord; richness: number }> | null = null;
    for (const cluster of clusters) {
      const overlaps = cluster.some(({ record: other }) => {
        const overlapSec =
          Math.min(item.record.endTime, other.endTime) -
          Math.max(item.record.startTime, other.startTime);
        if (overlapSec <= 0) return false;
        const minSpan = Math.max(
          1,
          Math.min(item.record.endTime - item.record.startTime, other.endTime - other.startTime),
        );
        return overlapSec / minSpan >= 0.8;
      });
      if (overlaps) {
        matched = cluster;
        break;
      }
    }
    if (matched) matched.push(item);
    else clusters.push([item]);
  }

  return clusters
    .map((cluster) => {
      const ranked = [...cluster].sort(
        (a, b) =>
          b.richness - a.richness || b.record.durationSec - a.record.durationSec,
      );
      const winner = { ...ranked[0].record };
      for (let i = 1; i < ranked.length; i++) {
        donateWorkoutSignals(winner, ranked[i].record);
      }
      return winner;
    })
    .sort((a, b) => b.startTime - a.startTime);
}

/**
 * Deduplicates overlapping stored workout rows synced across separate runs (e.g. a phone
 * mirror saved under `(t+2, 'running')` before the wearable record arrives under
 * `(t, 'outdoor_running')`), keeping the richest entry per >= 80% overlapping cluster.
 */
export function dedupeStoredWorkouts<T extends WorkoutRecord>(rows: T[]): T[] {
  if (rows.length <= 1) return [...rows];
  const ranked = [...rows]
    .map((record) => ({
      record,
      richness: workoutRichnessScore(record, false),
    }))
    .sort((a, b) => a.record.startTime - b.record.startTime);

  const clusters: Array<Array<{ record: T; richness: number }>> = [];
  for (const item of ranked) {
    const itemEnd =
      item.record.endTime > item.record.startTime
        ? item.record.endTime
        : item.record.startTime + Math.max(1, item.record.durationSec);
    let matched: Array<{ record: T; richness: number }> | null = null;
    for (const cluster of clusters) {
      const overlaps = cluster.some(({ record: other }) => {
        const otherEnd =
          other.endTime > other.startTime
            ? other.endTime
            : other.startTime + Math.max(1, other.durationSec);
        const overlapSec =
          Math.min(itemEnd, otherEnd) - Math.max(item.record.startTime, other.startTime);
        if (overlapSec <= 0) return false;
        const minSpan = Math.max(
          1,
          Math.min(itemEnd - item.record.startTime, otherEnd - other.startTime),
        );
        return overlapSec / minSpan >= 0.8;
      });
      if (overlaps) {
        matched = cluster;
        break;
      }
    }
    if (matched) matched.push(item);
    else clusters.push([item]);
  }

  return clusters
    .map((cluster) => {
      const sortedCluster = [...cluster].sort(
        (a, b) =>
          b.richness - a.richness || b.record.durationSec - a.record.durationSec,
      );
      const winner = { ...sortedCluster[0].record };
      for (let i = 1; i < sortedCluster.length; i++) {
        donateWorkoutSignals(winner, sortedCluster[i].record);
      }
      return winner;
    })
    .sort((a, b) => b.startTime - a.startTime);
}

export interface RawMiSourceEntry {
  model?: unknown;
  status?: unknown;
  create_time?: unknown;
  update_time?: unknown;
}

const PUBLIC_WEARABLE_MODEL_RE = /^[a-z][a-z0-9_-]{1,20}\.[a-z][a-z0-9_-]{1,20}\.[a-z0-9_-]{1,32}$/;

/**
 * Validates and normalizes a public Xiaomi wearable model code (e.g. `miwear.watch.q66gln`).
 * Rejects virtual Mi Fitness phone/app/manual sources and any numeric DID, MAC, SN, or free-form alias.
 */
export function sanitizeDeviceModel(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const cleaned = raw.trim().toLowerCase();
  if (!cleaned || cleaned.length > 48) return null;
  if (
    cleaned.startsWith('mihlth.xiaomi.fitness.') ||
    cleaned.startsWith('hlth.gen_') ||
    cleaned.endsWith('.phone') ||
    cleaned.endsWith('.app') ||
    cleaned.endsWith('.manually')
  ) {
    return null;
  }
  if (!PUBLIC_WEARABLE_MODEL_RE.test(cleaned)) return null;
  return cleaned;
}

/**
 * Picks the primary wearable model from `/app/v1/source/get_source_list` entries.
 * Only inspects public `model`, `status`, and timestamps — ignores `detail`, SN, MAC, DID, and aliases.
 */
export function parsePrimaryWearableModel(sources: RawMiSourceEntry[]): string | null {
  let best: { model: string; active: boolean; updatedAt: number } | null = null;
  for (const item of sources) {
    const model = sanitizeDeviceModel(item?.model);
    if (!model) continue;
    const active = Number(item?.status) === 1;
    const updatedAt = Math.max(Number(item?.update_time ?? 0) || 0, Number(item?.create_time ?? 0) || 0);
    if (
      !best ||
      (active && !best.active) ||
      (active === best.active && updatedAt > best.updatedAt)
    ) {
      best = { model, active, updatedAt };
    }
  }
  return best?.model ?? null;
}
