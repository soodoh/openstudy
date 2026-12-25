import { DEFAULT_TIMEZONE, isValidIanaTimezone } from "@openstudy/domain";
import { useEffect, useState } from "react";
import { COMMON_IANA_TIMEZONES, getSupportedTimezoneOptions } from "../lib/deck-preset-helpers";

/** The valid IANA time zone this browser reports, or null. */
function detectBrowserTimezone(): string | null {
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

/**
 * Form state for a User's first time zone choice, preselected from this browser. It starts on UTC,
 * which the server also renders, and stays there when the browser reports no valid time zone. A
 * time zone typed into the server-rendered field `fieldId` before hydration is kept.
 */
export function usePreselectedTimezone(fieldId: string) {
  const [timezone, setTimezone] = useState(DEFAULT_TIMEZONE);
  useEffect(() => {
    const field = document.getElementById(fieldId);
    const typed = field instanceof HTMLInputElement ? field.value : DEFAULT_TIMEZONE;
    setTimezone(typed === DEFAULT_TIMEZONE ? (detectBrowserTimezone() ?? DEFAULT_TIMEZONE) : typed);
  }, [fieldId]);
  return [timezone, setTimezone] as const;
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
