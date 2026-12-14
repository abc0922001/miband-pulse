import { Bike, Dumbbell, Flame, Footprints } from 'lucide-react';
import { formatUtcOffsetShort } from '../../lib/format';
import { copy, type Lang } from '../../lib/i18n';

export type SportFilterKey = 'all' | 'run' | 'ride' | 'walk' | 'other';

const SPORT_NAME_KEY_MAP: Record<string, keyof (typeof copy)['en']> = {
  outdoor_running: 'sportOutdoorRunning',
  running: 'sportOutdoorRunning',
  indoor_running: 'sportIndoorRunning',
  treadmill: 'sportIndoorRunning',
  outdoor_walking: 'sportOutdoorWalking',
  walking: 'sportOutdoorWalking',
  indoor_walking: 'sportIndoorWalking',
  outdoor_riding: 'sportOutdoorRiding',
  cycling: 'sportOutdoorRiding',
  riding: 'sportOutdoorRiding',
  indoor_riding: 'sportIndoorRiding',
  spinning: 'sportIndoorRiding',
  pool_swimming: 'sportPoolSwimming',
  swimming: 'sportPoolSwimming',
  free_training: 'sportFreeTraining',
  strength_training: 'sportFreeTraining',
  hiking: 'sportHiking',
  mountaineering: 'sportHiking',
  badminton: 'sportBadminton',
  yoga: 'sportYoga',
  elliptical: 'sportElliptical',
  rowing: 'sportRowing',
};

export function localizeSportName(sportKey: string, category: string, lang: Lang): string {
  const t = copy[lang];
  const keyProp = SPORT_NAME_KEY_MAP[sportKey.toLowerCase()];
  if (keyProp) return t[keyProp];
  const catProp = SPORT_NAME_KEY_MAP[category.toLowerCase()];
  if (catProp) return t[catProp];
  return sportKey
    .replace(/[_-]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase());
}

export function sportVisual(sportKey: string, category: string) {
  const s = `${sportKey} ${category}`.toLowerCase();
  if (s.includes('riding') || s.includes('cycl')) {
    return { Icon: Bike, badgeCls: 'bg-cyan-500/15 text-cyan-600 dark:text-cyan-400' };
  }
  if (s.includes('run')) {
    return { Icon: Flame, badgeCls: 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400' };
  }
  if (s.includes('walk') || s.includes('hik')) {
    return { Icon: Footprints, badgeCls: 'bg-amber-500/15 text-amber-600 dark:text-amber-400' };
  }
  return { Icon: Dumbbell, badgeCls: 'bg-indigo-500/15 text-indigo-600 dark:text-indigo-400' };
}

export function formatDurationSec(sec: number): string {
  const safe = Number.isFinite(sec) ? Math.max(0, sec) : 0;
  const totalMin = Math.round(safe / 60);
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  if (h > 0) return `${h}h ${m}m`;
  return `${totalMin}m`;
}

export function formatZoneSec(sec: number): string {
  if (!Number.isFinite(sec) || sec <= 0) return '0m';
  if (sec < 60) return '<1m';
  return `${Math.round(sec / 60)}m`;
}

export function formatPace(secPerKm: number): string {
  const total = Math.max(0, Math.round(secPerKm));
  const min = Math.floor(total / 60);
  const sec = total % 60;
  return `${min}'${String(sec).padStart(2, '0')}"`;
}

export function formatWorkoutTime(
  startTime: number,
  compact?: boolean,
  tzOffsetMin?: number | null,
): { timeText: string; tzTag: string | null } {
  if (
    typeof tzOffsetMin === 'number' &&
    Number.isFinite(tzOffsetMin) &&
    tzOffsetMin >= -720 &&
    tzOffsetMin <= 840
  ) {
    const shifted = new Date((startTime + tzOffsetMin * 60) * 1000);
    const hh = String(shifted.getUTCHours()).padStart(2, '0');
    const mm = String(shifted.getUTCMinutes()).padStart(2, '0');
    const mon = String(shifted.getUTCMonth() + 1).padStart(2, '0');
    const day = String(shifted.getUTCDate()).padStart(2, '0');
    const localOffsetMin = -new Date(startTime * 1000).getTimezoneOffset();
    const tzTag =
      Math.round(tzOffsetMin) !== localOffsetMin ? formatUtcOffsetShort(tzOffsetMin) : null;
    return {
      timeText: compact ? `${hh}:${mm}` : `${mon}/${day} ${hh}:${mm}`,
      tzTag,
    };
  }
  const d = new Date(startTime * 1000);
  const hh = String(d.getHours()).padStart(2, '0');
  const mm = String(d.getMinutes()).padStart(2, '0');
  if (compact) return { timeText: `${hh}:${mm}`, tzTag: null };
  const mon = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return { timeText: `${mon}/${day} ${hh}:${mm}`, tzTag: null };
}

export function classifySportGroup(
  sportKey: string,
  category: string,
): Exclude<SportFilterKey, 'all'> {
  const s = `${sportKey} ${category}`.toLowerCase();
  if (s.includes('run')) return 'run';
  if (s.includes('rid') || s.includes('cycl') || s.includes('spin')) return 'ride';
  if (s.includes('walk') || s.includes('hik') || s.includes('mount')) return 'walk';
  return 'other';
}
