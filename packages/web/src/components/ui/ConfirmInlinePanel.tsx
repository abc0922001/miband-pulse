interface ConfirmInlinePanelProps {
  message: string;
  confirmLabel: string;
  cancelLabel: string;
  busy?: boolean;
  tone?: 'danger' | 'warning';
  onConfirm: () => void;
  onCancel: () => void;
}

export function ConfirmInlinePanel({
  message,
  confirmLabel,
  cancelLabel,
  busy = false,
  tone = 'danger',
  onConfirm,
  onCancel,
}: ConfirmInlinePanelProps) {
  const isDanger = tone === 'danger';
  return (
    <div
      className={`mt-3 rounded-xl border p-3 text-xs ${
        isDanger
          ? 'border-rose-500/30 bg-rose-500/5 text-rose-700 dark:text-rose-200'
          : 'border-amber-500/30 bg-amber-500/5 text-amber-800 dark:text-amber-200'
      }`}
    >
      <p className="leading-relaxed">{message}</p>
      <div className="mt-2.5 flex items-center justify-end gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={onCancel}
          className="rounded-lg border border-zinc-300 bg-white px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50 dark:border-white/10 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800"
        >
          {cancelLabel}
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={onConfirm}
          className={`rounded-lg px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-50 ${
            isDanger
              ? 'bg-rose-600 hover:bg-rose-500'
              : 'bg-amber-600 hover:bg-amber-500'
          }`}
        >
          {confirmLabel}
        </button>
      </div>
    </div>
  );
}
