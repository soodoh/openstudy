export function AutomaticTimezoneNotice({
  notice,
  onDismiss,
  className = "mb-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card px-4 py-3 text-sm text-card-foreground shadow-xs",
}: {
  readonly notice: string | null;
  readonly onDismiss: () => void;
  readonly className?: string;
}) {
  if (!notice) return null;
  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="automatic-timezone-notice"
      className={className}
    >
      <span>{notice}</span>
      <button
        type="button"
        onClick={onDismiss}
        className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-md px-3 py-1 text-xs font-medium opacity-80 hover:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      >
        Dismiss
      </button>
    </div>
  );
}
