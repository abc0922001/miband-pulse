import {
  clusterAndMergeWorkouts,
  dedupeSleepRecords,
  donateSleepSignals,
  donateSleepStagesIfMissing,
  donateWorkoutSignals,
  workoutRichnessScore,
} from '../domain/dedupe.js';
import {
  floorToLocalHourSec,
  floorToLocalHourWithOffset,
  formatDateInTz,
  formatDateWithTzOffset,
} from '../time/index.js';
import {
  parsePrimaryWearableModel,
  type RawMiSourceEntry,
  sanitizeDeviceModel,
} from './deviceModels.js';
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

export {
  floorToLocalHourSec,
  floorToLocalHourWithOffset,
  formatDateInTz,
  formatDateWithTzOffset,
  parsePrimaryWearableModel,
  sanitizeDeviceModel,
};
export type { RawMiSourceEntry };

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

  // Cluster wearable rows first so a spanning phone mirror can never bridge disjoint wearable segments.
  const wearableSessions = dedupeSleepRecords(
    candidates.filter((c) => !c.phone).map((c) => c.session),
  );
  const survivingPhone: SleepSession[] = [];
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
      for (const w of overlappingWearables) donateSleepSignals(w, p);
      if (overlappingWearables.length === 1) {
        donateSleepStagesIfMissing(overlappingWearables[0], p);
      }
    } else {
      survivingPhone.push(p);
    }
  }
  const phoneSessions = dedupeSleepRecords(survivingPhone);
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
  return clusterAndMergeWorkouts([...deduped.values()]);
}

export { dedupeStoredWorkouts } from '../domain/dedupe.js';
