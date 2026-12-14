import { dedupeSleepRecords, mergedIntervalSec } from '../domain/dedupe.js';
import type { HeartRateSample } from '../domain/types.js';
import type { StoredSleepRow } from '../storage/types.js';
import { getLocalMinutesWithOffset } from '../time/index.js';
import { computeStats } from './recovery.js';

export type BreathStatus = 'normal' | 'elevated' | 'low' | 'watch';
export type SleepRegularityStatus = 'consistent' | 'moderate' | 'irregular';
export type OvernightHrDipStatus = 'early' | 'mid' | 'late';

export interface OvernightHrDipResult {
  /** Lowest 15-minute smoothed heart rate reached during the primary overnight sleep window (bpm). */
  nadirBpm: number;
  /** Epoch seconds of the midpoint of the lowest-HR sleep bin. */
  nadirTimestamp: number;
  /** Position of the overnight HR nadir as a percentage of total sleep span (0–100%). */
  nadirPct: number;
  /** Recovery curve classification: early (<= 50%), mid (51–75%), late (> 75%). */
  status: OvernightHrDipStatus;
}

export interface SleepRegularityResult {
  /** 0–100 consistency index derived from circular bedtime & wake-time variability. */
  score: number;
  /** Sample standard deviation of sleep onset time across recent nights (minutes). */
  bedtimeStdMin: number;
  /** Sample standard deviation of wake-up time across recent nights (minutes). */
  wakeTimeStdMin: number;
  /** Average bedtime/wake variability (±minutes). */
  avgStdMin: number;
  /** Circular mean local sleep onset time (minutes from local midnight, 0–1439). */
  avgBedtimeMin: number;
  /** Circular mean local wake-up time (minutes from local midnight, 0–1439). */
  avgWakeTimeMin: number;
  /** Absolute weekend vs. weekday sleep midpoint shift in minutes (when >=2 weekdays & >=1 weekend night). */
  socialJetlagMin: number | null;
  /** Number of overnight sleep episodes included in the calculation (4–14). */
  sampleDays: number;
  status: SleepRegularityStatus;
}

export interface SleepAnalysisResult {
  score: number | null;
  hasOvernight: boolean;
  durationMin: number;
  baseSleepNeedMin: number;
  sleepNeedMin: number;
  efficiency: number;
  deepMin: number;
  lightMin: number;
  remMin: number;
  awakeMin: number;
  restorativePct: number;
  debtMin: number;
  /** Sleep Onset Latency (minutes between bed_timestamp and sleep start) when reported by band. */
  sleepLatencyMin?: number | null;
  /** Number of wake-after-sleep-onset (WASO) bouts during the primary overnight episode. */
  awakeningsCount?: number | null;
  /** Overnight average respiratory rate (breaths/min) when reported by band. */
  breathRate?: number | null;
  /** Overnight breathing quality score (1–100) when reported by band. */
  breathQuality?: number | null;
  /** Rolling 60-day personal respiratory rate baseline (breaths/min). */
  breathRateBaseline?: number | null;
  /** Respiratory trend/quality status for overnight breathing alerts. */
  breathStatus?: BreathStatus | null;
  /** Rolling 7–14 day sleep schedule regularity & social jetlag summary. */
  regularity?: SleepRegularityResult | null;
  /** Overnight heart-rate dip timing (when continuous nocturnal HR samples cover the primary sleep window). */
  hrDip?: OvernightHrDipResult | null;
}

const SPLIT_NIGHT_MAX_GAP_SEC = 2 * 3600;
const SPLIT_NIGHT_MAX_TOTAL_GAP_SEC = 2 * 3600;
const LONG_OVERNIGHT_MIN = 360;
const SHORT_NAP_MAX_MIN = 90;
const SHORT_NAP_MERGE_MAX_GAP_SEC = 60 * 60;
const MAX_SOL_MIN = 240;

/**
 * Deduplicates overlapping stored sleep rows (e.g. `sleep` vs `watch_night_sleep` synced across
 * separate runs with slightly shifted `start_time` keys) while merging HRV, avg HR, and stages
 * from overlapping donors into the highest-quality row.
 */
