import {
  type DeckPresetConfig,
  FSRS_6_DEFAULT_WEIGHTS,
  type LeechAction,
  type NewCardMix,
  type NewSortOrder,
  type ReviewSortOrder,
} from "@openstudy/domain";
import type { Dispatch, SetStateAction } from "react";
import { formatFsrsWeightsInput } from "../lib/deck-preset-helpers";
import { DeckPresetEasyDaysEditor } from "./deck-preset-easy-days-editor";

const REVIEW_SORT_OPTIONS: readonly { readonly value: ReviewSortOrder; readonly label: string }[] =
  [
    { value: "due_then_random", label: "Due date, then random" },
    {
      value: "due_then_ascending_retrievability",
      label: "Due date, then ascending Retrievability",
    },
    {
      value: "due_then_descending_retrievability",
      label: "Due date, then descending Retrievability",
    },
    { value: "ascending_intervals", label: "Ascending intervals (shortest first)" },
    { value: "descending_intervals", label: "Descending intervals (longest first)" },
    { value: "random", label: "Random" },
  ];

const NEW_CARD_MIX_OPTIONS: readonly { readonly value: NewCardMix; readonly label: string }[] = [
  { value: "after_reviews", label: "Show after reviews" },
  { value: "before_reviews", label: "Show before reviews" },
  { value: "mix", label: "Mix with reviews" },
];

const NEW_SORT_OPTIONS: readonly { readonly value: NewSortOrder; readonly label: string }[] = [
  { value: "sequential", label: "Sequential (insertion order)" },
  { value: "random", label: "Random" },
];

const LEECH_ACTION_OPTIONS: readonly { readonly value: LeechAction; readonly label: string }[] = [
  { value: "suspend", label: "Suspend Card & add leech Tag" },
  { value: "tag_only", label: "Add leech Tag only" },
];

export interface DeckPresetFormSectionsProps {
  readonly config: DeckPresetConfig;
  readonly setConfig: Dispatch<SetStateAction<DeckPresetConfig>>;
  readonly fsrsWeightsText: string;
  readonly onFsrsWeightsTextChange: (value: string) => void;
  readonly parsedWeightCount: number;
  readonly learningStepsText: string;
  readonly onLearningStepsTextChange: (value: string) => void;
  readonly relearningStepsText: string;
  readonly onRelearningStepsTextChange: (value: string) => void;
  readonly disabled: boolean;
}

