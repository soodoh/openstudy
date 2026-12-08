import type { StudyPreferences, StudyPreferencesPatch } from "@openstudy/domain";
import { useId } from "react";
import { cn } from "../lib/utils";

export interface StudyPreferencesSettingsCardProps {
  readonly preferences: StudyPreferences;
  readonly busy?: boolean;
  readonly statusMessage?: string | null;
  readonly errorMessage?: string | null;
  readonly onChange: (patch: StudyPreferencesPatch) => Promise<void> | void;
}

interface PreferenceRowConfig {
  readonly key: keyof StudyPreferences;
  readonly label: string;
  readonly description: string;
  readonly testId: string;
}

const STUDY_PREFERENCE_ROWS: readonly PreferenceRowConfig[] = [
  {
    key: "showRemainingCounts",
    label: "Show remaining counts",
    description:
      "Display remaining New / Learn / Due Card counts in the Active Review header during study.",
    testId: "study-pref-show-remaining-counts",
  },
  {
    key: "showNextIntervals",
    label: "Show next intervals on rating buttons",
    description:
      "Preview the scheduled next interval below Again, Hard, Good, and Easy after revealing an answer.",
    testId: "study-pref-show-next-intervals",
  },
  {
    key: "showReviewTimer",
    label: "Show elapsed review timer",
    description:
      "Display an elapsed timer for the active Card in Active Review. Does not change your Deck Preset maxAnswerSeconds duration cap.",
    testId: "study-pref-show-review-timer",
  },
  {
    key: "swipeGesturesEnabled",
    label: "Enable post-reveal swipe gestures",
    description:
      "Allow horizontal swiping on the Card stage after revealing an answer (Swipe Left = Again, Swipe Right = Good). Tap buttons stay available, and swiping is suppressed before reveal or during Image Occlusion pan/zoom.",
    testId: "study-pref-swipe-gestures",
  },
  {
    key: "wakeLockEnabled",
    label: "Keep screen awake during study (Screen Wake Lock)",
    description:
      "Keep your device screen awake while actively studying when supported by your browser. Releases automatically when leaving study or hiding the tab.",
    testId: "study-pref-wake-lock",
  },
];

export function StudyPreferencesSettingsCard({
  preferences,
  busy = false,
  statusMessage = null,
  errorMessage = null,
  onChange,
}: StudyPreferencesSettingsCardProps) {
  const baseId = useId();

  return (
    <section
      aria-labelledby="study-preferences-heading"
      data-testid="study-preferences-settings-card"
      className="space-y-4 rounded-xl border border-border bg-card p-6"
    >
      <div className="space-y-1">
        <h2 id="study-preferences-heading" className="text-base font-semibold text-card-foreground">
          Study Display &amp; Mobile Ergonomics
        </h2>
        <p className="text-sm text-muted-foreground">
          Customize what appears during Active Review and configure touch-friendly study ergonomics.
          Changes save to your Collection and take effect immediately.
        </p>
      </div>

      <div className="divide-y divide-border">
        {STUDY_PREFERENCE_ROWS.map((row) => {
          const checked = preferences[row.key];
          const switchId = `${baseId}-${row.key}`;
          const descriptionId = `${switchId}-description`;

          return (
            <div
              key={row.key}
              className="flex items-start justify-between gap-4 py-4 first:pt-1 last:pb-1"
            >
              <div className="min-w-0 flex-1 space-y-1">
                <label
                  htmlFor={switchId}
                  className="block cursor-pointer text-sm font-medium text-card-foreground"
                >
                  {row.label}
                </label>
                <p id={descriptionId} className="text-sm text-muted-foreground">
                  {row.description}
                </p>
              </div>

              <button
                id={switchId}
                type="button"
                role="switch"
                aria-checked={checked}
                aria-describedby={descriptionId}
                disabled={busy}
                data-testid={row.testId}
                onClick={() => void onChange({ [row.key]: !checked })}
                className="inline-flex min-h-11 min-w-12 shrink-0 cursor-pointer items-center justify-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-60"
              >
                <span className="sr-only">
                  {checked ? `Disable ${row.label}` : `Enable ${row.label}`}
                </span>
                <span
                  aria-hidden="true"
                  className={cn(
                    "relative inline-flex h-7 w-12 items-center rounded-full border-2 border-transparent transition-colors",
                    checked ? "bg-primary" : "bg-input",
                  )}
                >
                  <span
                    className={cn(
                      "pointer-events-none inline-block h-5 w-5 rounded-full bg-background shadow-xs transition-transform",
                      checked ? "translate-x-5" : "translate-x-0.5",
                    )}
                  />
                </span>
              </button>
            </div>
          );
        })}
      </div>

      {statusMessage ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="study-preferences-status"
          className="rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3.5 py-2.5 text-sm text-emerald-800 dark:text-emerald-200"
        >
          {statusMessage}
        </div>
      ) : null}

      {errorMessage ? (
        <div
          role="alert"
          data-testid="study-preferences-error"
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive-text"
        >
          {errorMessage}
        </div>
      ) : null}
    </section>
  );
}
