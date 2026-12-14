interface DayRangeToggleProps {
  days: number;
  onChangeDays: (days: number) => void;
  options?: readonly number[];
}

export function DayRangeToggle({
  days,
  onChangeDays,
  options = [7, 30, 60],
}: DayRangeToggleProps) {
  return (
    <div className="flex gap-1 rounded-xl border border-zinc-200 bg-white p-1 shadow-xs dark:border-white/8 dark:bg-zinc-900 dark:shadow-none">
      {options.map((d) => (
        <button
          key={d}
          type="button"
          aria-pressed={days === d}
          onClick={() => onChangeDays(d)}
          className={`rounded-lg px-2.5 py-1 text-xs font-medium transition ${
            days === d
              ? 'bg-zinc-900 text-white dark:bg-zinc-800 dark:text-zinc-50'
              : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-200'
          }`}
        >
          {d}D
        </button>
      ))}
    </div>
  );
}
