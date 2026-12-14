import { formatDateWithTzOffset } from '../time/index.js';
import type {
  CaloriesRecord,
  HeartRateSample,
  RestingHrSample,
  SleepSession,
  SleepStage,
  SpO2Sample,
  StepsRecord,
  StressSample,
  WorkoutHrZonesSec,
  WorkoutRecord,
} from '../domain/types.js';
import type { StoredSleepRow, StoredWorkoutRow } from './types.js';

export interface RawSleepSqlRow {
  start_ts: number;
  end_ts: number;
  date: string;
  duration_min: number;
  deep_min: number;
  light_min: number;
  rem_min: number;
  awake_min: number;
  efficiency: number;
  stages_json: string;
  avg_hrv: number | null;
  min_hrv: number | null;
  max_hrv: number | null;
  hrv_ts: number | null;
  avg_hr: number | null;
  in_bed_start_ts?: number | null;
  in_bed_end_ts?: number | null;
  breath_rate?: number | null;
  breath_quality?: number | null;
  tz_offset_min?: number | null;
}

export interface RawWorkoutSqlRow {
  start_ts: number;
  end_ts: number;
  date: string;
  sport_key: string;
  category: string;
  sport_type: number | null;
  duration_sec: number;
  distance_m: number | null;
  calories: number | null;
  avg_hr: number | null;
  max_hr: number | null;
  min_hr: number | null;
  avg_pace: number | null;
  max_speed: number | null;
  steps: number | null;
  avg_cadence: number | null;
  zones_json: string;
  elevation_gain_m?: number | null;
  elevation_loss_m?: number | null;
  aerobic_effect?: number | null;
  anaerobic_effect?: number | null;
  recovery_time_hours?: number | null;
  avg_stride_cm?: number | null;
  avg_ground_contact_ms?: number | null;
  tz_offset_min?: number | null;
}

export const EMPTY_WORKOUT_ZONES: WorkoutHrZonesSec = {
  warmup: 0,
  fatBurn: 0,
  aerobic: 0,
  anaerobic: 0,
  extreme: 0,
};

export function mapSleepRow(r: RawSleepSqlRow): StoredSleepRow {
  let stages: SleepStage[] = [];
  try {
    const parsed: unknown = JSON.parse(r.stages_json);
    stages = Array.isArray(parsed) ? (parsed as SleepStage[]) : [];
  } catch {
    stages = [];
  }
  return {
    startTime: r.start_ts,
    endTime: r.end_ts,
    date: r.date,
    durationMin: r.duration_min,
    deepMin: r.deep_min,
    lightMin: r.light_min,
    remMin: r.rem_min,
    awakeMin: r.awake_min,
    efficiency: r.efficiency,
    stages,
    avgHrvMs: r.avg_hrv,
    minHrvMs: r.min_hrv,
    maxHrvMs: r.max_hrv,
    hrvAnalysisTimeSec: r.hrv_ts,
    avgHr: r.avg_hr,
    inBedStartTs: r.in_bed_start_ts ?? null,
    inBedEndTs: r.in_bed_end_ts ?? null,
    breathRate: r.breath_rate ?? null,
    breathQuality: r.breath_quality ?? null,
    tzOffsetMin: r.tz_offset_min ?? null,
  };
}

export function mapWorkoutRow(r: RawWorkoutSqlRow): StoredWorkoutRow {
  let zonesSec: WorkoutHrZonesSec = { ...EMPTY_WORKOUT_ZONES };
  try {
    const parsed: unknown = JSON.parse(r.zones_json);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      zonesSec = { ...EMPTY_WORKOUT_ZONES, ...(parsed as Partial<WorkoutHrZonesSec>) };
    }
  } catch {
    // keep default zeros
  }
  return {
    startTime: r.start_ts,
    endTime: r.end_ts,
    date: r.date,
    sportKey: r.sport_key,
    category: r.category,
    sportType: r.sport_type,
    durationSec: r.duration_sec,
    distanceM: r.distance_m,
    calories: r.calories,
    avgHr: r.avg_hr,
    maxHr: r.max_hr,
    minHr: r.min_hr,
    avgPaceSecPerKm: r.avg_pace,
    maxSpeedKmh: r.max_speed,
    steps: r.steps,
    avgCadence: r.avg_cadence,
    zonesSec,
    elevationGainM: r.elevation_gain_m ?? null,
    elevationLossM: r.elevation_loss_m ?? null,
    aerobicEffect: r.aerobic_effect ?? null,
    anaerobicEffect: r.anaerobic_effect ?? null,
    recoveryTimeHours: r.recovery_time_hours ?? null,
    avgStrideCm: r.avg_stride_cm ?? null,
    avgGroundContactMs: r.avg_ground_contact_ms ?? null,
    tzOffsetMin: r.tz_offset_min ?? null,
  };
}

