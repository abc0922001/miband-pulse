export interface BaselineStats {
  mean: number;
  std: number;
  count: number;
}

export interface RecoveryResult {
  score: number | null;
  zone: 'green' | 'yellow' | 'red' | 'calibrating' | 'pending';
  calibrating: boolean;
  hrvComponent: number | null;
  rhrComponent: number | null;
  sleepComponent: number | null;
  hrvBaseline: BaselineStats | null;
  rhrBaseline: BaselineStats | null;
  hrvDeltaPct: number | null;
  rhrDeltaBpm: number | null;
  spo2Penalty: number;
  notes: string[];
}

export interface HrZonesMinutes {
  zone1: number;
  zone2: number;
  zone3: number;
  zone4: number;
  zone5: number;
}

export interface StrainResult {
  strainPct: number;
  strainIndex: number;
  rawTrimp: number;
  maxHrUsed: number;
  restingHrUsed: number;
  peakBpm: number | null;
  avgBpm: number | null;
  sampleCount: number;
  zones: HrZonesMinutes;
}

export type HrvTrendStatus =
  | 'balanced'
  | 'unbalanced_low'
  | 'low'
  | 'unbalanced_high'
  | 'calibrating';

export interface HrvStatusResult {
  status: HrvTrendStatus;
  rolling7dGeoMean: number | null;
  baselineGeoMean: number | null;
  zScore: number | null;
  deltaPct: number | null;
  recent7dCount: number;
  baselineCount: number;
  balancedLowMs: number | null;
  balancedHighMs: number | null;
}

export type BreathStatus = 'normal' | 'elevated' | 'low' | 'watch';
export type SleepRegularityStatus = 'consistent' | 'moderate' | 'irregular';
export type OvernightHrDipStatus = 'early' | 'mid' | 'late';

export interface OvernightHrDipResult {
  nadirBpm: number;
  nadirTimestamp: number;
  nadirPct: number;
  status: OvernightHrDipStatus;
}

export interface SleepRegularityResult {
  score: number;
  bedtimeStdMin: number;
  wakeTimeStdMin: number;
  avgStdMin: number;
  avgBedtimeMin: number;
  avgWakeTimeMin: number;
  socialJetlagMin: number | null;
  sampleDays: number;
  status: SleepRegularityStatus;
}

export interface SleepAnalysisResult {
  score: number | null;
  durationMin: number;
  baseSleepNeedMin?: number;
  sleepNeedMin: number;
  efficiency: number;
  deepMin: number;
  lightMin: number;
  remMin: number;
  awakeMin: number;
  restorativePct: number;
  debtMin: number;
  hasOvernight?: boolean;
  sleepLatencyMin?: number | null;
  awakeningsCount?: number | null;
  breathRate?: number | null;
  breathQuality?: number | null;
  breathRateBaseline?: number | null;
  breathStatus?: BreathStatus | null;
  regularity?: SleepRegularityResult | null;
  hrDip?: OvernightHrDipResult | null;
}

export type HealthSignalKey = 'rhr' | 'hrv' | 'spo2' | 'breath_rate';
export type HealthSignalSeverity = 'normal' | 'elevated' | 'alert' | 'no_data';
export type HealthMonitorStatus = 'normal' | 'watch' | 'alert' | 'calibrating';
export type HealthMonitorReasonCode =
  | 'rhr_hrv_strain'
  | 'low_spo2'
  | 'rhr_spike'
  | 'hrv_drop'
  | 'breath_rate_elevated';

export interface HealthMonitorSignal {
  key: HealthSignalKey;
  severity: HealthSignalSeverity;
  value: number | null;
  baselineMean: number | null;
  zScore: number | null;
  delta: number | null;
}

export interface HealthMonitorResult {
  status: HealthMonitorStatus;
  flaggedCount: number;
  signals: HealthMonitorSignal[];
  reasonCodes: HealthMonitorReasonCode[];
  recommendRest: boolean;
}

export type StressLevel = 'relaxed' | 'normal' | 'moderate' | 'high';
export type StressBalanceStatus = 'restorative' | 'balanced' | 'strained';

export interface StressZonesPct {
  relaxed: number;
  normal: number;
  moderate: number;
  high: number;
}

export interface StressZonesMin {
  relaxed: number;
  normal: number;
  moderate: number;
  high: number;
}

