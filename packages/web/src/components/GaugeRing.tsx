interface GaugeRingProps {
  value: number | null;
  max?: number;
  label: string;
  sublabel?: string;
  color: string;
}

export function GaugeRing({ value, max = 100, label, sublabel, color }: GaugeRingProps) {
  const viewSize = 120;
  const stroke = 9;
  const radius = (viewSize - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const hasValue = value != null && Number.isFinite(value);
  const pct = !hasValue ? 0 : Math.max(0, Math.min(1, value / max));
  const offset = circumference * (1 - pct);

  return (
    <div className="flex flex-col items-center gap-1.5">
      <div className="relative flex aspect-square w-full max-w-[106px] items-center justify-center sm:max-w-[116px] md:max-w-[132px]">
        <svg viewBox={`0 0 ${viewSize} ${viewSize}`} className="h-full w-full -rotate-90">
          <circle
            cx={viewSize / 2}
            cy={viewSize / 2}
            r={radius}
            fill="none"
            stroke="var(--gauge-track)"
            strokeWidth={stroke}
          />
          {pct > 0 && (
            <circle
              cx={viewSize / 2}
              cy={viewSize / 2}
              r={radius}
              fill="none"
              stroke={color}
              strokeWidth={stroke}
              strokeLinecap="round"
              strokeDasharray={circumference}
              strokeDashoffset={offset}
              style={{ transition: 'stroke-dashoffset 600ms cubic-bezier(0.22, 1, 0.36, 1)' }}
            />
          )}
        </svg>
        <div className="absolute inset-0 flex flex-col items-center justify-center text-center">
          <span className="tabular-nums text-xl font-bold tracking-tight text-zinc-900 dark:text-zinc-50 sm:text-2xl md:text-[26px]">
            {!hasValue ? '—' : `${Math.round(value)}%`}
          </span>
          {sublabel && (
            <span className="tabular-nums text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
              {sublabel}
            </span>
          )}
        </div>
      </div>
      <span className="text-xs font-medium tracking-wide text-zinc-700 dark:text-zinc-300 md:text-[13px]">
        {label}
      </span>
    </div>
  );
}