export interface UpsertSpec {
  prefixSql: string;
  suffixSql: string;
  colsPerRow: number;
  singleRowSql: string;
}

const EMPTY_WORKOUT_ZONES_JSON = JSON.stringify(EMPTY_WORKOUT_ZONES);

function workoutZonesHasSignal(zones: WorkoutHrZonesSec): boolean {
  return zones.warmup + zones.fatBurn + zones.aerobic + zones.anaerobic + zones.extreme > 0;
}

function makeUpsertSpec(
  table: string,
  cols: readonly string[],
  conflictCols: readonly string[],
  updateClause: string,
  multiUser: boolean,
): UpsertSpec {
  const allCols = multiUser ? ['user_id', ...cols] : [...cols];
  const allConflict = multiUser ? ['user_id', ...conflictCols] : [...conflictCols];
  const prefixSql = `INSERT INTO ${table} (${allCols.join(', ')}) VALUES`;
  const suffixSql = `ON CONFLICT(${allConflict.join(', ')}) DO UPDATE SET ${updateClause}`;
  const placeholders = `(${allCols.map(() => '?').join(', ')})`;
  return {
    prefixSql,
    suffixSql,
    colsPerRow: allCols.length,
    singleRowSql: `${prefixSql} ${placeholders} ${suffixSql}`,
  };
}

// Guard expression: incoming sleep row may replace core sleep geometry (end_ts/duration/date)
// only when it is non-empty, does not downgrade a staged row to an unstaged fragment, and
// does not truncate a stored full-night sleep by more than 15%.
const SLEEP_UPDATE_CORE_EXPR = `(
  excluded.duration_min > 0
  AND ((excluded.deep_min + excluded.light_min + excluded.rem_min) > 0 OR (sleep_sessions.deep_min + sleep_sessions.light_min + sleep_sessions.rem_min) = 0)
  AND (sleep_sessions.duration_min <= 0 OR excluded.duration_min >= sleep_sessions.duration_min * 0.85)
)`;

