import type { CollectionPreferences, StudyDay } from "@openstudy/domain";
import { decideAutomaticTimezoneChange } from "@openstudy/scheduler";
import { type FormEvent, useEffect, useState } from "react";
import { Button } from "./button";
import { detectBrowserTimezone, TimezoneModeField, timezoneInputError } from "./timezone-field";

interface AutomaticTimezonePreview {
  readonly timezone: string;
  /** Present when the detected device zone is waiting for its Study Day to catch up. */
  readonly waitingFor?: string;
}

function resolveAutomaticTimezonePreview({
  currentTimezone,
  detectedTimezone,
  dayRolloverHour,
  now,
}: {
  readonly currentTimezone: string;
  readonly detectedTimezone: string | null;
  readonly dayRolloverHour: number;
  readonly now?: number;
}): AutomaticTimezonePreview {
  const decision = decideAutomaticTimezoneChange(
    now ?? Date.now(),
    { timezone: currentTimezone, dayRolloverHour },
    detectedTimezone,
  );
  switch (decision.status) {
    case "apply":
      return { timezone: decision.timezone };
    case "wait":
      return { timezone: currentTimezone, waitingFor: decision.timezone };
    case "unchanged":
    case "invalid":
      return { timezone: currentTimezone };
    default: {
      const exhaustive: never = decision;
      throw new Error(`Unhandled automatic timezone decision: ${String(exhaustive)}`);
    }
  }
}

export interface StudyDaySettingsCardProps {
  readonly preferences: CollectionPreferences;
  readonly currentStudyDay?: StudyDay;
  readonly now?: number;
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
  now,
  busy = false,
  statusMessage = null,
  errorMessage = null,
  onSave,
}: StudyDaySettingsCardProps) {
  const [automatic, setAutomatic] = useState(preferences.timezoneAutomatic);
  const [timezone, setTimezone] = useState(preferences.timezone);
  const [dayRolloverHour, setDayRolloverHour] = useState(String(preferences.dayRolloverHour));
  const [detectedTimezone, setDetectedTimezone] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    setAutomatic(preferences.timezoneAutomatic);
    setTimezone(preferences.timezone);
    setDayRolloverHour(String(preferences.dayRolloverHour));
  }, [preferences.timezone, preferences.timezoneAutomatic, preferences.dayRolloverHour]);

  useEffect(() => {
    const refreshDetected = () => {
      setDetectedTimezone(detectBrowserTimezone());
    };
    const handleVisibilityChange = () => {
      if (document.visibilityState === "visible") {
        refreshDetected();
      }
    };
    refreshDetected();
    if (typeof window === "undefined" || typeof document === "undefined") return;
    document.addEventListener("visibilitychange", handleVisibilityChange);
    window.addEventListener("focus", refreshDetected);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
      window.removeEventListener("focus", refreshDetected);
    };
  }, []);

  const parsedHourPreview = Number.parseInt(dayRolloverHour, 10);
  const rolloverHourForPreview =
    Number.isInteger(parsedHourPreview) && parsedHourPreview >= 0 && parsedHourPreview <= 23
      ? parsedHourPreview
      : preferences.dayRolloverHour;

  const previewFor = (detected: string | null, rolloverHour: number): AutomaticTimezonePreview =>
    resolveAutomaticTimezonePreview({
      currentTimezone: preferences.timezone,
      detectedTimezone: detected,
      dayRolloverHour: rolloverHour,
      now,
    });

  const automaticPreview = previewFor(detectedTimezone, rolloverHourForPreview);

  const automaticDescription = preferences.timezoneAutomatic
    ? automaticPreview.waitingFor
      ? `Follows your device's time zone. Zone in use: ${preferences.timezone} (waiting for ${automaticPreview.waitingFor} to catch up).`
      : `Follows your device's time zone. Zone in use: ${preferences.timezone}.`
    : automaticPreview.waitingFor
      ? `Follows your device's time zone. Zone in use: ${preferences.timezone} (will switch to ${automaticPreview.waitingFor} once its Study Day catches up).`
      : automaticPreview.timezone !== preferences.timezone
        ? `Follows your device's time zone. Will switch from ${preferences.timezone} to ${automaticPreview.timezone}.`
        : `Follows your device's time zone. Zone in use: ${preferences.timezone}.`;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLocalError(null);

    const parsedHour = Number.parseInt(dayRolloverHour, 10);
    if (!Number.isInteger(parsedHour) || parsedHour < 0 || parsedHour > 23) {
      setLocalError("Study Day rollover hour must be between 00:00 and 23:00.");
      return;
    }

    if (automatic) {
      const freshDetected = detectBrowserTimezone();
      setDetectedTimezone(freshDetected);
      const freshPreview = previewFor(freshDetected, parsedHour);
      const nextTimezone = preferences.timezoneAutomatic
        ? preferences.timezone
        : freshPreview.timezone;
      await onSave({
        timezone: nextTimezone,
        timezoneAutomatic: true,
        dayRolloverHour: parsedHour,
      });
      return;
    }

    const trimmedTimezone = timezone.trim();
    const timezoneError = timezoneInputError(trimmedTimezone);
    if (timezoneError) {
      setLocalError(timezoneError);
      return;
    }

    await onSave({
      timezone: trimmedTimezone,
      timezoneAutomatic: false,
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
          <TimezoneModeField
            id="study-day-timezone"
            automatic={automatic}
            onAutomaticChange={(nextAutomatic) => {
              setAutomatic(nextAutomatic);
              setLocalError(null);
            }}
            value={timezone}
            onChange={(next) => {
              setTimezone(next);
              setLocalError(null);
            }}
            automaticDescription={automaticDescription}
            hint="Automatic updates when you open or return to the app, never during a study session, and never moves your Study Day backwards. Privacy-focused browsers that always report UTC need a fixed time zone."
            disabled={busy}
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
