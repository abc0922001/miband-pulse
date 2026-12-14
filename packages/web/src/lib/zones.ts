import type { TrendPoint } from './types';

/** Recovery zone hex color for SVG fills & strokes. */
export function recoveryZoneHex(zone: TrendPoint['recoveryZone']): string {
  switch (zone) {
    case 'green':
      return '#10b981';
    case 'yellow':
      return '#f59e0b';
    case 'red':
      return '#f43f5e';
    default:
      return '#52525b';
  }
}

/** Recovery zone Tailwind text color class. */
export function recoveryZoneTextCls(zone: TrendPoint['recoveryZone']): string {
  switch (zone) {
    case 'green':
      return 'text-emerald-600 dark:text-emerald-400';
    case 'yellow':
      return 'text-amber-600 dark:text-amber-400';
    case 'red':
      return 'text-rose-600 dark:text-rose-400';
    default:
      return 'text-zinc-500 dark:text-zinc-400';
  }
}

/** Stress level (1–100) hex color for SVG charts & gauges. */
export function stressZoneHex(value: number): string {
  if (value < 30) return '#10b981';
  if (value < 60) return '#0ea5e9';
  if (value < 80) return '#f59e0b';
  return '#f43f5e';
}

/** Stress level (1–100) Tailwind text color class. */
export function stressZoneTextCls(value: number): string {
  if (value < 30) return 'text-emerald-600 dark:text-emerald-400';
  if (value < 60) return 'text-sky-600 dark:text-sky-400';
  if (value < 80) return 'text-amber-600 dark:text-amber-400';
  return 'text-rose-600 dark:text-rose-400';
}

/** Five-zone workout heart-rate bar colors (Warmup → Peak). */
export const HR_ZONE_BAR_CLASSES = [
  'bg-sky-400 dark:bg-sky-500',
  'bg-emerald-500 dark:bg-emerald-400',
  'bg-amber-400 dark:bg-amber-400',
  'bg-orange-500 dark:bg-orange-400',
  'bg-rose-500 dark:bg-rose-400',
] as const;

export const HR_ZONE_TEXT_CLASSES = [
  'text-sky-600 dark:text-sky-400',
  'text-emerald-600 dark:text-emerald-400',
  'text-amber-600 dark:text-amber-400',
  'text-orange-600 dark:text-orange-400',
  'text-rose-600 dark:text-rose-400',
] as const;
