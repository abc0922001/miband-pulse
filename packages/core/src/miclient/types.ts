export type {
  CaloriesRecord,
  HeartRateSample,
  RestingHrSample,
  SleepSession,
  SleepStage,
  SpO2Sample,
  StepsRecord,
  StressSample,
  TimeInterval,
  WorkoutHrZonesSec,
  WorkoutRecord,
} from '../domain/types.js';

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

export interface RawSportRecord {
  key: string;
  category?: string;
  time: number;
  value: string;
  sid?: string;
  zoneOffset?: number;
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
