import { describe, expect, it } from 'vitest';
import { calculateBmrKcal, calculateHrEnergy, keytelKcalPerMin } from '@miband-pulse/core';

const profile = { age: 35, sex: 'male' as const, heightCm: 175, weightKg: 75 };

function series(minutes: number, bpm: (i: number) => number, start = 1_700_000_000) {
  return Array.from({ length: minutes }, (_, i) => ({ timestamp: start + i * 60, bpm: bpm(i) }));
}

describe('HR-based energy expenditure', () => {
  it('computes Mifflin–St Jeor BMR', () => {
    expect(calculateBmrKcal(profile)).toBe(1674);
    expect(calculateBmrKcal({ ...profile, heightCm: null })).toBeNull();
  });

  it('Keytel equation gives plausible running expenditure', () => {
    const kcal = keytelKcalPerMin(150, 75, 35, 'male');
    expect(kcal).toBeGreaterThan(11);
    expect(kcal).toBeLessThan(15);
  });

  it('counts zero active burn when HR stays at rest', () => {
    const res = calculateHrEnergy(series(600, () => 58), profile, 55);
    expect(res?.activeKcal).toBe(0);
    expect(res?.coverageMinutes).toBe(600);
  });

  it('credits everyday movement on a non-workout day', () => {
    // 16h awake: mostly resting with ~90 min of walking-level HR (~100 bpm)
    const res = calculateHrEnergy(series(960, (i) => (i % 10 < 1 ? 100 : 65)), profile, 55);
    expect(res!.activeKcal).toBeGreaterThan(150);
    expect(res!.activeKcal).toBeLessThan(800);
  });

  it('caps band-off gaps, supports 10-min periodic HR, and requires weight', () => {
    const gap = [
      { timestamp: 0, bpm: 120 },
      { timestamp: 3 * 3600, bpm: 120 },
    ];
    expect(calculateHrEnergy(gap, profile, 55)!.coverageMinutes).toBe(2);
    expect(calculateHrEnergy(gap, { ...profile, weightKg: null }, 55)).toBeNull();

    // 10-min periodic sampling over 2 hours (12 intervals) should cover ~121m, not get halved to 60m
    const periodic10m = Array.from({ length: 13 }, (_, i) => ({
      timestamp: 1_700_000_000 + i * 600,
      bpm: 115,
    }));
    const res10m = calculateHrEnergy(periodic10m, profile, 55)!;
    expect(res10m.coverageMinutes).toBeGreaterThanOrEqual(120);
    expect(res10m.activeKcal).toBeGreaterThan(200);

    // VO2max-inclusive Keytel equation yields monotonically higher burn for heavier females
    const f60 = keytelKcalPerMin(145, 60, 35, 'female', 38);
    const f95 = keytelKcalPerMin(145, 95, 35, 'female', 38);
    expect(f95).toBeGreaterThan(f60);
  });
});
