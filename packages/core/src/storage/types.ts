import {
  CaloriesRecord,
  HeartRateSample,
  RestingHrSample,
  SleepSession,
  SleepStage,
  SpO2Sample,
  StepsRecord,
  StressSample,
  WorkoutRecord,
} from '../miclient/types.js';

export const DEFAULT_USER_ID = 'default';

export const SUPPORTED_PROFILE_LANGUAGES = ['zh-TW', 'zh-CN', 'en'] as const;
export type ProfileLanguage = (typeof SUPPORTED_PROFILE_LANGUAGES)[number];

export interface UserProfileSettings {
  age: number;
  sex: 'male' | 'female' | 'other';
  customMaxHr: number | null;
  heightCm: number | null;
  weightKg: number | null;
  baseSleepNeedMin: number;
  stepGoal: number;
  syncIntervalMinutes: number;
  language: ProfileLanguage;
}

export const DEFAULT_USER_PROFILE: UserProfileSettings = {
  age: 30,
  sex: 'male',
  customMaxHr: null,
  heightCm: null,
  weightKg: null,
  baseSleepNeedMin: 450,
  stepGoal: 8000,
  syncIntervalMinutes: 60,
  language: 'zh-TW',
};

export function normalizeUserProfilePatch(
  current: UserProfileSettings,
  partial: Partial<UserProfileSettings>,
): UserProfileSettings {
  return {
    age:
      typeof partial.age === 'number' && partial.age >= 10 && partial.age <= 110
        ? Math.round(partial.age)
        : current.age,
    sex:
      partial.sex === 'male' || partial.sex === 'female' || partial.sex === 'other'
        ? partial.sex
        : current.sex,
    customMaxHr:
      partial.customMaxHr === null
        ? null
        : typeof partial.customMaxHr === 'number' &&
            partial.customMaxHr >= 120 &&
            partial.customMaxHr <= 230
          ? Math.round(partial.customMaxHr)
          : current.customMaxHr,
    heightCm:
      partial.heightCm === null
        ? null
        : typeof partial.heightCm === 'number' &&
            partial.heightCm >= 100 &&
            partial.heightCm <= 250
          ? Math.round(partial.heightCm)
          : current.heightCm,
    weightKg:
      partial.weightKg === null
        ? null
        : typeof partial.weightKg === 'number' &&
            partial.weightKg >= 30 &&
            partial.weightKg <= 250
          ? Math.round(partial.weightKg * 10) / 10
          : current.weightKg,
    baseSleepNeedMin:
      typeof partial.baseSleepNeedMin === 'number' &&
      partial.baseSleepNeedMin >= 240 &&
      partial.baseSleepNeedMin <= 720
        ? Math.round(partial.baseSleepNeedMin)
        : current.baseSleepNeedMin,
    stepGoal:
      typeof partial.stepGoal === 'number' &&
      partial.stepGoal >= 1000 &&
      partial.stepGoal <= 50000
        ? Math.round(partial.stepGoal)
        : current.stepGoal,
    syncIntervalMinutes:
      typeof partial.syncIntervalMinutes === 'number' &&
      partial.syncIntervalMinutes >= 0 &&
      partial.syncIntervalMinutes <= 1440
        ? Math.round(partial.syncIntervalMinutes)
        : current.syncIntervalMinutes,
    language:
      partial.language === 'zh-TW' || partial.language === 'zh-CN' || partial.language === 'en'
        ? partial.language
        : current.language,
  };
}

export interface StoredSleepRow {
  startTime: number;
  endTime: number;
  date: string;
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
  inBedStartTs?: number | null;
  inBedEndTs?: number | null;
  breathRate?: number | null;
  breathQuality?: number | null;
  tzOffsetMin?: number | null;
}

export interface StoredWorkoutRow extends WorkoutRecord {
  date: string;
}

export interface SyncStatusInfo {
  lastSyncAt: number | null;
  lastSyncStatus: 'idle' | 'syncing' | 'ok' | 'error';
  lastSyncError: string | null;
  /** Unix timestamp (seconds) of the last sync attempt (used for failure retry backoff). */
  lastAttemptAt?: number | null;
  /** Number of consecutive failed sync attempts since the last success. */
  consecutiveFailures?: number;
  /** True when the last failure was MiAuthExpiredError (pauses automatic retries until re-login). */
  authExpired?: boolean;
  /** Sanitized public Xiaomi wearable model slug (e.g. `miwear.watch.q66gln`), never SN/MAC/DID. */
  deviceModel?: string | null;
  lastCounts: {
    heartRate: number;
    restingHr: number;
    sleep: number;
    spo2: number;
    steps: number;
    calories?: number;
    workouts?: number;
    stress?: number;
  } | null;
}