export function buildMetricUpsertSpecs(multiUser: boolean) {
  return {
    heartRate: makeUpsertSpec(
      'heart_rate_samples',
      ['ts', 'date', 'bpm', 'source'],
      ['ts'],
      'date = excluded.date, bpm = excluded.bpm, source = excluded.source',
      multiUser,
    ),
    restingHr: makeUpsertSpec(
      'resting_hr_daily',
      ['date', 'ts', 'bpm'],
      ['date'],
      'ts = excluded.ts, bpm = excluded.bpm',
      multiUser,
    ),
    sleep: makeUpsertSpec(
      'sleep_sessions',
      [
        'start_ts',
        'end_ts',
        'date',
        'duration_min',
        'deep_min',
        'light_min',
        'rem_min',
        'awake_min',
        'efficiency',
        'stages_json',
        'avg_hrv',
        'min_hrv',
        'max_hrv',
        'hrv_ts',
        'avg_hr',
        'in_bed_start_ts',
        'in_bed_end_ts',
        'breath_rate',
        'breath_quality',
        'tz_offset_min',
      ],
      ['start_ts'],
      `end_ts = CASE WHEN ${SLEEP_UPDATE_CORE_EXPR} THEN excluded.end_ts ELSE sleep_sessions.end_ts END,
       date = CASE WHEN ${SLEEP_UPDATE_CORE_EXPR} AND (excluded.tz_offset_min IS NOT NULL OR sleep_sessions.tz_offset_min IS NULL) THEN excluded.date ELSE sleep_sessions.date END,
       duration_min = CASE WHEN ${SLEEP_UPDATE_CORE_EXPR} THEN excluded.duration_min ELSE sleep_sessions.duration_min END,
       deep_min = CASE WHEN (excluded.deep_min + excluded.light_min + excluded.rem_min) > 0 AND (sleep_sessions.duration_min <= 0 OR (sleep_sessions.deep_min + sleep_sessions.light_min + sleep_sessions.rem_min) = 0 OR excluded.duration_min >= sleep_sessions.duration_min * 0.85) THEN excluded.deep_min ELSE sleep_sessions.deep_min END,
       light_min = CASE WHEN (excluded.deep_min + excluded.light_min + excluded.rem_min) > 0 AND (sleep_sessions.duration_min <= 0 OR (sleep_sessions.deep_min + sleep_sessions.light_min + sleep_sessions.rem_min) = 0 OR excluded.duration_min >= sleep_sessions.duration_min * 0.85) THEN excluded.light_min ELSE sleep_sessions.light_min END,
       rem_min = CASE WHEN (excluded.deep_min + excluded.light_min + excluded.rem_min) > 0 AND (sleep_sessions.duration_min <= 0 OR (sleep_sessions.deep_min + sleep_sessions.light_min + sleep_sessions.rem_min) = 0 OR excluded.duration_min >= sleep_sessions.duration_min * 0.85) THEN excluded.rem_min ELSE sleep_sessions.rem_min END,
       awake_min = CASE WHEN (excluded.deep_min + excluded.light_min + excluded.rem_min) > 0 AND (sleep_sessions.duration_min <= 0 OR (sleep_sessions.deep_min + sleep_sessions.light_min + sleep_sessions.rem_min) = 0 OR excluded.duration_min >= sleep_sessions.duration_min * 0.85) THEN excluded.awake_min ELSE sleep_sessions.awake_min END,
       efficiency = CASE WHEN excluded.efficiency > 0 AND (${SLEEP_UPDATE_CORE_EXPR} OR sleep_sessions.efficiency <= 0) THEN excluded.efficiency ELSE sleep_sessions.efficiency END,
       stages_json = CASE WHEN length(excluded.stages_json) > 2 AND (${SLEEP_UPDATE_CORE_EXPR} OR length(sleep_sessions.stages_json) <= 2) THEN excluded.stages_json ELSE sleep_sessions.stages_json END,
       avg_hrv = COALESCE(excluded.avg_hrv, sleep_sessions.avg_hrv),
       min_hrv = COALESCE(excluded.min_hrv, sleep_sessions.min_hrv),
       max_hrv = COALESCE(excluded.max_hrv, sleep_sessions.max_hrv),
       hrv_ts = COALESCE(excluded.hrv_ts, sleep_sessions.hrv_ts),
       avg_hr = COALESCE(excluded.avg_hr, sleep_sessions.avg_hr),
       in_bed_start_ts = COALESCE(excluded.in_bed_start_ts, sleep_sessions.in_bed_start_ts),
       in_bed_end_ts = COALESCE(excluded.in_bed_end_ts, sleep_sessions.in_bed_end_ts),
       breath_rate = COALESCE(excluded.breath_rate, sleep_sessions.breath_rate),
       breath_quality = COALESCE(excluded.breath_quality, sleep_sessions.breath_quality),
       tz_offset_min = COALESCE(excluded.tz_offset_min, sleep_sessions.tz_offset_min)`,
      multiUser,
    ),
    spo2: makeUpsertSpec(
      'spo2_samples',
      ['ts', 'date', 'value'],
      ['ts'],
      'date = excluded.date, value = excluded.value',
      multiUser,
    ),
    stress: makeUpsertSpec(
      'stress_samples',
      ['ts', 'date', 'value', 'source'],
      ['ts'],
      'date = excluded.date, value = excluded.value, source = excluded.source',
      multiUser,
    ),
    steps: makeUpsertSpec(
      'steps_hourly',
      ['ts', 'date', 'steps'],
      ['ts'],
      'date = excluded.date, steps = CASE WHEN excluded.steps > 0 THEN excluded.steps ELSE steps_hourly.steps END',
      multiUser,
    ),
    calories: makeUpsertSpec(
      'calories_hourly',
      ['ts', 'date', 'calories'],
      ['ts'],
      'date = excluded.date, calories = CASE WHEN excluded.calories > 0 THEN excluded.calories ELSE calories_hourly.calories END',
      multiUser,
    ),
    workouts: makeUpsertSpec(
      'workouts',
      [
        'start_ts',
        'end_ts',
        'date',
        'sport_key',
        'category',
        'sport_type',
        'duration_sec',
        'distance_m',
        'calories',
        'avg_hr',
        'max_hr',
        'min_hr',
        'avg_pace',
        'max_speed',
        'steps',
        'avg_cadence',
        'zones_json',
        'elevation_gain_m',
        'elevation_loss_m',
        'aerobic_effect',
        'anaerobic_effect',
        'recovery_time_hours',
        'avg_stride_cm',
        'avg_ground_contact_ms',
        'tz_offset_min',
      ],
      ['start_ts', 'sport_key'],
      `end_ts = CASE WHEN excluded.duration_sec > 0 THEN excluded.end_ts ELSE workouts.end_ts END,
       date = CASE WHEN excluded.tz_offset_min IS NOT NULL OR workouts.tz_offset_min IS NULL THEN excluded.date ELSE workouts.date END,
       category = excluded.category,
       sport_type = excluded.sport_type,
       duration_sec = CASE WHEN excluded.duration_sec > 0 THEN excluded.duration_sec ELSE workouts.duration_sec END,
       distance_m = COALESCE(excluded.distance_m, workouts.distance_m),
       calories = COALESCE(excluded.calories, workouts.calories),
       avg_hr = COALESCE(excluded.avg_hr, workouts.avg_hr),
       max_hr = COALESCE(excluded.max_hr, workouts.max_hr),
       min_hr = COALESCE(excluded.min_hr, workouts.min_hr),
       avg_pace = COALESCE(excluded.avg_pace, workouts.avg_pace),
       max_speed = COALESCE(excluded.max_speed, workouts.max_speed),
       steps = COALESCE(excluded.steps, workouts.steps),
       avg_cadence = COALESCE(excluded.avg_cadence, workouts.avg_cadence),
       zones_json = CASE WHEN excluded.zones_json != '${EMPTY_WORKOUT_ZONES_JSON}' AND length(excluded.zones_json) > 2 THEN excluded.zones_json ELSE workouts.zones_json END,
       elevation_gain_m = COALESCE(excluded.elevation_gain_m, workouts.elevation_gain_m),
       elevation_loss_m = COALESCE(excluded.elevation_loss_m, workouts.elevation_loss_m),
       aerobic_effect = COALESCE(excluded.aerobic_effect, workouts.aerobic_effect),
       anaerobic_effect = COALESCE(excluded.anaerobic_effect, workouts.anaerobic_effect),
       recovery_time_hours = COALESCE(excluded.recovery_time_hours, workouts.recovery_time_hours),
       avg_stride_cm = COALESCE(excluded.avg_stride_cm, workouts.avg_stride_cm),
       avg_ground_contact_ms = COALESCE(excluded.avg_ground_contact_ms, workouts.avg_ground_contact_ms),
       tz_offset_min = COALESCE(excluded.tz_offset_min, workouts.tz_offset_min)`,
      multiUser,
    ),
  };
}

