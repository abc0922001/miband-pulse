import { Calendar, ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { copy, Lang } from '../lib/i18n';
import { RecoveryResult } from '../lib/types';

interface DatePickerPopoverProps {
  lang: Lang;
  selectedDate: string;
  todayDate: string;
  isToday: boolean;
  label: string;
  dayZones?: Record<string, RecoveryResult['zone']>;
  onSelectDate: (isoDate: string) => void;
  onGoToday: () => void;
}

const WEEKDAYS_ZH = ['日', '一', '二', '三', '四', '五', '六'];
const WEEKDAYS_EN = ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'];
const MONTHS_EN = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

function parseIsoYearMonth(iso: string): { year: number; month: number } {
  const m = /^(\d{4})-(\d{2})/.exec(iso);
  if (m) {
    return { year: Number(m[1]), month: Number(m[2]) - 1 };
  }
  const now = new Date();
  return { year: now.getFullYear(), month: now.getMonth() };
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function zoneDotClass(zone: RecoveryResult['zone'] | undefined, isSelected: boolean): string | null {
  if (zone === 'green') return isSelected ? 'bg-white' : 'bg-emerald-400';
  if (zone === 'yellow') return isSelected ? 'bg-white' : 'bg-amber-400';
  if (zone === 'red') return isSelected ? 'bg-white' : 'bg-rose-400';
  return null;
}

export function DatePickerPopover({
  lang,
  selectedDate,
  todayDate,
  isToday,
  label,
  dayZones,
  onSelectDate,
  onGoToday,
}: DatePickerPopoverProps) {
  const t = copy[lang];
  const [open, setOpen] = useState(false);
  const initialYM = parseIsoYearMonth(selectedDate || todayDate);
  const [viewYear, setViewYear] = useState(initialYM.year);
  const [viewMonth, setViewMonth] = useState(initialYM.month);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);

  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const handleToggle = () => {
    setOpen((prev) => {
      const next = !prev;
      if (next) {
        const ym = parseIsoYearMonth(selectedDate || todayDate);
        setViewYear(ym.year);
        setViewMonth(ym.month);
      }
      return next;
    });
  };

  useLayoutEffect(() => {
    if (!open) {
      setPos(null);
      return;
    }

    const updatePosition = () => {
      const trigger = triggerRef.current;
      const panel = panelRef.current;
      if (!trigger || !panel) return;

      const rect = trigger.getBoundingClientRect();
      const panelWidth = panel.offsetWidth || 280;
      const panelHeight = panel.offsetHeight || 310;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const margin = 12;

      let left = rect.left + rect.width / 2 - panelWidth / 2;
      left = Math.max(margin, Math.min(left, vw - panelWidth - margin));

      let top = rect.bottom + 8;
      if (top + panelHeight > vh - margin && rect.top - panelHeight - 8 >= margin) {
        top = rect.top - panelHeight - 8;
      } else {
        top = Math.max(margin, Math.min(top, vh - panelHeight - margin));
      }

      setPos({ top, left });
    };

    updatePosition();
    window.addEventListener('resize', updatePosition);
    window.addEventListener('scroll', updatePosition, true);
    return () => {
      window.removeEventListener('resize', updatePosition);
      window.removeEventListener('scroll', updatePosition, true);
    };
  }, [open, viewYear, viewMonth]);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (triggerRef.current?.contains(target) || panelRef.current?.contains(target)) {
        return;
      }
      setOpen(false);
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };

    const handleNativeBack = (e: Event) => {
      e.preventDefault();
      e.stopImmediatePropagation();
      setOpen(false);
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    window.addEventListener('miband-pulse:back', handleNativeBack, true);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('miband-pulse:back', handleNativeBack, true);
    };
  }, [open]);

  const todayYM = parseIsoYearMonth(todayDate);
  const effectiveTodayDate =
    todayDate ||
    (() => {
      const now = new Date();
      return `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
    })();
  const canGoNextMonth =
    viewYear < todayYM.year || (viewYear === todayYM.year && viewMonth < todayYM.month);

  const shiftMonth = (delta: number) => {
    const nextDate = new Date(viewYear, viewMonth + delta, 1);
    const ny = nextDate.getFullYear();
    const nm = nextDate.getMonth();
    if (ny > todayYM.year || (ny === todayYM.year && nm > todayYM.month)) {
      return;
    }
    setViewYear(ny);
    setViewMonth(nm);
  };

  const firstWeekday = new Date(viewYear, viewMonth, 1).getDay();
  const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate();
  const weekdays = lang === 'zh-TW' ? WEEKDAYS_ZH : WEEKDAYS_EN;
  const monthTitle =
    lang === 'zh-TW' ? `${viewYear}年${viewMonth + 1}月` : `${MONTHS_EN[viewMonth]} ${viewYear}`;

  const cells: Array<number | null> = [];
  for (let i = 0; i < firstWeekday; i++) cells.push(null);
  for (let d = 1; d <= daysInMonth; d++) cells.push(d);

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        onClick={handleToggle}
        aria-label={t.selectDate}
        aria-expanded={open}
        aria-haspopup="dialog"
        className="flex h-9 items-center gap-1.5 whitespace-nowrap rounded-full border border-zinc-200 bg-white px-3 text-sm font-semibold text-zinc-900 shadow-xs transition-colors hover:bg-zinc-100 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-100 dark:shadow-none dark:hover:bg-zinc-800"
      >
        <Calendar className="h-3.5 w-3.5 shrink-0 text-zinc-400 dark:text-zinc-500" />
        <span className="tabular-nums">{label}</span>
      </button>

      {open &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={panelRef}
            role="dialog"
            aria-label={t.selectDate}
            style={
              pos
                ? { top: `${pos.top}px`, left: `${pos.left}px`, visibility: 'visible' }
                : { top: '0px', left: '0px', visibility: 'hidden' }
            }
            className="fixed z-50 w-[min(280px,calc(100vw-24px))] rounded-2xl border border-zinc-200 bg-white p-3.5 shadow-xl dark:border-white/10 dark:bg-zinc-900 dark:shadow-2xl"
          >
            {/* Month navigation */}
            <div className="mb-2.5 flex items-center justify-between">
              <button
                type="button"
                aria-label={lang === 'zh-TW' ? '上個月' : 'Previous month'}
                onClick={() => shiftMonth(-1)}
                className="flex h-8 w-8 items-center justify-center rounded-full text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                <ChevronLeft className="h-4 w-4" />
              </button>
              <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                {monthTitle}
              </span>
              <button
                type="button"
                aria-label={lang === 'zh-TW' ? '下個月' : 'Next month'}
                disabled={!canGoNextMonth}
                onClick={() => shiftMonth(1)}
                className="flex h-8 w-8 items-center justify-center rounded-full text-zinc-600 hover:bg-zinc-100 disabled:opacity-30 dark:text-zinc-300 dark:hover:bg-zinc-800"
              >
                <ChevronRight className="h-4 w-4" />
              </button>
            </div>

            {/* Weekday labels */}
            <div className="mb-1 grid grid-cols-7 text-center">
              {weekdays.map((wd) => (
                <div
                  key={wd}
                  className="py-1 text-[11px] font-medium text-zinc-500 dark:text-zinc-400"
                >
                  {wd}
                </div>
              ))}
            </div>

            {/* Day grid */}
            <div className="grid grid-cols-7 gap-0.5">
              {cells.map((day, idx) => {
                if (day === null) {
                  return <div key={`blank-${idx}`} className="h-9" />;
                }
                const iso = `${viewYear}-${pad2(viewMonth + 1)}-${pad2(day)}`;
                const isFuture = iso > effectiveTodayDate;
                const isSelected = iso === selectedDate;
                const isCurrentToday = iso === effectiveTodayDate;
                const dotClass = zoneDotClass(dayZones?.[iso], isSelected);

                return (
                  <button
                    key={iso}
                    type="button"
                    disabled={isFuture}
                    onClick={() => {
                      onSelectDate(iso);
                      setOpen(false);
                    }}
                    className={`relative flex h-9 flex-col items-center justify-center rounded-xl text-xs font-medium tabular-nums transition-colors ${
                      isSelected
                        ? 'bg-emerald-500 font-semibold text-white'
                        : isCurrentToday
                          ? 'ring-1 ring-emerald-500/60 text-emerald-700 hover:bg-emerald-50 dark:text-emerald-300 dark:hover:bg-emerald-500/10'
                          : 'text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-zinc-800'
                    } disabled:cursor-not-allowed disabled:opacity-25 disabled:hover:bg-transparent dark:disabled:hover:bg-transparent`}
                  >
                    <span className="leading-none">{day}</span>
                    {dotClass ? (
                      <span className={`mt-1 h-1 w-1 rounded-full ${dotClass}`} />
                    ) : (
                      <span className="mt-1 h-1 w-1" />
                    )}
                  </button>
                );
              })}
            </div>

            {/* Footer: Back to Today */}
            <div className="mt-2.5 border-t border-zinc-200/80 pt-2.5 dark:border-white/10">
              <button
                type="button"
                disabled={isToday}
                onClick={() => {
                  onGoToday();
                  setOpen(false);
                }}
                className="w-full rounded-xl bg-zinc-100 py-1.5 text-xs font-semibold text-emerald-600 transition-colors hover:bg-emerald-500/10 disabled:opacity-40 dark:bg-zinc-800/80 dark:text-emerald-400 dark:hover:bg-emerald-500/15"
              >
                {t.backToToday}
              </button>
            </div>
          </div>,
          document.body,
        )}
    </>
  );
}
