import type { CollectionPreferences, StudyDay } from "@openstudy/domain";
import { type FormEvent, useEffect, useState } from "react";
import { Button } from "./button";
import { TimezoneField, timezoneInputError } from "./timezone-field";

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

  useEffect(() => {
    setTimezone(preferences.timezone);
    setDayRolloverHour(String(preferences.dayRolloverHour));
  }, [preferences]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLocalError(null);

    const trimmedTimezone = timezone.trim();
    const timezoneError = timezoneInputError(trimmedTimezone);
    if (timezoneError) {
      setLocalError(timezoneError);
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
          <TimezoneField
            id="study-day-timezone"
            value={timezone}
            onChange={(next) => {
              setTimezone(next);
              setLocalError(null);
            }}
            disabled={busy}
            hint="Used for Study Day rollover, daily limits, and weekday Easy Days scheduling."
          />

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
