import type { CleanupPreferences } from "@openstudy/domain";
import { type FormEvent, useEffect, useState } from "react";
import { Button } from "./button";

export interface CleanupSettingsCardProps {
  readonly preferences: CleanupPreferences;
  readonly timezone: string;
  readonly busy?: boolean;
  readonly statusMessage?: string | null;
  readonly errorMessage?: string | null;
  readonly onSave: (next: CleanupPreferences) => Promise<void> | void;
}

const HOUR_OPTIONS = Array.from({ length: 24 }, (_, hour) => ({
  value: hour,
  label: `${String(hour).padStart(2, "0")}:00${hour === 0 ? " (Midnight)" : ""}`,
}));

export function CleanupSettingsCard({
  preferences,
  timezone,
  busy = false,
  statusMessage = null,
  errorMessage = null,
  onSave,
}: CleanupSettingsCardProps) {
  const [trashRetentionDays, setTrashRetentionDays] = useState(
    String(preferences.trashRetentionDays),
  );
  const [unusedMediaCleanupEnabled, setUnusedMediaCleanupEnabled] = useState(
    preferences.unusedMediaCleanupEnabled,
  );
  const [unusedMediaCleanupHour, setUnusedMediaCleanupHour] = useState(
    String(preferences.unusedMediaCleanupHour),
  );
  const [unusedMediaGraceHours, setUnusedMediaGraceHours] = useState(
    String(preferences.unusedMediaGraceHours),
  );
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    setTrashRetentionDays(String(preferences.trashRetentionDays));
    setUnusedMediaCleanupEnabled(preferences.unusedMediaCleanupEnabled);
    setUnusedMediaCleanupHour(String(preferences.unusedMediaCleanupHour));
    setUnusedMediaGraceHours(String(preferences.unusedMediaGraceHours));
  }, [
    preferences.trashRetentionDays,
    preferences.unusedMediaCleanupEnabled,
    preferences.unusedMediaCleanupHour,
    preferences.unusedMediaGraceHours,
  ]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLocalError(null);

    const parsedRetention = Number.parseInt(trashRetentionDays, 10);
    if (!Number.isInteger(parsedRetention) || parsedRetention < 1 || parsedRetention > 3650) {
      setLocalError("Trash retention must be a whole number between 1 and 3650 days.");
      return;
    }

    const parsedHour = Number.parseInt(unusedMediaCleanupHour, 10);
    if (!Number.isInteger(parsedHour) || parsedHour < 0 || parsedHour > 23) {
      setLocalError("Daily unused Media Asset cleanup hour must be between 00:00 and 23:00.");
      return;
    }

    const parsedGrace = Number.parseInt(unusedMediaGraceHours, 10);
    if (!Number.isInteger(parsedGrace) || parsedGrace < 1 || parsedGrace > 720) {
      setLocalError("Upload grace window must be a whole number between 1 and 720 hours.");
      return;
    }

    await onSave({
      trashRetentionDays: parsedRetention,
      unusedMediaCleanupEnabled,
      unusedMediaCleanupHour: parsedHour,
      unusedMediaGraceHours: parsedGrace,
    });
  }

  const displayedError = localError ?? errorMessage;

  return (
    <section
      aria-labelledby="cleanup-settings-heading"
      className="space-y-4 rounded-xl border border-border bg-card p-6"
    >
      <div className="space-y-1">
        <h2 id="cleanup-settings-heading" className="text-base font-semibold text-card-foreground">
          Trash &amp; Media Cleanup
        </h2>
        <p className="text-sm text-muted-foreground">
          Configure automatic permanent Trash purge and daily unused Media Asset cleanup. Historical
          Reviews are never deleted, and Media Assets referenced by active or trashed Notes and Note
          Types are always protected.
        </p>
      </div>

      <form onSubmit={handleSubmit} className="space-y-5">
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label
              htmlFor="cleanup-trash-retention-days"
              className="block text-sm font-medium text-foreground"
            >
              Trash auto-purge retention (days)
            </label>
            <input
              id="cleanup-trash-retention-days"
              type="number"
              min={1}
              max={3650}
              step={1}
              required
              disabled={busy}
              value={trashRetentionDays}
              onChange={(event) => setTrashRetentionDays(event.target.value)}
              className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <p className="text-xs text-muted-foreground">
              Default: 30 days. Trashed Notes, Decks, Cards, and Orphaned Cards purge automatically
              after this window.
            </p>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="cleanup-media-grace-hours"
              className="block text-sm font-medium text-foreground"
            >
              Unused Media Asset upload grace window (hours)
            </label>
            <input
              id="cleanup-media-grace-hours"
              type="number"
              min={1}
              max={720}
              step={1}
              required
              disabled={busy}
              value={unusedMediaGraceHours}
              onChange={(event) => setUnusedMediaGraceHours(event.target.value)}
              className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <p className="text-xs text-muted-foreground">
              Default: 24 hours. Newly uploaded unreferenced files are protected during this grace
              period.
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2 sm:items-start">
          <div className="flex items-start gap-3 pt-1">
            <input
              id="cleanup-media-enabled"
              type="checkbox"
              disabled={busy}
              checked={unusedMediaCleanupEnabled}
              onChange={(event) => setUnusedMediaCleanupEnabled(event.target.checked)}
              className="mt-1 h-4 w-4 rounded border-input accent-primary"
            />
            <label htmlFor="cleanup-media-enabled" className="space-y-0.5 text-sm">
              <span className="block font-medium text-foreground">
                Enable daily unused Media Asset cleanup
              </span>
              <span className="block text-xs text-muted-foreground">
                Automatically removes published Media Assets unreferenced by active Notes, trashed
                Notes, or Note Types.
              </span>
            </label>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="cleanup-media-hour"
              className="block text-sm font-medium text-foreground"
            >
              Daily unused Media Asset cleanup hour ({timezone})
            </label>
            <select
              id="cleanup-media-hour"
              disabled={busy || !unusedMediaCleanupEnabled}
              value={unusedMediaCleanupHour}
              onChange={(event) => setUnusedMediaCleanupHour(event.target.value)}
              className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
            >
              {HOUR_OPTIONS.map((opt) => (
                <option key={opt.value} value={String(opt.value)}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>

        {statusMessage ? (
          <div
            role="status"
            aria-live="polite"
            data-testid="cleanup-settings-status"
            className="rounded-lg border border-border bg-muted/50 px-3.5 py-2.5 text-sm text-foreground"
          >
            {statusMessage}
          </div>
        ) : null}

        {displayedError ? (
          <div
            role="alert"
            data-testid="cleanup-settings-error"
            className="rounded-lg border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive-text"
          >
            {displayedError}
          </div>
        ) : null}

        <div className="flex justify-end">
          <Button type="submit" disabled={busy} className="min-h-11">
            Save cleanup settings
          </Button>
        </div>
      </form>
    </section>
  );
}
