import type { SleepStage, TimeInterval, WorkoutRecord } from './types.js';

/**
 * Shared sleep & workout overlap clustering / signal-donation algorithms used by both
 * ingestion (`miclient/parsers.ts`) and read-time analytics (`analytics/sleep.ts`).
 */

export interface SleepDedupeRecord {
  startTime: number;
  endTime: number;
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
  breathRate?: number | null;
  breathQuality?: number | null;
  inBedStartTs?: number | null;
  inBedEndTs?: number | null;
  inBedStart?: number;
  inBedEnd?: number;
  tzIn15Min?: number | null;
  tzOffsetMin?: number | null;
  date?: string;
}

export function mergedIntervalSec(intervals: TimeInterval[]): number {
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
}

export function hasSleepStages(row: SleepDedupeRecord): boolean {
  return row.deepMin + row.lightMin + row.remMin > 0 || row.stages.length > 0;
}

export function sleepRecordsOverlap(a: SleepDedupeRecord, b: SleepDedupeRecord): boolean {
  const overlapSec = Math.min(a.endTime, b.endTime) - Math.max(a.startTime, b.startTime);
  if (overlapSec <= 0) return false;
  const minSpan = Math.max(1, Math.min(a.endTime - a.startTime, b.endTime - b.startTime));
  return overlapSec / minSpan >= 0.5 || Math.abs(a.startTime - b.startTime) <= 300;
}

export function donateSleepSignals<T extends SleepDedupeRecord>(target: T, donor: T): void {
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
  if ('tzIn15Min' in target && target.tzIn15Min == null && donor.tzIn15Min != null) {
    target.tzIn15Min = donor.tzIn15Min;
  }
  if (
    target.inBedStartTs == null &&
    donor.inBedStartTs != null &&
    donor.inBedStartTs <= target.startTime &&
    Math.abs(donor.startTime - target.startTime) <= 600
  ) {
    target.inBedStartTs = donor.inBedStartTs;
    if ('inBedStart' in target) {
      target.inBedStart = donor.inBedStartTs;
    }
  }
  if (
    target.inBedEndTs == null &&
    donor.inBedEndTs != null &&
    donor.inBedEndTs >= target.endTime &&
    Math.abs(donor.endTime - target.endTime) <= 600
  ) {
    target.inBedEndTs = donor.inBedEndTs;
    if ('inBedEnd' in target) {
      target.inBedEnd = donor.inBedEndTs;
    }
  }
}

export function donateSleepStagesIfMissing<T extends SleepDedupeRecord>(
  target: T,
  donor: T,
): void {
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
      if (donor.endTime > target.endTime) {
        target.endTime = donor.endTime;
        if ('date' in target && typeof donor.date === 'string') {
          target.date = donor.date;
        }
      }
    }
  }
  if (target.stages.length === 0 && donor.stages.length > 0) {
    target.stages = donor.stages;
  }
}

export interface SleepDedupeOptions<T extends SleepDedupeRecord> {
  /** Optional tie-breaking comparator evaluated before stage/duration quality checks (e.g. wearable vs. phone stream). */
  preCompare?: (a: T, b: T) => number;
}

/**
 * Suppresses spanning summaries that bridge >= 2 strictly disjoint shorter segments covering
 * >= 50% of its span (with comparable combined duration and without sacrificing stages),
 * clusters remaining overlapping rows, selects the highest-quality primary per cluster,
 * and donates HRV/HR/respiratory/in-bed/stage signals from donors and suppressed spans.
 */
