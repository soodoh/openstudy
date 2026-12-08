import { type CollectionPreferences, isValidIanaTimezone, type StudyDay } from "@openstudy/domain";
import { type FormEvent, useEffect, useState } from "react";
import { COMMON_IANA_TIMEZONES, getSupportedTimezoneOptions } from "../lib/deck-preset-helpers";
import { Button } from "./button";

export interface StudyDaySettingsCardProps {
  readonly preferences: CollectionPreferences;
  readonly currentStudyDay?: StudyDay;
  readonly busy?: boolean;
  readonly statusMessage?: string | null;
  readonly errorMessage?: string | null;
  readonly onSave: (next: CollectionPreferences) => Promise<void> | void;
}

const ROLLOVER_HOUR_OPTIONS = Array.from({ length: 24 }, (_, hour) => ({
  value: hour,
  label: `${String(hour).padStart(2, "0")}:00${hour === 0 ? " (Midnight)" : hour === 4 ? " (Default)" : ""}`,
}));

export function StudyDaySettingsCard({
  preferences,
  currentStudyDay,
  busy = false,
  statusMessage = null,
  errorMessage = null,
  onSave,
}: StudyDaySettingsCardProps) {
  const [timezone, setTimezone] = useState(preferences.timezone);
  const [dayRolloverHour, setDayRolloverHour] = useState(String(preferences.dayRolloverHour));
  const [localError, setLocalError] = useState<string | null>(null);
  // Start with deterministic list for SSR hydration parity; expand to full browser ICU list post-mount.
  const [timezoneOptions, setTimezoneOptions] = useState<readonly string[]>(COMMON_IANA_TIMEZONES);

  useEffect(() => {
    setTimezoneOptions(getSupportedTimezoneOptions());
  }, []);

  useEffect(() => {
    setTimezone(preferences.timezone);
    setDayRolloverHour(String(preferences.dayRolloverHour));
  }, [preferences]);

  function handleDetectBrowserTimezone() {
    try {
      const detected = Intl.DateTimeFormat().resolvedOptions().timeZone;
      if (detected && isValidIanaTimezone(detected)) {
        setTimezone(detected);
        setLocalError(null);
      }
    } catch {
      // Ignore unsupported environments
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLocalError(null);

    const trimmedTimezone = timezone.trim();
    if (!isValidIanaTimezone(trimmedTimezone)) {
      setLocalError(
        `Invalid IANA timezone "${trimmedTimezone}". Use a canonical zone such as "UTC" or "America/New_York".`,
      );
      return;
    }

    const parsedHour = Number.parseInt(dayRolloverHour, 10);
    if (!Number.isInteger(parsedHour) || parsedHour < 0 || parsedHour > 23) {
      setLocalError("Study Day rollover hour must be between 00:00 and 23:00.");
      return;
    }

    await onSave({
      timezone: trimmedTimezone,
      dayRolloverHour: parsedHour,
    });
  }

  const displayedError = localError ?? errorMessage;

  return (
    <section
      aria-labelledby="study-day-settings-heading"
      className="space-y-4 rounded-xl border border-border bg-card p-6"
    >
      <div className="space-y-1">
        <h2
          id="study-day-settings-heading"
          className="text-base font-semibold text-card-foreground"
        >
          Study Day &amp; Rollover
        </h2>
        <p className="text-sm text-muted-foreground">
          Control the timezone and daily rollover hour that define your Study Day boundary, daily
          limits reset, and weekday Easy Days alignment.
          {currentStudyDay ? (
            <>
              {" "}
              Current Study Day:{" "}
              <span
                data-testid="settings-current-study-day"
                className="font-mono font-medium text-foreground"
              >
                {currentStudyDay}
              </span>
              .
            </>
          ) : null}
        </p>
      </div>

      <form onSubmit={handleSubmit} className="space-y-5">
        <div className="grid grid-cols-1 gap-5 sm:grid-cols-2">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="study-day-timezone"
                className="block text-sm font-medium text-foreground"
              >
                Timezone (IANA)
              </label>
              <button
                type="button"
                disabled={busy}
                onClick={handleDetectBrowserTimezone}
                className="text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              >
                Use browser timezone
              </button>
            </div>
            <input
              id="study-day-timezone"
              type="text"
              list="openstudy-iana-timezones"
              required
              disabled={busy}
              value={timezone}
              onChange={(event) => setTimezone(event.target.value)}
              placeholder="e.g. America/New_York"
              className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
            <datalist id="openstudy-iana-timezones">
              {timezoneOptions.map((zone) => (
                <option key={zone} value={zone} />
              ))}
            </datalist>
            <p className="text-xs text-muted-foreground">
              Used for Study Day rollover, daily limits, and weekday Easy Days scheduling.
            </p>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="study-day-rollover-hour"
              className="block text-sm font-medium text-foreground"
            >
              Next Study Day starts at
            </label>
            <select
              id="study-day-rollover-hour"
              disabled={busy}
              value={dayRolloverHour}
              onChange={(event) => setDayRolloverHour(event.target.value)}
              className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {ROLLOVER_HOUR_OPTIONS.map((opt) => (
                <option key={opt.value} value={String(opt.value)}>
                  {opt.label}
                </option>
              ))}
            </select>
            <p className="text-xs text-muted-foreground">
              Default: 04:00. Reviews before this hour still count toward the previous Study Day.
            </p>
          </div>
        </div>

        {statusMessage ? (
          <div
            role="status"
            aria-live="polite"
            data-testid="study-day-settings-status"
            className="rounded-lg border border-border bg-muted/50 px-3.5 py-2.5 text-sm text-foreground"
          >
            {statusMessage}
          </div>
        ) : null}

        {displayedError ? (
          <div
            role="alert"
            data-testid="study-day-settings-error"
            className="rounded-lg border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive-text"
          >
            {displayedError}
          </div>
        ) : null}

        <div className="flex justify-end">
          <Button type="submit" disabled={busy} className="min-h-11">
            Save Study Day settings
          </Button>
        </div>
      </form>
    </section>
  );
}