export interface StressAnalysisResult {
  avg: number | null;
  max: number | null;
  min: number | null;
  latest: number | null;
  level: StressLevel | null;
  sampleCount: number;
  highStressMin: number;
  relaxedMin: number;
  zonesPct: StressZonesPct;
  zonesMin: StressZonesMin;
  balanceScore: number | null;
  balanceStatus: StressBalanceStatus | null;
}

export interface StressHrvCorrelation {
  pairedDays: number;
  highStressDays: number;
  calmDays: number;
  thresholdStress: number;
  highStressNextHrvAvg: number;
  calmNextHrvAvg: number;
  hrvDiffPct: number;
}

export type TrainingLoadStatus =
  | 'calibrating'
  | 'undertraining'
  | 'maintaining'
  | 'productive'
  | 'overreaching';

export interface TrainingLoadSummary {
  acuteTrimp7d: number;
  chronicTrimp28d: number;
  acwr: number | null;
  status: TrainingLoadStatus;
  activeSpanDays: number;
  wornDays?: number;
  calibrating: boolean;
  weeklyTrimpTotal: number;
  weeklyAerobicMin: number;
  weeklyAerobicGoalMin: number;
}

export type TargetAdviceCode =
  | 'green_push'
  | 'green_boost'
  | 'yellow_steady'
  | 'red_recover'
  | 'health_alert_rest'
  | 'capped_overreach'
  | 'in_zone_done'
  | 'above_target'
  | 'calibrating_moderate'
  | 'awaiting_sleep';

export interface TargetStrainGuidance {
  minPct: number;
  maxPct: number;
  minIndex: number;
  maxIndex: number;
  currentPct: number;
  progressStatus: 'below' | 'in_zone' | 'above';
  loadAdjustment: 'none' | 'boost' | 'capped';
  adviceCode: TargetAdviceCode;
}

export interface SleepStage {
  startTime: number;
  endTime: number;
  stage: number;
}

export interface SyncStatusInfo {
  lastSyncAt: number | null;
  lastAttemptAt?: number | null;
  consecutiveFailures?: number;
  authExpired?: boolean;
  lastSyncStatus: 'idle' | 'syncing' | 'ok' | 'error';
  lastSyncError: string | null;
  deviceModel?: string | null;
  lastCounts: {
    heartRate: number;
    restingHr: number;
    sleep: number;
    spo2: number;
    steps: number;
    calories?: number;
    stress?: number;
    workouts?: number;
    hrvSessionsFound?: number;
  } | null;
}

export interface WorkoutHrZonesSec {
  warmup: number;
  fatBurn: number;
  aerobic: number;
  anaerobic: number;
  extreme: number;
}

export interface WorkoutSummary {
  startTime: number;
  endTime: number;
  date: string;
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
  elevationGainM?: number | null;
  elevationLossM?: number | null;
  aerobicEffect?: number | null;
  anaerobicEffect?: number | null;
  recoveryTimeHours?: number | null;
  avgStrideCm?: number | null;
  avgGroundContactMs?: number | null;
  tzOffsetMin?: number | null;
  spo2Avg: number | null;
  spo2Min: number | null;
  spo2Max: number | null;
  vo2MaxEstimate?: number | null;
  vo2ExcludedByElevation?: boolean;
}

export type TravelDirection = 'eastward' | 'westward';

export interface TravelStatusResult {
  active: boolean;
  originOffsetMin: number | null;
  currentOffsetMin: number | null;
  circadianShiftHours: number | null;
  direction: TravelDirection | null;
  transitionDate: string | null;
  daysSinceArrival: number | null;
  estimatedAdaptationDays: number | null;
  remainingAdaptationDays: number | null;
}

export type CardioFitnessRating = 'superior' | 'excellent' | 'good' | 'fair' | 'poor';
export type CardioFitnessMethod = 'running_calibrated' | 'walking_calibrated' | 'insufficient';

export interface Vo2NormRange {
  normMid: number;
  fairMin: number;
  goodMin: number;
  excellentMin: number;
  superiorMin: number;
}

export interface CardioFitnessResult {
  vo2Max: number | null;
  rating: CardioFitnessRating | null;
  fitnessAge: number | null;
  actualAge: number;
  ageDelta: number | null;
  method: CardioFitnessMethod;
  calibratedRunsCount: number;
  excludedHillyWorkoutsCount?: number;
  maxHrUsed: number;
  restingHrUsed: number | null;
  normRange?: Vo2NormRange;
}