export function dedupeSleepRecords<T extends SleepDedupeRecord>(
  records: T[],
  options?: SleepDedupeOptions<T>,
): T[] {
  if (records.length === 0) return [];
  if (records.length === 1) return [{ ...records[0] }];

  const sorted = [...records].sort((a, b) => a.startTime - b.startTime);
  const preCompare = options?.preCompare;

  const spanningIdx = new Set<number>();
  for (let i = 0; i < sorted.length; i++) {
    const s = sorted[i];
    const sSpan = Math.max(1, s.endTime - s.startTime);
    const covered = sorted.filter(
      (other, idx) =>
        idx !== i &&
        other.endTime - other.startTime < sSpan &&
        Math.min(s.endTime, other.endTime) - Math.max(s.startTime, other.startTime) > 0,
    );
    if (covered.length < 2) continue;

    const disjoint: T[] = [];
    for (const seg of covered) {
      const hasAnyOverlap = disjoint.some(
        (d) => Math.min(d.endTime, seg.endTime) > Math.max(d.startTime, seg.startTime),
      );
      if (!hasAnyOverlap) {
        disjoint.push(seg);
      }
    }
    if (disjoint.length < 2) continue;

    const coveredSec = mergedIntervalSec(
      disjoint.map((seg) => ({
        start: Math.max(s.startTime, seg.startTime),
        end: Math.min(s.endTime, seg.endTime),
      })),
    );
    const combinedDurationMin = disjoint.reduce((sum, seg) => sum + seg.durationMin, 0);
    const sStaged = hasSleepStages(s);
    const disjointStaged = disjoint.some((seg) => hasSleepStages(seg));
    if (
      coveredSec / sSpan >= 0.5 &&
      combinedDurationMin >= s.durationMin * 0.8 &&
      (!sStaged || disjointStaged)
    ) {
      spanningIdx.add(i);
    }
  }

  const clusters: T[][] = [];
  for (let i = 0; i < sorted.length; i++) {
    if (spanningIdx.has(i)) continue;
    const row = sorted[i];
    let matched: T[] | null = null;
    for (const cluster of clusters) {
      if (cluster.some((other) => sleepRecordsOverlap(row, other))) {
        matched = cluster;
        break;
      }
    }
    if (matched) matched.push(row);
    else clusters.push([row]);
  }

  const merged = clusters.map((cluster) => {
    if (cluster.length === 1) return { ...cluster[0] };
    // Cluster-scoped reference duration yields a strict weak ordering (no pairwise A < B < C < A cycles).
    const stagedRows = cluster.filter((r) => hasSleepStages(r));
    const refPool = stagedRows.length > 0 ? stagedRows : cluster;
    const clusterMaxDur = Math.max(1, ...refPool.map((r) => r.durationMin));
    const nearFullThreshold = clusterMaxDur * 0.85;
    const ranked = [...cluster].sort((a, b) => {
      if (preCompare) {
        const pre = preCompare(a, b);
        if (pre !== 0) return pre;
      }
      const aHasStages = hasSleepStages(a) ? 1 : 0;
      const bHasStages = hasSleepStages(b) ? 1 : 0;
      if (aHasStages !== bHasStages) return bHasStages - aHasStages;
      // Never let a short HRV fragment (< 85% of cluster max duration) truncate a full night.
      const aNearFull = a.durationMin >= nearFullThreshold ? 1 : 0;
      const bNearFull = b.durationMin >= nearFullThreshold ? 1 : 0;
      if (aNearFull !== bNearFull) return bNearFull - aNearFull;
      const aDetailed = a.stages.length > 0 ? 1 : 0;
      const bDetailed = b.stages.length > 0 ? 1 : 0;
      if (aDetailed !== bDetailed) return bDetailed - aDetailed;
      const aHasHrv = a.avgHrvMs != null ? 1 : 0;
      const bHasHrv = b.avgHrvMs != null ? 1 : 0;
      if (aHasHrv !== bHasHrv) return bHasHrv - aHasHrv;
      if (a.durationMin !== b.durationMin) return b.durationMin - a.durationMin;
      return a.startTime - b.startTime;
    });
    const primary = { ...ranked[0] };
    for (let i = 1; i < ranked.length; i++) {
      const donor = ranked[i];
      donateSleepSignals(primary, donor);
      donateSleepStagesIfMissing(primary, donor);
    }
    return primary;
  });

  for (const idx of spanningIdx) {
    const donor = sorted[idx];
    for (const seg of merged) {
      if (Math.min(seg.endTime, donor.endTime) - Math.max(seg.startTime, donor.startTime) > 0) {
        donateSleepSignals(seg, donor);
      }
    }
  }

  return merged.sort((a, b) => a.startTime - b.startTime);
}

export function workoutRichnessScore(record: WorkoutRecord, phone: boolean): number {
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

function workoutZonesTotalSec(zones: WorkoutRecord['zonesSec']): number {
  return zones.warmup + zones.fatBurn + zones.aerobic + zones.anaerobic + zones.extreme;
}

export function donateWorkoutSignals<T extends WorkoutRecord>(target: T, donor: T): void {
  if (target.distanceM == null && donor.distanceM != null) {
    target.distanceM = donor.distanceM;
  }
  if (target.calories == null && donor.calories != null) {
    target.calories = donor.calories;
  }
  if (target.avgHr == null && donor.avgHr != null) {
    target.avgHr = donor.avgHr;
  }
  if (target.maxHr == null && donor.maxHr != null) {
    target.maxHr = donor.maxHr;
  }
  if (target.minHr == null && donor.minHr != null) {
    target.minHr = donor.minHr;
  }
  if (target.avgPaceSecPerKm == null && donor.avgPaceSecPerKm != null) {
    target.avgPaceSecPerKm = donor.avgPaceSecPerKm;
  }
  if (target.maxSpeedKmh == null && donor.maxSpeedKmh != null) {
    target.maxSpeedKmh = donor.maxSpeedKmh;
  }
  if (target.steps == null && donor.steps != null) {
    target.steps = donor.steps;
  }
  if (target.avgCadence == null && donor.avgCadence != null) {
    target.avgCadence = donor.avgCadence;
  }
  if (workoutZonesTotalSec(target.zonesSec) === 0 && workoutZonesTotalSec(donor.zonesSec) > 0) {
    target.zonesSec = { ...donor.zonesSec };
  }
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

/**
 * Clusters overlapping workout entries (>= 80% overlap ratio against the shorter span)
 * and keeps the highest-richness entry per cluster, donating missing telemetry from losers.
 */
export function clusterAndMergeWorkouts<T extends WorkoutRecord>(
  items: Array<{ record: T; richness: number }>,
): T[] {
  if (items.length === 0) return [];
  const sorted = [...items].sort((a, b) => a.record.startTime - b.record.startTime);
  const clusters: Array<Array<{ record: T; richness: number }>> = [];

  for (const item of sorted) {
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
      const ranked = [...cluster].sort(
        (a, b) => b.richness - a.richness || b.record.durationSec - a.record.durationSec,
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
  return clusterAndMergeWorkouts(
    rows.map((record) => ({
      record,
      richness: workoutRichnessScore(record, false),
    })),
  );
}
