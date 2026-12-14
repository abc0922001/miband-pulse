import { describe, expect, it } from 'vitest';
import {
  parseCaloriesRecords,
  parseHeartRateSamples,
  parseRestingHeartRateSamples,
  parseSleepSessions,
  parseSpO2Samples,
  parseSportRecords,
  parseStepsRecords,
} from '@miband-pulse/core';

describe('MiFitnessParsers', () => {
  it('parses sleep sessions with Mi Band 11 overnight HRV and filters phone mirror streams', () => {
    const bedtime = 1765209600; // example epoch
    const wake = bedtime + 7 * 3600 + 30 * 60;

    const wearableEntry = {
      key: 'sleep',
      time: wake,
      sid: 'xiaomi.watch.miband11',
      value: JSON.stringify({
        bedtime,
        wake_up_time: wake,
        bed_timestamp: bedtime - 600,
        out_bed_timestamp: wake + 300,
        duration: 417,
        sleep_duration: 480,
        sleep_efficiency: 98,
        sleep_deep_duration: 82,
        sleep_light_duration: 220,
        sleep_rem_duration: 115,
        sleep_awake_duration: 0,
        avg_hr: 58,
        avg_hrv: 36,
        min_hrv: 42,
        max_hrv: 95,
        hrv_analysis_timestamp: wake,
        items: [
          { start_time: bedtime, end_time: bedtime + 3600, state: 2 },
          { start_time: bedtime + 3600, end_time: bedtime + 7200, state: 3 },
          { start_time: bedtime + 7200, end_time: bedtime + 10800, state: 4 },
        ],
      }),
    };

    const phoneMirror = {
      key: 'sleep',
      time: wake,
      sid: 'hlth.gen_phone_1234',
      value: JSON.stringify({
        bedtime,
        wake_up_time: wake,
        duration: 450,
      }),
    };

    const sessions = parseSleepSessions([phoneMirror, wearableEntry]);
    expect(sessions).toHaveLength(1);
    expect(sessions[0].durationMin).toBe(417);
    expect(sessions[0].efficiency).toBe(98);
    expect(sessions[0].avgHrvMs).toBe(36);
    expect(sessions[0].minHrvMs).toBe(42);
    expect(sessions[0].maxHrvMs).toBe(95);
    expect(sessions[0].avgHr).toBe(58);
    expect(sessions[0].deepMin).toBe(82);
    expect(sessions[0].remMin).toBe(115);
  });

  it('parses heart rate, resting HR, SpO2, and steps', () => {
    const hrs = parseHeartRateSamples([
      { time: 1000, value: JSON.stringify({ time: 1000, bpm: 72 }) },
      { time: 1060, value: JSON.stringify({ time: 1060, hr: 145 }) },
      { time: 1120, value: JSON.stringify({ time: 1120, bpm: 5 }) }, // invalid out of range
    ]);
    expect(hrs).toHaveLength(2);
    expect(hrs[1].bpm).toBe(145);

    const rhr = parseRestingHeartRateSamples(
      [{ time: 1765240000, value: JSON.stringify({ date_time: 1765240000, bpm: 52 }) }],
      'Asia/Taipei',
    );
    expect(rhr).toHaveLength(1);
    expect(rhr[0].bpm).toBe(52);

    const spo2 = parseSpO2Samples([
      { time: 2000, value: JSON.stringify({ time: 2000, spo2: 98 }) },
    ]);
    expect(spo2[0].value).toBe(98);

    const steps = parseStepsRecords([
      { time: 3600, value: JSON.stringify({ time: 3600, steps: 450 }) },
      { time: 3600, value: JSON.stringify({ time: 3600, steps: 450 }) }, // duplicate ts
      { time: 3660, value: JSON.stringify({ time: 3660, steps: 900 }) },
    ]);
    expect(steps).toHaveLength(1);
    expect(steps[0].steps).toBe(1350);

    const calories = parseCaloriesRecords([
      { time: 3600, value: JSON.stringify({ time: 3600, calories: 12 }) },
      { time: 3600, value: JSON.stringify({ time: 3600, calories: 12 }) }, // duplicate ts
      { time: 3660, value: JSON.stringify({ time: 3660, calories: 18 }) },
    ]);
    expect(calories).toHaveLength(1);
    expect(calories[0].calories).toBe(30);
  });

  it('parses Mi Fitness sport workout records with HR zones and pace', () => {
    const workouts = parseSportRecords([
      {
        key: 'outdoor_running',
        category: 'running',
        time: 1796030688,
        value: JSON.stringify({
          start_time: 1796030688,
          end_time: 1796032377,
          duration: 1689,
          distance: 2833,
          calories: 405,
          avg_hrm: 146,
          max_hrm: 167,
          min_hrm: 119,
          avg_pace: 596,
          max_speed: 9.86,
          steps: 3665,
          avg_cadence: 131,
          sport_type: 1,
          hrm_warm_up_duration: 33,
          hrm_fat_burning_duration: 332,
          hrm_aerobic_duration: 455,
          hrm_anaerobic_duration: 850,
          hrm_extreme_duration: 0,
        }),
      },
    ]);
    expect(workouts).toHaveLength(1);
    expect(workouts[0].sportKey).toBe('outdoor_running');
    expect(workouts[0].durationSec).toBe(1689);
    expect(workouts[0].distanceM).toBe(2833);
    expect(workouts[0].avgHr).toBe(146);
    expect(workouts[0].maxHr).toBe(167);
    expect(workouts[0].avgPaceSecPerKm).toBe(596);
    expect(workouts[0].zonesSec.aerobic).toBe(455);
    expect(workouts[0].zonesSec.anaerobic).toBe(850);
  });

  it('prefers hardware wearable stream over xiaomiwear_app / hlth.gen_* mirror streams for steps & calories', () => {
    const bandSid = '900123456';
    const steps = parseStepsRecords([
      { time: 3600, sid: bandSid, value: JSON.stringify({ time: 3600, steps: 144 }) },
      { time: 3600, sid: 'xiaomiwear_app', value: JSON.stringify({ time: 3600, steps: 156 }) },
      { time: 3660, sid: bandSid, value: JSON.stringify({ time: 3660, steps: 103 }) },
      { time: 3660, sid: 'hlth.gen_phone', value: JSON.stringify({ time: 3660, steps: 112 }) },
    ]);
    expect(steps).toEqual([{ timestamp: 3600, steps: 247 }]);

    const calories = parseCaloriesRecords([
      { time: 3600, sid: bandSid, value: JSON.stringify({ time: 3600, calories: 10 }) },
      { time: 3600, sid: 'xiaomiwear_app', value: JSON.stringify({ time: 3600, calories: 14 }) },
    ]);
    expect(calories).toEqual([{ timestamp: 3600, calories: 10 }]);

    // Falls back cleanly to app/phone records if no wearable stream is present at all
    const phoneOnly = parseStepsRecords([
      { time: 3600, sid: 'xiaomiwear_app', value: JSON.stringify({ time: 3600, steps: 88 }) },
    ]);
    expect(phoneOnly).toEqual([{ timestamp: 3600, steps: 88 }]);

    // Keeps phone steps in hours without wearable data while deduplicating wearable hours
    const mixedHours = parseStepsRecords([
      { time: 3600, sid: 'xiaomiwear_app', value: JSON.stringify({ time: 3600, steps: 120 }) },
      { time: 7200, sid: bandSid, value: JSON.stringify({ time: 7200, steps: 200 }) },
      { time: 7200, sid: 'mihlth.xiaomi.fitness.phone', value: JSON.stringify({ time: 7200, steps: 240 }) },
    ]);
    expect(mixedHours).toEqual([
      { timestamp: 3600, steps: 120 },
      { timestamp: 7200, steps: 200 },
    ]);

    // Half-hour timezone (Asia/Kolkata UTC+5:30): 2026-06-15T18:45:00Z is 2026-06-16 00:15 IST
    const istMidnightPlus15 = Math.floor(Date.parse('2026-06-15T18:45:00Z') / 1000);
    const istMidnight = Math.floor(Date.parse('2026-06-15T18:30:00Z') / 1000);
    const istSteps = parseStepsRecords(
      [{ time: istMidnightPlus15, sid: bandSid, value: JSON.stringify({ time: istMidnightPlus15, steps: 320 }) }],
      'Asia/Kolkata',
    );
    expect(istSteps).toEqual([{ timestamp: istMidnight, steps: 320 }]);
  });

  it('merges overlapping sleep streams without wiping overnight HRV and rejects zero sentinel fields', () => {
    const bedtime = 1765209600;
    const wake = bedtime + 7 * 3600;
    const withHrv = {
      key: 'sleep',
      time: wake,
      sid: 'xiaomi.watch.miband11',
      value: JSON.stringify({
        bedtime,
        wake_up_time: wake,
        bed_timestamp: 0,
        out_bed_timestamp: wake,
        duration: 417,
        sleep_deep_duration: 80,
        sleep_light_duration: 230,
        sleep_rem_duration: 107,
        avg_hr: 0,
        avg_hrv: 55,
        min_hrv: 0,
        max_hrv: 0,
      }),
    };
    const overlappingLongerNoHrv = {
      key: 'watch_night_sleep',
      time: wake + 30,
      sid: 'xiaomi.watch.miband11',
      value: JSON.stringify({
        bedtime: bedtime + 20,
        wake_up_time: wake + 30,
        duration: 422,
        sleep_deep_duration: 82,
        sleep_light_duration: 233,
        sleep_rem_duration: 107,
        avg_hr: 54,
      }),
    };

    const sessions = parseSleepSessions([withHrv, overlappingLongerNoHrv]);
    expect(sessions).toHaveLength(1);
    expect(sessions[0].avgHrvMs).toBe(55);
    expect(sessions[0].avgHr).toBe(54); // coalesced from overlapping stream
    expect(sessions[0].minHrvMs).toBeNull();
    expect(sessions[0].maxHrvMs).toBeNull();
    expect(sessions[0].efficiency).toBeGreaterThan(90); // bed_timestamp: 0 ignored
  });
});