export const EMPTY_SYNC_STATUS: SyncStatusInfo = {
  lastSyncAt: null,
  lastSyncStatus: 'idle',
  lastSyncError: null,
  lastCounts: null,
};

export interface SyncResult {
  heartRate: number;
  restingHr: number;
  sleep: number;
  spo2: number;
  steps: number;
  calories: number;
  workouts: number;
  stress?: number;
  hrvSessionsFound: number;
}

export interface ParsedSyncBatch {
  heartRate: HeartRateSample[];
  restingHr: RestingHrSample[];
  sleep: SleepSession[];
  spo2: SpO2Sample[];
  steps: StepsRecord[];
  calories: CaloriesRecord[];
  workouts: WorkoutRecord[];
  stress?: StressSample[];
  deviceModel?: string | null;
  failedStreams?: Array<{ name: string; error: string }>;
}

export interface PulseDataReader {
  getUserProfile(userId?: string): UserProfileSettings;
  getSleepSessionsByDateRange(
    startDate: string,
    endDate: string,
    userId?: string,
  ): StoredSleepRow[];
  getRestingHrRange(
    startDate: string,
    endDate: string,
    userId?: string,
  ): Map<string, number>;
  getHeartRateByDateRange(
    startDate: string,
    endDate: string,
    userId?: string,
  ): Map<string, HeartRateSample[]>;
  getSpO2ByDateRange(
    startDate: string,
    endDate: string,
    userId?: string,
  ): Map<string, number[]>;
  getSpO2SamplesByTimestampRange(
    startTs: number,
    endTs: number,
    userId?: string,
  ): number[];
  /** Optional batched timestamped SpO2 query used by dashboard/trends to eliminate N+1 lookups. */
  getSpO2SamplesWithTimestampsByDateRange?(
    startDate: string,
    endDate: string,
    userId?: string,
  ): SpO2Sample[];
  /** Optional daytime stress samples keyed by YYYY-MM-DD. */
  getStressByDateRange?(
    startDate: string,
    endDate: string,
    userId?: string,
  ): Map<string, StressSample[]>;
  getStepsByDateRange(
    startDate: string,
    endDate: string,
    userId?: string,
  ): Map<string, number>;
  /** Optional hourly step buckets keyed by YYYY-MM-DD (used for HR + Steps timeline overlay). */
  getHourlyStepsByDateRange?(
    startDate: string,
    endDate: string,
    userId?: string,
  ): Map<string, Array<{ ts: number; steps: number }>>;
  getCaloriesByDateRange(
    startDate: string,
    endDate: string,
    userId?: string,
  ): Map<string, number>;
  getWorkoutsByDateRange(
    startDate: string,
    endDate: string,
    userId?: string,
  ): StoredWorkoutRow[];
}

export interface AsyncPulseDataReader {
  getUserProfile(userId?: string): Promise<UserProfileSettings>;
  getSleepSessionsByDateRange(
    startDate: string,
    endDate: string,
    userId?: string,
  ): Promise<StoredSleepRow[]>;
  getRestingHrRange(
    startDate: string,
    endDate: string,
    userId?: string,
  ): Promise<Map<string, number>>;
  getHeartRateByDateRange(
    startDate: string,
    endDate: string,
    userId?: string,
  ): Promise<Map<string, HeartRateSample[]>>;
  getSpO2ByDateRange(
    startDate: string,
    endDate: string,
    userId?: string,
  ): Promise<Map<string, number[]>>;
  getSpO2SamplesByTimestampRange(
    startTs: number,
    endTs: number,
    userId?: string,
  ): Promise<number[]>;
  /** Optional batched timestamped SpO2 query used by dashboard/trends to eliminate N+1 lookups. */
  getSpO2SamplesWithTimestampsByDateRange?(
    startDate: string,
    endDate: string,
    userId?: string,
  ): Promise<SpO2Sample[]>;
  /** Optional daytime stress samples keyed by YYYY-MM-DD. */
  getStressByDateRange?(
    startDate: string,
    endDate: string,
    userId?: string,
  ): Promise<Map<string, StressSample[]>>;
  getStepsByDateRange(
    startDate: string,
    endDate: string,
    userId?: string,
  ): Promise<Map<string, number>>;
  /** Optional hourly step buckets keyed by YYYY-MM-DD (used for HR + Steps timeline overlay). */
  getHourlyStepsByDateRange?(
    startDate: string,
    endDate: string,
    userId?: string,
  ): Promise<Map<string, Array<{ ts: number; steps: number }>>>;
  getCaloriesByDateRange(
    startDate: string,
    endDate: string,
    userId?: string,
  ): Promise<Map<string, number>>;
  getWorkoutsByDateRange(
    startDate: string,
    endDate: string,
    userId?: string,
  ): Promise<StoredWorkoutRow[]>;
}