export function encodeHeartRateParams(s: HeartRateSample, timeZone: string): unknown[] {
  return [
    s.timestamp,
    formatDateWithTzOffset(s.timestamp, s.tzOffsetMin, timeZone),
    s.bpm,
    s.source ?? 'heart_rate',
  ];
}

export function encodeRestingHrParams(s: RestingHrSample): unknown[] {
  return [s.date, s.timestamp, s.bpm];
}

export function encodeSleepParams(s: SleepSession, timeZone: string): unknown[] {
  return [
    s.startTime,
    s.endTime,
    formatDateWithTzOffset(s.endTime, s.tzOffsetMin, timeZone),
    s.durationMin,
    s.deepMin,
    s.lightMin,
    s.remMin,
    s.awakeMin,
    s.efficiency,
    JSON.stringify(s.stages),
    s.avgHrvMs,
    s.minHrvMs,
    s.maxHrvMs,
    s.hrvAnalysisTimeSec,
    s.avgHr,
    s.inBedStartTs ?? null,
    s.inBedEndTs ?? null,
    s.breathRate ?? null,
    s.breathQuality ?? null,
    s.tzOffsetMin ?? null,
  ];
}

export function encodeSpO2Params(s: SpO2Sample, timeZone: string): unknown[] {
  return [s.timestamp, formatDateWithTzOffset(s.timestamp, s.tzOffsetMin, timeZone), s.value];
}