export function dedupeStoredSleepRows(sessions: StoredSleepRow[]): StoredSleepRow[] {
  return dedupeSleepRecords(sessions);
}

/**
 * Groups consecutive sleep segments separated by <= 2 hours into continuous episodes so a
 * split overnight sleep (e.g. 160m + 30m awake + 270m) is evaluated as one overnight sleep
 * rather than discounting the shorter half as a daytime nap — while guarding against
 * transitive nap chaining and merging short evening/morning naps into complete nights.
 */
export function groupSleepEpisodes(sessions: StoredSleepRow[]): StoredSleepRow[][] {
  const deduped = dedupeStoredSleepRows(sessions);
  const episodes: StoredSleepRow[][] = [];
  const episodeTotalGapSec: number[] = [];
  for (const s of deduped) {
    const lastIdx = episodes.length - 1;
    const lastEp = lastIdx >= 0 ? episodes[lastIdx] : null;
    if (!lastEp) {
      episodes.push([s]);
      episodeTotalGapSec.push(0);
      continue;
    }
    const lastEnd = Math.max(...lastEp.map((x) => x.endTime));
    const gapSec = Math.max(0, s.startTime - lastEnd);
    const prevDurationMin = lastEp.reduce((sum, x) => sum + x.durationMin, 0);
    const isShortWithLongOvernight =
      gapSec > SHORT_NAP_MERGE_MAX_GAP_SEC &&
      ((prevDurationMin < SHORT_NAP_MAX_MIN && s.durationMin >= LONG_OVERNIGHT_MIN) ||
        (prevDurationMin >= LONG_OVERNIGHT_MIN && s.durationMin < SHORT_NAP_MAX_MIN));
    const nextTotalGap = episodeTotalGapSec[lastIdx] + gapSec;
    if (
      gapSec <= SPLIT_NIGHT_MAX_GAP_SEC &&
      nextTotalGap <= SPLIT_NIGHT_MAX_TOTAL_GAP_SEC &&
      !isShortWithLongOvernight
    ) {
      lastEp.push(s);
      episodeTotalGapSec[lastIdx] = nextTotalGap;
    } else {
      episodes.push([s]);
      episodeTotalGapSec.push(0);
    }
  }
  return episodes;
}

/**
 * Calculates dynamic sleep need based on base target, prior sleep debt,
 * and prior day cardiovascular strain (Process S homeostasis).
 */
export function calculateSleepNeed(
  baseNeedMin: number,
  priorSleepDeficitMin = 0,
  priorStrainPct = 0,
): number {
  const debtAdd = Math.max(0, Math.min(90, Math.round(priorSleepDeficitMin * 0.4)));
  const strainAdd =
    priorStrainPct > 40 ? Math.min(45, Math.round(((priorStrainPct - 40) / 60) * 45)) : 0;
  return baseNeedMin + debtAdd + strainAdd;
}

function extractSleepLatencyMin(episode: StoredSleepRow[]): number | null {
  if (episode.length === 0) return null;
  const first = [...episode].sort((a, b) => a.startTime - b.startTime)[0];
  if (
    first.inBedStartTs == null ||
    !Number.isFinite(first.inBedStartTs) ||
    first.inBedStartTs <= 0 ||
    first.inBedStartTs > first.startTime
  ) {
    return null;
  }
  const latMin = Math.round((first.startTime - first.inBedStartTs) / 60);
  return latMin >= 0 && latMin <= MAX_SOL_MIN ? latMin : null;
}

