export interface MiCredentials {
  userId: string;
  ssecurity: string;
  serviceToken: string;
  passToken: string;
  deviceId: string;
  region: string;
  cUserId?: string;
}

export interface RawFitnessEntry {
  key?: string;
  time: number;
  value: string;
  sid?: string;
  zoneOffset?: number;
}

export interface HeartRateSample {
  timestamp: number;
  bpm: number;
  source?: string;
  /** Recorded UTC offset in minutes when reported by Xiaomi (e.g. 480 for UTC+8, -480 for UTC-8). */
  tzOffsetMin?: number | null;
}

export interface RestingHrSample {
  timestamp: number;
  date: string;
  bpm: number;
  tzOffsetMin?: number | null;
}

export interface SleepStage {
  startTime: number;
  endTime: number;
  /** 2 = light, 3 = deep, 4 = REM, 5 = awake */
  stage: number;
}

export interface SleepSession {
  startTime: number;
  endTime: number;
  inBedStart: number;
  inBedEnd: number;
  /** Explicit bed-entry timestamp (`bed_timestamp`) when reported by the band; null when absent. */
  inBedStartTs?: number | null;
  /** Explicit out-of-bed timestamp (`out_bed_timestamp`) when reported by the band; null when absent. */
  inBedEndTs?: number | null;
  durationMin: number;
  deepMin: number;
  lightMin: number;
  remMin: number;
  awakeMin: number;
  efficiency: number;
  stages: SleepStage[];
  avgHrvMs: number | null;
  minHrvMs: number | null;
  maxHrvMs: number | null;
  hrvAnalysisTimeSec: number | null;
  avgHr: number | null;
  /** Overnight average respiratory rate (breaths/min) when reported by the band. */
  breathRate?: number | null;
  /** Overnight breathing quality score (1–100) when reported by the band. */
  breathQuality?: number | null;
  tzIn15Min: number | null;
  /** Normalized UTC offset in minutes (e.g. 480 for UTC+8, -480 for UTC-8). */
  tzOffsetMin?: number | null;
}

export interface SpO2Sample {
  timestamp: number;
  value: number;
  tzOffsetMin?: number | null;
}

export interface StressSample {
  timestamp: number;
  /** Xiaomi Mi Fitness daytime stress score (1–100). */
  value: number;
  source?: string;
  tzOffsetMin?: number | null;
}

export interface StepsRecord {
  timestamp: number;
  steps: number;
  tzOffsetMin?: number | null;
}

export interface CaloriesRecord {
  timestamp: number;
  calories: number;
  tzOffsetMin?: number | null;
}

export interface RawSportRecord {
  key: string;
  category?: string;
  time: number;
  value: string;
  sid?: string;
  zoneOffset?: number;
}

export interface WorkoutHrZonesSec {
  warmup: number;
  fatBurn: number;
  aerobic: number;
  anaerobic: number;
  extreme: number;
}

export interface WorkoutRecord {
  startTime: number;
  endTime: number;
  sportKey: string;
  category: string;
  sportType: number | null;
  durationSec: number;
  distanceM: number | null;
  calories: number | null;
  avgHr: number | null;
  maxHr: number | null;
  minHr: number | null;
  avgPaceSecPerKm: number | null;
  maxSpeedKmh: number | null;
  steps: number | null;
  avgCadence: number | null;
  zonesSec: WorkoutHrZonesSec;
  /** Cumulative elevation ascent in meters (`rise_height`) when reported by band/GPS. */
  elevationGainM?: number | null;
  /** Cumulative elevation descent in meters (`fall_height`) when reported by band/GPS. */
  elevationLossM?: number | null;
  /** Aerobic training effect (0.0–5.0) when reported by band. */
  aerobicEffect?: number | null;
  /** Anaerobic training effect (0.0–5.0) when reported by band. */
  anaerobicEffect?: number | null;
  /** Band-suggested recovery time in hours (`recover_time` / `recovery_time`). */
  recoveryTimeHours?: number | null;
  /** Average stride length in centimeters (`avg_stride`, normalized from cm or m). */
  avgStrideCm?: number | null;
  /** Average ground contact time in milliseconds (`avg_ground_contact_time`). */
  avgGroundContactMs?: number | null;
  /** Normalized UTC offset in minutes when reported by Xiaomi. */
  tzOffsetMin?: number | null;
}

export type MiRegionCode = 'cn' | 'sg' | 'us' | 'de' | 'ru' | 'i2';

export const ALL_MI_REGIONS: readonly MiRegionCode[] = [
  'cn',
  'sg',
  'us',
  'de',
  'ru',
  'i2',
];

export function normalizeMiRegion(code?: string | null): MiRegionCode {
  const c = (code ?? '').trim().toLowerCase();
  if ((ALL_MI_REGIONS as readonly string[]).includes(c)) {
    return c as MiRegionCode;
  }
  const countryMap: Record<string, MiRegionCode> = {
    cn: 'cn',
    tw: 'sg',
    hk: 'sg',
    mo: 'sg',
    sg: 'sg',
    my: 'sg',
    id: 'sg',
    th: 'sg',
    vn: 'sg',
    ph: 'sg',
    jp: 'sg',
    kr: 'sg',
    au: 'sg',
    nz: 'sg',
    us: 'us',
    ca: 'us',
    mx: 'us',
    br: 'us',
    de: 'de',
    gb: 'de',
    uk: 'de',
    fr: 'de',
    es: 'de',
    it: 'de',
    nl: 'de',
    pl: 'de',
    at: 'de',
    be: 'de',
    ch: 'de',
    cz: 'de',
    dk: 'de',
    fi: 'de',
    gr: 'de',
    hu: 'de',
    ie: 'de',
    no: 'de',
    pt: 'de',
    ro: 'de',
    se: 'de',
    sk: 'de',
    ru: 'ru',
    in: 'i2',
    i2: 'i2',
  };
  return Object.prototype.hasOwnProperty.call(countryMap, c) ? countryMap[c] : 'sg';
}

export function miHealthHost(region: string): string {
  const r = normalizeMiRegion(region);
  return r === 'cn' ? 'hlth.io.mi.com' : `${r}.hlth.io.mi.com`;
}