export function encodeStressParams(s: StressSample, timeZone: string): unknown[] {
  return [
    s.timestamp,
    formatDateWithTzOffset(s.timestamp, s.tzOffsetMin, timeZone),
    s.value,
    s.source ?? 'stress',
  ];
}

export function encodeStepsParams(r: StepsRecord, timeZone: string): unknown[] {
  return [r.timestamp, formatDateWithTzOffset(r.timestamp, r.tzOffsetMin, timeZone), r.steps];
}

export function encodeCaloriesParams(r: CaloriesRecord, timeZone: string): unknown[] {
  return [r.timestamp, formatDateWithTzOffset(r.timestamp, r.tzOffsetMin, timeZone), r.calories];
}

export function encodeWorkoutParams(w: WorkoutRecord, timeZone: string): unknown[] {
  return [
    w.startTime,
    w.endTime,
    formatDateWithTzOffset(w.startTime, w.tzOffsetMin, timeZone),
    w.sportKey,
    w.category,
    w.sportType,
    w.durationSec,
    w.distanceM,
    w.calories,
    w.avgHr,
    w.maxHr,
    w.minHr,
    w.avgPaceSecPerKm,
    w.maxSpeedKmh,
    w.steps,
    w.avgCadence,
    JSON.stringify(w.zonesSec),
    w.elevationGainM ?? null,
    w.elevationLossM ?? null,
    w.aerobicEffect ?? null,
    w.anaerobicEffect ?? null,
    w.recoveryTimeHours ?? null,
    w.avgStrideCm ?? null,
    w.avgGroundContactMs ?? null,
    w.tzOffsetMin ?? null,
  ];
}

/** Merge helper matching SQLite ON CONFLICT merge semantics for InMemoryHealthStore parity. */
export function mergeSleepRowInMemory(
  existing: StoredSleepRow | undefined,
  incoming: SleepSession,
  timeZone: string,
): StoredSleepRow {
  const incomingDate = formatDateWithTzOffset(incoming.endTime, incoming.tzOffsetMin, timeZone);
  if (!existing) {
    return {
      startTime: incoming.startTime,
      endTime: incoming.endTime,
      date: incomingDate,
      durationMin: incoming.durationMin,
      deepMin: incoming.deepMin,
      lightMin: incoming.lightMin,
      remMin: incoming.remMin,
      awakeMin: incoming.awakeMin,
      efficiency: incoming.efficiency,
      stages: incoming.stages,
      avgHrvMs: incoming.avgHrvMs,
      minHrvMs: incoming.minHrvMs,
      maxHrvMs: incoming.maxHrvMs,
      hrvAnalysisTimeSec: incoming.hrvAnalysisTimeSec,
      avgHr: incoming.avgHr,
      inBedStartTs: incoming.inBedStartTs ?? null,
      inBedEndTs: incoming.inBedEndTs ?? null,
      breathRate: incoming.breathRate ?? null,
      breathQuality: incoming.breathQuality ?? null,
      tzOffsetMin: incoming.tzOffsetMin ?? null,
    };
  }
  const incomingHasStages = incoming.deepMin + incoming.lightMin + incoming.remMin > 0;
  const existingHasStages = existing.deepMin + existing.lightMin + existing.remMin > 0;
  const shouldUpdateCore =
    incoming.durationMin > 0 &&
    (incomingHasStages || !existingHasStages) &&
    (existing.durationMin <= 0 || incoming.durationMin >= existing.durationMin * 0.85);
  const shouldUpdateStages =
    incomingHasStages &&
    (existing.durationMin <= 0 ||
      !existingHasStages ||
      incoming.durationMin >= existing.durationMin * 0.85);
  return {
    startTime: incoming.startTime,
    endTime: shouldUpdateCore ? incoming.endTime : existing.endTime,
    date:
      shouldUpdateCore && (incoming.tzOffsetMin != null || existing.tzOffsetMin == null)
        ? incomingDate
        : existing.date,
    durationMin: shouldUpdateCore ? incoming.durationMin : existing.durationMin,
    deepMin: shouldUpdateStages ? incoming.deepMin : existing.deepMin,
    lightMin: shouldUpdateStages ? incoming.lightMin : existing.lightMin,
    remMin: shouldUpdateStages ? incoming.remMin : existing.remMin,
    awakeMin: shouldUpdateStages ? incoming.awakeMin : existing.awakeMin,
    efficiency:
      incoming.efficiency > 0 && (shouldUpdateCore || existing.efficiency <= 0)
        ? incoming.efficiency
        : existing.efficiency,
    stages:
      incoming.stages.length > 0 && (shouldUpdateCore || existing.stages.length === 0)
        ? incoming.stages
        : existing.stages,
    avgHrvMs: incoming.avgHrvMs ?? existing.avgHrvMs,
    minHrvMs: incoming.minHrvMs ?? existing.minHrvMs,
    maxHrvMs: incoming.maxHrvMs ?? existing.maxHrvMs,
    hrvAnalysisTimeSec: incoming.hrvAnalysisTimeSec ?? existing.hrvAnalysisTimeSec,
    avgHr: incoming.avgHr ?? existing.avgHr,
    inBedStartTs: incoming.inBedStartTs ?? existing.inBedStartTs ?? null,
    inBedEndTs: incoming.inBedEndTs ?? existing.inBedEndTs ?? null,
    breathRate: incoming.breathRate ?? existing.breathRate ?? null,
    breathQuality: incoming.breathQuality ?? existing.breathQuality ?? null,
    tzOffsetMin: incoming.tzOffsetMin ?? existing.tzOffsetMin ?? null,
  };
}