export type ComparisonMetricKey =
  | 'recovery'
  | 'hrv'
  | 'rhr'
  | 'sleep'
  | 'spo2'
  | 'steps'
  | 'activeCalories'
  | 'strain'
  | 'stress';

export type ComparisonSentiment = 'positive' | 'negative' | 'neutral';

export interface ComparisonWindowStat {
  avg: number | null;
  delta: number | null;
  count: number;
  sentiment: ComparisonSentiment;
}

export interface ComparisonMetricRow {
  key: ComparisonMetricKey;
  todayValue: number;
  w7: ComparisonWindowStat;
  w30: ComparisonWindowStat;
}

export interface PeriodComparisonResult {
  targetDate: string;
  isTargetToday: boolean;
  days7d: number;
  days30d: number;
  rows: ComparisonMetricRow[];
  excludedMetrics: ComparisonMetricKey[];
}

export interface DailyOverview {
  date: string;
  recovery: RecoveryResult;
  healthMonitor?: HealthMonitorResult;
  travelStatus?: TravelStatusResult;
  strain: StrainResult;
  sleep: SleepAnalysisResult;
  stress?: StressAnalysisResult;
  targetStrain?: TargetStrainGuidance;
  trainingLoad?: TrainingLoadSummary;
  cardioFitness?: CardioFitnessResult;
  workouts?: WorkoutSummary[];
  hasRecentWorkouts?: boolean;
  recentWorkouts7d?: number;
  hasRecentHrv?: boolean;
  hrvMs: number | null;
  hrvRange: { min: number; max: number } | null;
  restingHrBpm: number | null;
  spo2Avg: number | null;
  steps: number;
  activeCalories?: number;
  caloriesSource?: 'heart_rate' | 'device' | 'none';
  bmrCalories?: number | null;
  totalCalories?: number | null;
  stepGoal?: number;
  sleepStages: SleepStage[];
  sleepWindow: { startTime: number; endTime: number } | null;
  heartRateSeries: Array<{ ts: number; bpm: number }>;
  hourlyStepsSeries?: Array<{ ts: number; steps: number }>;
  stressSeries?: Array<{ ts: number; value: number }>;
  miConnected?: boolean;
  syncStatus?: SyncStatusInfo;
  syncing?: boolean;
}

export interface TrendPoint {
  date: string;
  recoveryScore: number | null;
  recoveryZone: RecoveryResult['zone'];
  strainPct: number;
  strainIndex: number;
  rawTrimp?: number;
  aerobicMin?: number;
  sleepScore: number | null;
  sleepDurationMin: number;
  hrvMs: number | null;
  restingHrBpm: number | null;
  spo2Avg?: number | null;
  stressAvg?: number | null;
  highStressMin?: number;
  steps: number;
  activeCalories?: number;
}

export interface TrendsResponse {
  days: number;
  hrvBaselineMean: number | null;
  hrvBaselineStd: number | null;
  hrvStatus?: HrvStatusResult | null;
  rhrBaselineMean: number | null;
  rhrBaselineStd: number | null;
  trainingLoad?: TrainingLoadSummary;
  cardioFitness?: CardioFitnessResult;
  avgActiveCalories?: number | null;
  bmrCalories?: number | null;
  avgStress?: number | null;
  stressHrvCorrelation?: StressHrvCorrelation | null;
  periodComparison?: PeriodComparisonResult | null;
  workouts?: WorkoutSummary[];
  points: TrendPoint[];
}

export interface MiStatusResponse {
  connected: boolean;
  userId: string | null;
  region: string | null;
  healthHost: string | null;
  deviceModelName?: string | null;
  syncing: boolean;
  syncStatus: SyncStatusInfo;
}

export interface UserProfileSettings {
  age: number;
  sex: 'male' | 'female' | 'other';
  customMaxHr: number | null;
  heightCm?: number | null;
  weightKg?: number | null;
  baseSleepNeedMin: number;
  stepGoal?: number;
  syncIntervalMinutes: number;
  language: 'zh-TW' | 'zh-CN' | 'en';
}

export type UserRole = 'admin' | 'member';

export interface AuthUser {
  id: string;
  username: string;
  displayName: string;
  role: UserRole;
  createdAt: number;
  hasPassword: boolean;
}

export interface FamilyMemberSummary extends AuthUser {
  miConnected: boolean;
  lastSyncAt: number | null;
}

export interface AccountInfoResponse {
  user: AuthUser;
  personalApiToken: string;
  authRequired: boolean;
  needsCurrentPassword?: boolean;
}