function countWasoAwakenings(
  episode: StoredSleepRow[],
  awakeMin: number,
  splitGapCount: number,
): number | null {
  const ordered = [...episode].sort((a, b) => a.startTime - b.startTime);
  const rawStages = ordered.flatMap((s) => s.stages).sort((a, b) => a.startTime - b.startTime);
  if (rawStages.length === 0) {
    if (splitGapCount > 0) return splitGapCount;
    return awakeMin === 0 ? 0 : null;
  }

  // Merge stages and fill >= 60s inter-segment awake gaps as stage 5.
  const merged = [rawStages[0]];
  for (let i = 1; i < rawStages.length; i++) {
    const prev = merged[merged.length - 1];
    const curr = rawStages[i];
    if (curr.startTime - prev.endTime >= 60) {
      merged.push({ startTime: prev.endTime, endTime: curr.startTime, stage: 5 });
    }
    merged.push(curr);
  }

  const firstSleepIdx = merged.findIndex((st) => st.stage !== 5);
  let lastSleepIdx = -1;
  for (let i = merged.length - 1; i >= 0; i--) {
    if (merged[i].stage !== 5) {
      lastSleepIdx = i;
      break;
    }
  }
  if (firstSleepIdx === -1 || lastSleepIdx <= firstSleepIdx) {
    return splitGapCount;
  }

  let bouts = 0;
  let boutStart = -1;
  let boutEnd = -1;
  const flushBout = () => {
    if (boutStart >= 0 && boutEnd - boutStart >= 60) {
      bouts += 1;
    }
    boutStart = -1;
    boutEnd = -1;
  };

  for (let i = firstSleepIdx + 1; i < lastSleepIdx; i++) {
    const st = merged[i];
    if (st.stage === 5) {
      if (boutStart < 0) {
        boutStart = st.startTime;
        boutEnd = st.endTime;
      } else if (st.startTime - boutEnd < 60) {
        boutEnd = Math.max(boutEnd, st.endTime);
      } else {
        flushBout();
        boutStart = st.startTime;
        boutEnd = st.endTime;
      }
    } else {
      flushBout();
    }
  }
  flushBout();

  return Math.max(bouts, splitGapCount);
}

function extractEpisodeBreathMetrics(episode: StoredSleepRow[]): {
  breathRate: number | null;
  breathQuality: number | null;
} {
  const withRate = episode.filter(
    (s) => s.breathRate != null && Number.isFinite(s.breathRate) && s.breathRate >= 6 && s.breathRate <= 40,
  );
  let breathRate: number | null = null;
  if (withRate.length > 0) {
    const wSum = withRate.reduce((acc, s) => acc + Math.max(1, s.durationMin), 0);
    const val =
      withRate.reduce((acc, s) => acc + (s.breathRate as number) * Math.max(1, s.durationMin), 0) /
      wSum;
    breathRate = Math.round(val * 10) / 10;
  }

  const withQuality = episode.filter(
    (s) =>
      s.breathQuality != null &&
      Number.isFinite(s.breathQuality) &&
      s.breathQuality >= 1 &&
      s.breathQuality <= 100,
  );
  let breathQuality: number | null = null;
  if (withQuality.length > 0) {
    const wSum = withQuality.reduce((acc, s) => acc + Math.max(1, s.durationMin), 0);
    const val =
      withQuality.reduce(
        (acc, s) => acc + (s.breathQuality as number) * Math.max(1, s.durationMin),
        0,
      ) / wSum;
    breathQuality = Math.round(val);
  }

  return { breathRate, breathQuality };
}

/**
 * Evaluates overnight breathing rate & quality against normal adult bounds (12–20 br/min)
 * and optional 60-day personal respiratory baseline.
 */