export function mergeWorkoutRowInMemory(
  existing: StoredWorkoutRow | undefined,
  incoming: WorkoutRecord,
  timeZone: string,
): StoredWorkoutRow {
  const incomingDate = formatDateWithTzOffset(incoming.startTime, incoming.tzOffsetMin, timeZone);
  if (!existing) {
    return { ...incoming, date: incomingDate };
  }
  return {
    ...incoming,
    endTime: incoming.durationSec > 0 ? incoming.endTime : existing.endTime,
    date: incoming.tzOffsetMin != null || existing.tzOffsetMin == null ? incomingDate : existing.date,
    durationSec: incoming.durationSec > 0 ? incoming.durationSec : existing.durationSec,
    distanceM: incoming.distanceM ?? existing.distanceM,
    calories: incoming.calories ?? existing.calories,
    avgHr: incoming.avgHr ?? existing.avgHr,
    maxHr: incoming.maxHr ?? existing.maxHr,
    minHr: incoming.minHr ?? existing.minHr,
    avgPaceSecPerKm: incoming.avgPaceSecPerKm ?? existing.avgPaceSecPerKm,
    maxSpeedKmh: incoming.maxSpeedKmh ?? existing.maxSpeedKmh,
    steps: incoming.steps ?? existing.steps,
    avgCadence: incoming.avgCadence ?? existing.avgCadence,
    zonesSec: workoutZonesHasSignal(incoming.zonesSec) ? incoming.zonesSec : existing.zonesSec,
    elevationGainM: incoming.elevationGainM ?? existing.elevationGainM ?? null,
    elevationLossM: incoming.elevationLossM ?? existing.elevationLossM ?? null,
    aerobicEffect: incoming.aerobicEffect ?? existing.aerobicEffect ?? null,
    anaerobicEffect: incoming.anaerobicEffect ?? existing.anaerobicEffect ?? null,
    recoveryTimeHours: incoming.recoveryTimeHours ?? existing.recoveryTimeHours ?? null,
    avgStrideCm: incoming.avgStrideCm ?? existing.avgStrideCm ?? null,
    avgGroundContactMs: incoming.avgGroundContactMs ?? existing.avgGroundContactMs ?? null,
    tzOffsetMin: incoming.tzOffsetMin ?? existing.tzOffsetMin ?? null,
  };
}