export function DeckPresetFormSections({
  config,
  setConfig,
  fsrsWeightsText,
  onFsrsWeightsTextChange,
  parsedWeightCount,
  learningStepsText,
  onLearningStepsTextChange,
  relearningStepsText,
  onRelearningStepsTextChange,
  disabled,
}: DeckPresetFormSectionsProps) {
  return (
    <>
      {/* Section 1: Daily Limits */}
      <fieldset className="space-y-4">
        <legend className="text-base font-semibold text-foreground">Daily Limits</legend>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label
              htmlFor="preset-new-per-day"
              className="block text-sm font-medium text-foreground"
            >
              New cards / day
            </label>
            <input
              id="preset-new-per-day"
              type="number"
              min={0}
              step={1}
              required
              disabled={disabled}
              value={config.newPerDay}
              onChange={(event) =>
                setConfig((prev) => ({
                  ...prev,
                  newPerDay: Math.max(0, Number.parseInt(event.target.value || "0", 10) || 0),
                }))
              }
              className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="preset-reviews-per-day"
              className="block text-sm font-medium text-foreground"
            >
              Reviews / day
            </label>
            <input
              id="preset-reviews-per-day"
              type="number"
              min={0}
              step={1}
              required
              disabled={disabled}
              value={config.reviewsPerDay}
              onChange={(event) =>
                setConfig((prev) => ({
                  ...prev,
                  reviewsPerDay: Math.max(0, Number.parseInt(event.target.value || "0", 10) || 0),
                }))
              }
              className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>
        </div>

        <label className="flex items-start gap-2.5 text-sm">
          <input
            id="preset-new-ignore-review-limit"
            type="checkbox"
            disabled={disabled}
            checked={config.newCardsIgnoreReviewLimit}
            onChange={(event) =>
              setConfig((prev) => ({
                ...prev,
                newCardsIgnoreReviewLimit: event.target.checked,
              }))
            }
            className="mt-0.5 h-4 w-4 rounded border-input accent-primary"
          />
          <span>
            <span className="block font-medium text-foreground">New cards ignore review limit</span>
            <span className="block text-xs text-muted-foreground">
              Allow introducing New Cards even after today&apos;s review limit is reached.
            </span>
          </span>
        </label>
      </fieldset>

      {/* Section 2: FSRS-6 */}
      <fieldset className="space-y-4 border-t border-border pt-5">
        <legend className="text-base font-semibold text-foreground">FSRS-6 Scheduling</legend>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label
              htmlFor="preset-desired-retention"
              className="block text-sm font-medium text-foreground"
            >
              Desired retention (0.70–0.99)
            </label>
            <input
              id="preset-desired-retention"
              type="number"
              min={0.7}
              max={0.99}
              step={0.01}
              required
              disabled={disabled}
              value={config.desiredRetention}
              onChange={(event) =>
                setConfig((prev) => ({
                  ...prev,
                  desiredRetention: Number(event.target.value),
                }))
              }
              className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="preset-max-interval"
              className="block text-sm font-medium text-foreground"
            >
              Maximum interval (days)
            </label>
            <input
              id="preset-max-interval"
              type="number"
              min={1}
              max={36500}
              step={1}
              required
              disabled={disabled}
              value={config.maximumInterval}
              onChange={(event) =>
                setConfig((prev) => ({
                  ...prev,
                  maximumInterval: Math.max(1, Number.parseInt(event.target.value || "1", 10) || 1),
                }))
              }
              className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>
        </div>

        <label className="flex items-start gap-2.5 text-sm">
          <input
            id="preset-enable-short-term"
            type="checkbox"
            disabled={disabled}
            checked={config.enableShortTerm}
            onChange={(event) =>
              setConfig((prev) => ({ ...prev, enableShortTerm: event.target.checked }))
            }
            className="mt-0.5 h-4 w-4 rounded border-input accent-primary"
          />
          <span>
            <span className="block font-medium text-foreground">
              Enable FSRS-6 short-term scheduling
            </span>
            <span className="block text-xs text-muted-foreground">
              Applies same-day stability modeling and intraday FSRS scheduling when learning steps
              are blank.
            </span>
          </span>
        </label>

        <div className="space-y-1.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label
              htmlFor="preset-fsrs-weights"
              className="block text-sm font-medium text-foreground"
            >
              FSRS weights ({parsedWeightCount} parameters — supports 17, 19, or 21)
            </label>
            <button
              type="button"
              disabled={disabled}
              onClick={() => {
                onFsrsWeightsTextChange(formatFsrsWeightsInput(FSRS_6_DEFAULT_WEIGHTS));
                setConfig((prev) => ({ ...prev, fsrsWeights: [...FSRS_6_DEFAULT_WEIGHTS] }));
              }}
              className="text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              Reset to FSRS-6 defaults
            </button>
          </div>
          <textarea
            id="preset-fsrs-weights"
            rows={3}
            disabled={disabled}
            value={fsrsWeightsText}
            onChange={(event) => onFsrsWeightsTextChange(event.target.value)}
            className="w-full rounded-md border border-input bg-background px-3 py-2 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
        </div>
      </fieldset>

      {/* Section 3: Learning & Relearning Steps */}
      <fieldset className="space-y-4 border-t border-border pt-5">
        <legend className="text-base font-semibold text-foreground">
          Learning &amp; Relearning Steps
        </legend>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="space-y-1.5">
            <label
              htmlFor="preset-learning-steps"
              className="block text-sm font-medium text-foreground"
            >
              Learning steps (minutes)
            </label>
            <input
              id="preset-learning-steps"
              type="text"
              disabled={disabled}
              placeholder="e.g. 1, 10 (blank = FSRS)"
              value={learningStepsText}
              onChange={(event) => onLearningStepsTextChange(event.target.value)}
              className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="preset-relearning-steps"
              className="block text-sm font-medium text-foreground"
            >
              Relearning steps (minutes)
            </label>
            <input
              id="preset-relearning-steps"
              type="text"
              disabled={disabled}
              placeholder="e.g. 10 (blank = FSRS)"
              value={relearningStepsText}
              onChange={(event) => onRelearningStepsTextChange(event.target.value)}
              className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="preset-learn-ahead"
              className="block text-sm font-medium text-foreground"
            >
              Learn-ahead window (minutes)
            </label>
            <input
              id="preset-learn-ahead"
              type="number"
              min={0}
              step={1}
              required
              disabled={disabled}
              value={config.learnAheadMinutes}
              onChange={(event) =>
                setConfig((prev) => ({
                  ...prev,
                  learnAheadMinutes: Math.max(0, Number(event.target.value) || 0),
                }))
              }
              className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>
        </div>
      </fieldset>

      {/* Section 4: Display Sort Orders */}
      <fieldset className="space-y-4 border-t border-border pt-5">
        <legend className="text-base font-semibold text-foreground">
          Display &amp; Queue Order
        </legend>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="space-y-1.5">
            <label
              htmlFor="preset-new-card-mix"
              className="block text-sm font-medium text-foreground"
            >
              New / review order
            </label>
            <select
              id="preset-new-card-mix"
              disabled={disabled}
              value={config.newCardMix}
              onChange={(event) =>
                setConfig((prev) => ({
                  ...prev,
                  newCardMix: event.target.value as NewCardMix,
                }))
              }
              className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {NEW_CARD_MIX_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="preset-new-sort-order"
              className="block text-sm font-medium text-foreground"
            >
              New card sort order
            </label>
            <select
              id="preset-new-sort-order"
              disabled={disabled}
              value={config.newSortOrder}
              onChange={(event) =>
                setConfig((prev) => ({
                  ...prev,
                  newSortOrder: event.target.value as NewSortOrder,
                }))
              }
              className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {NEW_SORT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="preset-review-sort-order"
              className="block text-sm font-medium text-foreground"
            >
              Review sort order
            </label>
            <select
              id="preset-review-sort-order"
              disabled={disabled}
              value={config.reviewSortOrder}
              onChange={(event) =>
                setConfig((prev) => ({
                  ...prev,
                  reviewSortOrder: event.target.value as ReviewSortOrder,
                }))
              }
              className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {REVIEW_SORT_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </fieldset>

      {/* Section 5: Sibling Burying, Leeches & Timer */}
      <fieldset className="space-y-4 border-t border-border pt-5">
        <legend className="text-base font-semibold text-foreground">
          Sibling Burying, Leeches &amp; Timer
        </legend>
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
          <label className="flex items-center gap-2.5 text-sm">
            <input
              id="preset-bury-new"
              type="checkbox"
              disabled={disabled}
              checked={config.buryNewSiblings}
              onChange={(event) =>
                setConfig((prev) => ({ ...prev, buryNewSiblings: event.target.checked }))
              }
              className="h-4 w-4 rounded border-input accent-primary"
            />
            <span className="font-medium text-foreground">Bury New Siblings</span>
          </label>

          <label className="flex items-center gap-2.5 text-sm">
            <input
              id="preset-bury-review"
              type="checkbox"
              disabled={disabled}
              checked={config.buryReviewSiblings}
              onChange={(event) =>
                setConfig((prev) => ({ ...prev, buryReviewSiblings: event.target.checked }))
              }
              className="h-4 w-4 rounded border-input accent-primary"
            />
            <span className="font-medium text-foreground">Bury Review Siblings</span>
          </label>

          <label className="flex items-center gap-2.5 text-sm">
            <input
              id="preset-bury-interday-learning"
              type="checkbox"
              disabled={disabled}
              checked={config.buryInterdayLearningSiblings}
              onChange={(event) =>
                setConfig((prev) => ({
                  ...prev,
                  buryInterdayLearningSiblings: event.target.checked,
                }))
              }
              className="h-4 w-4 rounded border-input accent-primary"
            />
            <span className="font-medium text-foreground">Bury interday learning Siblings</span>
          </label>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
          <div className="space-y-1.5">
            <label
              htmlFor="preset-leech-threshold"
              className="block text-sm font-medium text-foreground"
            >
              Leech threshold (0 disables)
            </label>
            <input
              id="preset-leech-threshold"
              type="number"
              min={0}
              step={1}
              required
              disabled={disabled}
              value={config.leechThreshold}
              onChange={(event) =>
                setConfig((prev) => ({
                  ...prev,
                  leechThreshold: Math.max(0, Number.parseInt(event.target.value || "0", 10) || 0),
                }))
              }
              className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="preset-leech-action"
              className="block text-sm font-medium text-foreground"
            >
              Leech action
            </label>
            <select
              id="preset-leech-action"
              disabled={disabled}
              value={config.leechAction}
              onChange={(event) =>
                setConfig((prev) => ({
                  ...prev,
                  leechAction: event.target.value as LeechAction,
                }))
              }
              className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {LEECH_ACTION_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="preset-max-answer-seconds"
              className="block text-sm font-medium text-foreground"
            >
              Maximum answer timer (seconds)
            </label>
            <input
              id="preset-max-answer-seconds"
              type="number"
              min={1}
              max={3600}
              step={1}
              required
              disabled={disabled}
              value={config.maxAnswerSeconds}
              onChange={(event) =>
                setConfig((prev) => ({
                  ...prev,
                  maxAnswerSeconds: Math.max(
                    1,
                    Number.parseInt(event.target.value || "60", 10) || 60,
                  ),
                }))
              }
              className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            />
          </div>
        </div>
      </fieldset>

      {/* Section 6: 7-Day Easy Days */}
      <fieldset className="space-y-3 border-t border-border pt-5">
        <div>
          <legend className="text-base font-semibold text-foreground">
            Easy Days (Weekday Load Balancing)
          </legend>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Shift eligible review intervals (3+ days) within the FSRS fuzz window toward lighter
            days of the week. Exam Deadlines always take priority over Easy Days.
          </p>
        </div>
        <DeckPresetEasyDaysEditor
          value={config.easyDays}
          disabled={disabled}
          onChange={(nextEasyDays) => setConfig((prev) => ({ ...prev, easyDays: nextEasyDays }))}
        />
      </fieldset>
    </>
  );
}