export function evaluateBreathStatus(
  breathRate: number | null,
  breathQuality: number | null,
  baselineBreathRates: number[] = [],
): { breathRateBaseline: number | null; breathStatus: BreathStatus | null } {
  const validBase = baselineBreathRates.filter((v) => Number.isFinite(v) && v >= 6 && v <= 40);
  const stats = validBase.length >= 3 ? computeStats(validBase, 1.0) : null;
  const breathRateBaseline = stats ? Math.round(stats.mean * 10) / 10 : null;

  if (breathRate == null && breathQuality == null) {
    return { breathRateBaseline, breathStatus: null };
  }
  if (breathRate != null && breathRate < 10) {
    return { breathRateBaseline, breathStatus: 'low' };
  }
  const z =
    breathRate != null && stats && validBase.length >= 7
      ? (breathRate - stats.mean) / stats.std
      : null;
  if (
    breathRate != null &&
    (breathRate >= 21 || (z != null && z >= 2.0 && stats != null && breathRate - stats.mean >= 2.0))
  ) {
    return { breathRateBaseline, breathStatus: 'elevated' };
  }
  if (
    (breathQuality != null && breathQuality < 70) ||
    (breathRate != null &&
      (breathRate >= 20 || (z != null && z >= 1.5 && stats != null && breathRate - stats.mean >= 1.5)))
  ) {
    return { breathRateBaseline, breathStatus: 'watch' };
  }
  return { breathRateBaseline, breathStatus: 'normal' };
}

function circularMeanMin(minutesList: number[]): number {
  const twoPi = Math.PI * 2;
  let sinSum = 0;
  let cosSum = 0;
  for (const m of minutesList) {
    const theta = (m / 1440) * twoPi;
    sinSum += Math.sin(theta);
    cosSum += Math.cos(theta);
  }
  let angle = Math.atan2(sinSum / minutesList.length, cosSum / minutesList.length);
  if (angle < 0) angle += twoPi;
  return ((angle / twoPi) * 1440) % 1440;
}

function wrappedDiffMin(a: number, b: number): number {
  let d = ((a - b) % 1440 + 1440) % 1440;
  if (d > 720) d -= 1440;
  return d;
}

function circularStdMin(minutesList: number[]): { meanMin: number; stdMin: number } {
  const meanMin = circularMeanMin(minutesList);
  if (minutesList.length < 2) {
    return { meanMin: Math.round(meanMin) % 1440, stdMin: 0 };
  }
  const sqSum = minutesList.reduce((acc, m) => acc + wrappedDiffMin(m, meanMin) ** 2, 0);
  const stdMin = Math.sqrt(sqSum / (minutesList.length - 1));
  return { meanMin: Math.round(meanMin) % 1440, stdMin: Math.round(stdMin) };
}

/**
 * Computes rolling 7–14 day Sleep Regularity (bedtime & wake-time circular variability)
 * and Social Jetlag (weekend vs. weekday sleep midpoint shift).
 * Evaluates each night in its recorded local timezone (`tzOffsetMin`) when available so
 * cross-timezone travel does not artificially inflate bedtime/wake variability.
 * Requires >= 4 overnight episodes so sparse histories never emit noisy estimates.
 */
export function calculateSleepRegularity(
  overnightNights: Array<{
    date: string;
    startTime: number;
    endTime: number;
    tzOffsetMin?: number | null;
  }>,
  timeZone: string,
): SleepRegularityResult | null {
  const valid = overnightNights
    .filter((n) => Number.isFinite(n.startTime) && Number.isFinite(n.endTime) && n.endTime > n.startTime)
    .slice(-14);
  if (valid.length < 4) return null;

  const bedMins = valid.map((n) => getLocalMinutesWithOffset(n.startTime, n.tzOffsetMin, timeZone));
  const wakeMins = valid.map((n) => getLocalMinutesWithOffset(n.endTime, n.tzOffsetMin, timeZone));

  const bedStats = circularStdMin(bedMins);
  const wakeStats = circularStdMin(wakeMins);
  const avgStdMin = Math.round((bedStats.stdMin + wakeStats.stdMin) / 2);
  const score = Math.round(Math.max(0, Math.min(100, 100 * Math.exp(-Math.pow(avgStdMin / 75, 1.5)))));
  const status: SleepRegularityStatus =
    avgStdMin <= 30 ? 'consistent' : avgStdMin <= 60 ? 'moderate' : 'irregular';

  // Social Jetlag: weekend (Sat/Sun wake date = Fri/Sat night) vs. weekday (Mon–Fri wake date) sleep midpoint.
  const weekdayMids: number[] = [];
  const weekendMids: number[] = [];
  for (const n of valid) {
    const midEpoch = Math.round((n.startTime + n.endTime) / 2);
    const midMin = getLocalMinutesWithOffset(midEpoch, n.tzOffsetMin, timeZone);
    const [y, m, d] = n.date.split('-').map(Number);
    if (!y || !m || !d) continue;
    const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay(); // 0=Sun, 6=Sat
    if (dow === 0 || dow === 6) weekendMids.push(midMin);
    else weekdayMids.push(midMin);
  }
  const socialJetlagMin =
    weekdayMids.length >= 2 && weekendMids.length >= 1
      ? Math.round(Math.abs(wrappedDiffMin(circularMeanMin(weekendMids), circularMeanMin(weekdayMids))))
      : null;

  return {
    score,
    bedtimeStdMin: bedStats.stdMin,
    wakeTimeStdMin: wakeStats.stdMin,
    avgStdMin,
    avgBedtimeMin: bedStats.meanMin,
    avgWakeTimeMin: wakeStats.meanMin,
    socialJetlagMin,
    sampleDays: valid.length,
    status,
  };
}

