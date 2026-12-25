import { DEFAULT_TIMEZONE, isValidIanaTimezone } from "@openstudy/domain";
import { useEffect, useState } from "react";
import { COMMON_IANA_TIMEZONES, getSupportedTimezoneOptions } from "../lib/deck-preset-helpers";

/** The valid IANA time zone this browser reports, or null. */
export function detectBrowserTimezone(): string | null {
  try {
    const detected = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return isValidIanaTimezone(detected) ? detected : null;
  } catch {
    return null;
  }
}

/** Why `timezone` cannot be saved, or null. */
export function timezoneInputError(timezone: string): string | null {
  return isValidIanaTimezone(timezone)
    ? null
    : `Invalid IANA timezone "${timezone}". Use a canonical zone such as "UTC" or "America/New_York".`;
}

/** Shared description for the Automatic option during first-time setup (invitation / first sign-in). */
export function formatInitialAutomaticTimezoneDescription(detectedTimezone: string | null): string {
  return detectedTimezone
    ? `Follows this device's time zone (detected: ${detectedTimezone}).`
    : "Follows this device's time zone (starting on UTC until a browser zone is available).";
}

/** Resolves and validates the timezone submitted by an initial time zone form. */
export function resolveInitialTimezoneChoice({
  automatic,
  detectedTimezone,
  timezone,
}: {
  readonly automatic: boolean;
  readonly detectedTimezone: string | null;
  readonly timezone: string;
}): { readonly timezone: string; readonly error: string | null } {
  const chosen = automatic ? (detectedTimezone ?? DEFAULT_TIMEZONE) : timezone.trim();
  return {
    timezone: chosen,
    error: automatic ? null : timezoneInputError(chosen),
  };
}

export interface PreselectedTimezoneState {
  readonly automatic: boolean;
  readonly setAutomatic: (automatic: boolean) => void;
  readonly timezone: string;
  readonly setTimezone: (timezone: string) => void;
  readonly detectedTimezone: string | null;
}

/**
 * Form state for a User's first time zone choice: Automatic is preselected and shows the detected
 * browser zone, falling back to UTC when the browser reports no valid zone. A mode or time zone
 * entered into the server-rendered form before hydration is preserved.
 */
export function usePreselectedTimezone(fieldId: string): PreselectedTimezoneState {
  const [automatic, setAutomatic] = useState(true);
  const [timezone, setTimezone] = useState(DEFAULT_TIMEZONE);
  const [detectedTimezone, setDetectedTimezone] = useState<string | null>(null);

  useEffect(() => {
    const detected = detectBrowserTimezone();
    setDetectedTimezone(detected);

    const checkedMode = document.querySelector<HTMLInputElement>(
      `input[name="${fieldId}-mode"]:checked`,
    )?.value;
    if (checkedMode === "fixed") {
      setAutomatic(false);
    }

    const field = document.getElementById(fieldId);
    const typed = field instanceof HTMLInputElement ? field.value : DEFAULT_TIMEZONE;
    setTimezone(typed === DEFAULT_TIMEZONE ? (detected ?? DEFAULT_TIMEZONE) : typed);
  }, [fieldId]);

  return { automatic, setAutomatic, timezone, setTimezone, detectedTimezone };
}

export interface TimezoneModeFieldProps {
  readonly id: string;
  readonly automatic: boolean;
  readonly onAutomaticChange: (automatic: boolean) => void;
  readonly value: string;
  readonly onChange: (timezone: string) => void;
  readonly automaticDescription: string;
  readonly fixedDescription?: string;
  readonly fixedHint?: string;
  readonly hint?: string;
  readonly disabled?: boolean;
}

export function TimezoneModeField({
  id,
  automatic,
  onAutomaticChange,
  value,
  onChange,
  automaticDescription,
  fixedDescription = "Stay on one IANA time zone and stop automatic changes.",
  fixedHint = "Used for Study Day rollover, daily limits, and weekday Easy Days scheduling.",
  hint,
  disabled,
}: TimezoneModeFieldProps) {
  return (
    <fieldset className="space-y-3" disabled={disabled}>
      <legend className="text-sm font-medium text-foreground">Time zone</legend>
      <div className="space-y-2">
        <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-input bg-background px-3 py-2.5 text-sm">
          <input
            type="radio"
            name={`${id}-mode`}
            value="automatic"
            aria-label="Automatic"
            aria-describedby={`${id}-automatic-description`}
            checked={automatic}
            disabled={disabled}
            onChange={() => onAutomaticChange(true)}
            className="mt-0.5 h-4 w-4 shrink-0"
          />
          <span className="space-y-0.5">
            <span className="block font-medium text-foreground">Automatic</span>
            <span
              id={`${id}-automatic-description`}
              className="block text-xs text-muted-foreground"
            >
              {automaticDescription}
            </span>
          </span>
        </label>

        <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-input bg-background px-3 py-2.5 text-sm">
          <input
            type="radio"
            name={`${id}-mode`}
            value="fixed"
            aria-label="Fixed time zone"
            aria-describedby={`${id}-fixed-description`}
            checked={!automatic}
            disabled={disabled}
            onChange={() => onAutomaticChange(false)}
            className="mt-0.5 h-4 w-4 shrink-0"
          />
          <span className="space-y-0.5">
            <span className="block font-medium text-foreground">Fixed time zone</span>
            <span id={`${id}-fixed-description`} className="block text-xs text-muted-foreground">
              {fixedDescription}
            </span>
          </span>
        </label>
      </div>

      {!automatic ? (
        <TimezoneField
          id={id}
          value={value}
          onChange={onChange}
          disabled={disabled}
          hint={fixedHint}
        />
      ) : null}

      {hint ? <p className="text-xs text-muted-foreground">{hint}</p> : null}
    </fieldset>
  );
}

export interface TimezoneFieldProps {
  readonly id: string;
  readonly value: string;
  readonly onChange: (timezone: string) => void;
  readonly disabled?: boolean;
  readonly hint: string;
}

export function TimezoneField({ id, value, onChange, disabled, hint }: TimezoneFieldProps) {
  // Start with deterministic list for SSR hydration parity; expand to full browser ICU list post-mount.
  const [options, setOptions] = useState<readonly string[]>(COMMON_IANA_TIMEZONES);

  useEffect(() => {
    setOptions(getSupportedTimezoneOptions());
  }, []);

  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-2">
        <label htmlFor={id} className="block text-sm font-medium text-foreground">
          Timezone (IANA)
        </label>
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            const detected = detectBrowserTimezone();
            if (detected) onChange(detected);
          }}
          className="text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          Use browser timezone
        </button>
      </div>
      <input
        id={id}
        type="text"
        list={`${id}-options`}
        required
        disabled={disabled}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder="e.g. America/New_York"
        aria-describedby={`${id}-hint`}
        className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
      />
      <datalist id={`${id}-options`}>
        {options.map((zone) => (
          <option key={zone} value={zone} />
        ))}
      </datalist>
      <p id={`${id}-hint`} className="text-xs text-muted-foreground">
        {hint}
      </p>
    </div>
  );
}
