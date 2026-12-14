import type { ReactNode } from 'react';

export const CARD_SURFACE_CLS =
  'rounded-2xl border border-zinc-200/90 bg-white p-4 shadow-xs dark:border-white/8 dark:bg-zinc-900/70 dark:shadow-none md:p-5';

interface CardProps {
  children: ReactNode;
  className?: string;
}

export function Card({ children, className }: CardProps) {
  return <div className={className ? `${CARD_SURFACE_CLS} ${className}` : CARD_SURFACE_CLS}>{children}</div>;
}