/**
 * Evaluates overnight heart-rate dip timing within the primary overnight sleep window.
 * Smooths samples into 15-minute bins to ignore single-sample optical PPG dips, requiring
 * >= 12 valid samples across >= 4 bins covering at least 50% of the sleep span.
 *
 * Physiological interpretation:
 *  - `early` (nadir <= 50% of night): rapid parasympathetic dominance / restorative hammock curve.
 *  - `mid` (51–75% of night): typical overnight HR stabilization.
 *  - `late` (> 75% of night): delayed HR recovery (often seen after late meals, alcohol, or evening strain).
 */
export function calculateOvernightHrDip(
  hrSamples: HeartRateSample[],
  sleepStartSec: number,
  sleepEndSec: number,
): OvernightHrDipResult | null {
  const spanSec = sleepEndSec - sleepStartSec;
  if (
    !Number.isFinite(sleepStartSec) ||
    !Number.isFinite(sleepEndSec) ||
    spanSec < 3 * 3600
  ) {
    return null;
  }

  const inWindow = hrSamples.filter(
    (s) =>
      Number.isFinite(s.timestamp) &&
      Number.isFinite(s.bpm) &&
      s.timestamp >= sleepStartSec &&
      s.timestamp <= sleepEndSec &&
      s.bpm >= 25 &&
      s.bpm <= 220,
  );
  if (inWindow.length < 12) return null;

  const BIN_SEC = 15 * 60;
  const numBins = Math.max(1, Math.ceil(spanSec / BIN_SEC));
  const bins = new Map<number, number[]>();
  for (const s of inWindow) {
    const idx = Math.min(numBins - 1, Math.floor((s.timestamp - sleepStartSec) / BIN_SEC));
    const arr = bins.get(idx);
    if (arr) arr.push(s.bpm);
    else bins.set(idx, [s.bpm]);
  }
  if (bins.size < 4) return null;

  const binIndices = [...bins.keys()].sort((a, b) => a - b);
  const occupiedSec = bins.size * BIN_SEC;
  if (occupiedSec < spanSec * 0.5) return null;

  // Require HR coverage across both halves of the sleep window so a dead battery or
  // mid-night removal (e.g., 0 samples in hours 4-8) cannot falsely emit 'early'.
  const midBin = numBins / 2;
  let firstHalfBins = 0;
  let secondHalfBins = 0;
  for (const idx of binIndices) {
    if (idx < midBin) firstHalfBins += 1;
    else secondHalfBins += 1;
  }
  const earliestBin = binIndices[0];
  const latestBin = binIndices[binIndices.length - 1];
  if (
    firstHalfBins < 2 ||
    secondHalfBins < 2 ||
    earliestBin > Math.floor((numBins - 1) * 0.35) ||
    latestBin < Math.ceil((numBins - 1) * 0.65)
  ) {
    return null;
  }

  const medianOf = (vals: number[]): number => {
    const sorted = [...vals].sort((a, b) => a - b);
    const mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
  };

  const rawMedians = new Map<number, number>();
  for (const idx of binIndices) {
    rawMedians.set(idx, medianOf(bins.get(idx)!));
  }

  let bestBin = binIndices[0];
  let bestBpm = Infinity;
  for (let i = 0; i < binIndices.length; i++) {
    const idx = binIndices[i];
    const vals = bins.get(idx)!;
    let smoothed = rawMedians.get(idx)!;
    // In 10-30 min periodic monitoring modes, a bin can hold a single sample; apply a 3-bin
    // running median across nearest populated neighbors (within ±2 bins = ±30 min) so one
    // loose-strap PPG dip on a boundary, gap edge, or 30-min cadence cannot win the nadir.
    if (vals.length < 2) {
      const neighbors: number[] = [smoothed];
      const prevIdx = i > 0 ? binIndices[i - 1] : null;
      const nextIdx = i + 1 < binIndices.length ? binIndices[i + 1] : null;
      const hasPrev = prevIdx !== null && idx - prevIdx <= 2;
      const hasNext = nextIdx !== null && nextIdx - idx <= 2;
      if (hasPrev) neighbors.push(rawMedians.get(prevIdx!)!);
      if (hasNext) neighbors.push(rawMedians.get(nextIdx!)!);
      if (neighbors.length === 2) {
        if (hasPrev && i >= 2 && idx - binIndices[i - 2] <= 4) {
          neighbors.push(rawMedians.get(binIndices[i - 2])!);
        } else if (hasNext && i + 2 < binIndices.length && binIndices[i + 2] - idx <= 4) {
          neighbors.push(rawMedians.get(binIndices[i + 2])!);
        }
      }
      if (neighbors.length >= 3) {
        smoothed = medianOf(neighbors);
      } else if (neighbors.length === 2) {
        smoothed = Math.max(neighbors[0], neighbors[1]);
      } else {
        continue;
      }
    }
    if (smoothed < bestBpm) {
      bestBpm = smoothed;
      bestBin = idx;
    }
  }
  if (!Number.isFinite(bestBpm)) return null;

  const binStart = sleepStartSec + bestBin * BIN_SEC;
  const binEnd = Math.min(sleepEndSec, binStart + BIN_SEC);
  const nadirTimestamp = Math.round((binStart + binEnd) / 2);
  const nadirPct = Math.max(
    0,
    Math.min(100, Math.round(((nadirTimestamp - sleepStartSec) / spanSec) * 100)),
  );
  const status: OvernightHrDipStatus =
    nadirPct <= 50 ? 'early' : nadirPct <= 75 ? 'mid' : 'late';

  return {
    nadirBpm: Math.round(bestBpm),
    nadirTimestamp,
    nadirPct,
    status,
  };
}

/**
 * Evaluates a night's sleep quality (0–100) from duration vs. sleep need (70%),
 * restorative Deep+REM stage composition against actual staged sleep (20%), and
 * Ohayon et al. (2017) NSF continuity (10%) with a duration-anchored cap so short
 * nights stay realistically scored without double-penalizing sleep debt.
 */
export function calculateSleepAnalysis(
  sessions: StoredSleepRow[],
  baseNeedMin = 450,
  priorSleepDeficitMin = 0,
  priorStrainPct = 0,
): SleepAnalysisResult {
  const sleepNeedMin = calculateSleepNeed(baseNeedMin, priorSleepDeficitMin, priorStrainPct);

  if (sessions.length === 0) {
    return {
      score: null,
      hasOvernight: false,
      durationMin: 0,
      baseSleepNeedMin: baseNeedMin,
      sleepNeedMin,
      efficiency: 0,
      deepMin: 0,
      lightMin: 0,
      remMin: 0,
      awakeMin: 0,
      restorativePct: 0,
      debtMin: sleepNeedMin,
      sleepLatencyMin: null,
      awakeningsCount: null,
      breathRate: null,
      breathQuality: null,
      breathRateBaseline: null,
      breathStatus: null,
      regularity: null,
    };
  }

  const deduped = dedupeStoredSleepRows(sessions);
  const clipOverlappingDurationMin = (rows: StoredSleepRow[]): number => {
    const rawSum = rows.reduce((acc, s) => acc + s.durationMin, 0);
    const wallUnionMin = Math.round(
      mergedIntervalSec(rows.map((s) => ({ start: s.startTime, end: s.endTime }))) / 60,
    );
    return wallUnionMin > 0 ? Math.min(rawSum, wallUnionMin) : rawSum;
  };
  const durationMin = clipOverlappingDurationMin(deduped);
  const episodes = groupSleepEpisodes(deduped);
  const overnightEpisodes = episodes
    .map((ep) => ({ ep, totalMin: clipOverlappingDurationMin(ep) }))
    .filter((x) => x.totalMin >= 180)
    .sort((a, b) => b.totalMin - a.totalMin);
  const hasOvernight = overnightEpisodes.length > 0;
  // Align with dashboard's primary overnight episode: treat only the longest >= 3h episode
  // as primary overnight sleep so any secondary episode on the same day is credited as a nap.
  const primaryEpisode = hasOvernight ? overnightEpisodes[0].ep : null;
  const qualitySessions = primaryEpisode ?? deduped;

  const primaryDurationMin = clipOverlappingDurationMin(qualitySessions);
  const napMin = Math.max(0, durationMin - primaryDurationMin);
  // Naps help trim sleep debt (~35% effective credit) without inflating overnight sleep score to ~98
  const effectiveDurationMin = hasOvernight
    ? primaryDurationMin + Math.round(napMin * 0.35)
    : durationMin;

  const deepMin = qualitySessions.reduce((acc, s) => acc + s.deepMin, 0);
  const lightMin = qualitySessions.reduce((acc, s) => acc + s.lightMin, 0);
  const remMin = qualitySessions.reduce((acc, s) => acc + s.remMin, 0);
  const segmentAwakeMin = qualitySessions.reduce((acc, s) => acc + s.awakeMin, 0);

  // Include inter-segment awake gaps in split overnight episodes so awakeMin, efficiency,
  // and continuityScore match the awake gap rendered in the hypnogram.
  let splitGapAwakeMin = 0;
  let splitGapCount = 0;
  if (primaryEpisode && primaryEpisode.length > 1) {
    const ordered = [...primaryEpisode].sort((a, b) => a.startTime - b.startTime);
    for (let i = 1; i < ordered.length; i++) {
      const gapSec = ordered[i].startTime - ordered[i - 1].endTime;
      if (gapSec >= 60) {
        splitGapAwakeMin += Math.round(gapSec / 60);
        splitGapCount += 1;
      }
    }
  }
  const awakeMin = segmentAwakeMin + splitGapAwakeMin;
  const sleepLatencyMin = extractSleepLatencyMin(qualitySessions);
  const awakeningsCount = countWasoAwakenings(qualitySessions, awakeMin, splitGapCount);
  const { breathRate, breathQuality } = extractEpisodeBreathMetrics(qualitySessions);
  const { breathRateBaseline, breathStatus } = evaluateBreathStatus(breathRate, breathQuality);

  let weightedEff = 0;
  if (primaryDurationMin > 0) {
    if (splitGapAwakeMin > 0) {
      const inSegmentAwake = qualitySessions.reduce((acc, s) => {
        const effAwake =
          s.efficiency > 0 && s.efficiency < 100
            ? Math.round((s.durationMin * (100 - s.efficiency)) / s.efficiency)
            : 0;
        return acc + Math.max(s.awakeMin, effAwake);
      }, 0);
      const totalBedMin = primaryDurationMin + inSegmentAwake + splitGapAwakeMin;
      weightedEff = Math.max(0, Math.min(100, Math.round((primaryDurationMin / totalBedMin) * 100)));
    } else {
      const rawDurSum = qualitySessions.reduce((acc, s) => acc + Math.max(0, s.durationMin), 0);
      weightedEff =
        rawDurSum > 0
          ? Math.max(
              0,
              Math.min(
                100,
                Math.round(
                  qualitySessions.reduce(
                    (acc, s) => acc + s.efficiency * Math.max(0, s.durationMin),
                    0,
                  ) / rawDurSum,
                ),
              ),
            )
          : 0;
    }
  }

  const restorativeMin = deepMin + remMin;
  const stagedMin = deepMin + lightMin + remMin;
  const restorativePct =
    stagedMin > 0
      ? Math.round((restorativeMin / stagedMin) * 100)
      : primaryDurationMin > 0
        ? Math.round((restorativeMin / primaryDurationMin) * 100)
        : 0;

  // Nap-only days (no overnight sleep >= 3h) keep `score: null` so they never force a RED Recovery.
  if (!hasOvernight) {
    return {
      score: null,
      hasOvernight: false,
      durationMin,
      baseSleepNeedMin: baseNeedMin,
      sleepNeedMin,
      efficiency: weightedEff,
      deepMin,
      lightMin,
      remMin,
      awakeMin,
      restorativePct,
      debtMin: Math.max(0, sleepNeedMin - Math.round(durationMin * 0.35)),
      sleepLatencyMin,
      awakeningsCount,
      breathRate,
      breathQuality,
      breathRateBaseline,
      breathStatus,
      regularity: null,
    };
  }

  // Component 1 (70%): Effective duration achieved vs Sleep Need
  const durationRatio = Math.min(1, effectiveDurationMin / Math.max(180, sleepNeedMin));
  const durationScore = Math.pow(durationRatio, 1.85) * 100;

  // Component 2 (20%): Restorative Deep (~20%) + REM (~23%) against actual staged sleep
  // (Ohayon et al. 2004 adult PSG norms). Anchoring to `stagedMin` instead of `sleepNeedMin`
  // eliminates double-penalizing sleep debt while keeping the `stagedMin > 0` guard intact.
  const hasStages = stagedMin > 0;
  const deepScore = Math.min(100, (deepMin / Math.max(1, stagedMin * 0.2)) * 100);
  const remScore = Math.min(100, (remMin / Math.max(1, stagedMin * 0.23)) * 100);
  const stageScore = hasStages ? deepScore * 0.5 + remScore * 0.5 : durationScore;

  // Component 3 (10%): Continuity aligned with Ohayon et al. (2017) NSF sleep quality consensus:
  // efficiency >= 85% is "appropriate" (75% -> 0, 85% -> 50, 95%+ -> 100), with bounded penalties
  // for prolonged WASO (> 20m), delayed sleep onset latency (> 30m), and > 1 awakening.
  const effBase = Math.max(0, Math.min(100, ((weightedEff - 75) / 20) * 100));
  const awakePenalty = Math.min(20, Math.max(0, awakeMin - 20) * 1.0);
  const solPenalty =
    sleepLatencyMin != null ? Math.min(15, Math.max(0, sleepLatencyMin - 30) * 0.5) : 0;
  const awakeningPenalty =
    awakeningsCount != null ? Math.min(15, Math.max(0, awakeningsCount - 1) * 5) : 0;
  const continuityScore = Math.max(0, effBase - awakePenalty - solPenalty - awakeningPenalty);

  const rawScore = durationScore * 0.7 + stageScore * 0.2 + continuityScore * 0.1;
  const durationCap = Math.min(100, Math.round(durationRatio * 100 + 2));
  const score = Math.round(Math.max(0, Math.min(durationCap, rawScore)));

  return {
    score,
    hasOvernight: true,
    durationMin,
    baseSleepNeedMin: baseNeedMin,
    sleepNeedMin,
    efficiency: weightedEff,
    deepMin,
    lightMin,
    remMin,
    awakeMin,
    restorativePct,
    debtMin: Math.max(0, sleepNeedMin - effectiveDurationMin),
    sleepLatencyMin,
    awakeningsCount,
    breathRate,
    breathQuality,
    breathRateBaseline,
    breathStatus,
    regularity: null,
  };
}
