import type { EasyDaysWeights } from "@openstudy/domain";
import {
  classifyEasyDayWeight,
  type EasyDayMode,
  WEEKDAY_ORDER,
  weightFromEasyDayMode,
} from "../lib/deck-preset-helpers";

export interface DeckPresetEasyDaysEditorProps {
  readonly value: EasyDaysWeights;
  readonly disabled?: boolean;
  readonly onChange: (next: EasyDaysWeights) => void;
}

const EASY_DAY_MODE_OPTIONS: readonly { readonly value: EasyDayMode; readonly label: string }[] = [
  { value: "normal", label: "Normal (100%)" },
  { value: "reduced", label: "Reduced (50%)" },
  { value: "minimum", label: "Minimum (0%)" },
  { value: "custom", label: "Custom %" },
];

export function DeckPresetEasyDaysEditor({
  value,
  disabled = false,
  onChange,
}: DeckPresetEasyDaysEditorProps) {
  function handleModeChange(dayKey: keyof EasyDaysWeights, mode: EasyDayMode) {
    const currentPercent = Math.round(value[dayKey] * 100);
    const nextWeight = weightFromEasyDayMode(
      mode,
      mode === "custom" && (currentPercent === 0 || currentPercent === 50 || currentPercent === 100)
        ? 75
        : currentPercent,
    );
    onChange({
      ...value,
      [dayKey]: nextWeight,
    });
  }

  function handleCustomPercentChange(dayKey: keyof EasyDaysWeights, raw: string) {
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      return;
    }
    const clamped = Math.min(100, Math.max(0, parsed));
    onChange({
      ...value,
      [dayKey]: Number((clamped / 100).toFixed(4)),
    });
  }

  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {WEEKDAY_ORDER.map((day) => {
          const weight = value[day.key];
          const mode = classifyEasyDayWeight(weight);
          const percent = Math.round(weight * 100);

          return (
            <div
              key={day.key}
              data-testid={`easy-day-${day.key}`}
              className="space-y-2 rounded-lg border border-border bg-background/60 p-3"
            >
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor={`easy-day-select-${day.key}`}
                  className="text-sm font-medium text-foreground"
                >
                  {day.label}
                </label>
                <span className="font-mono text-xs text-muted-foreground">{percent}%</span>
              </div>

              <select
                id={`easy-day-select-${day.key}`}
                aria-label={`${day.label} Easy Day load`}
                disabled={disabled}
                value={mode}
                onChange={(event) => handleModeChange(day.key, event.target.value as EasyDayMode)}
                className="w-full min-h-10 rounded-md border border-input bg-background px-2.5 py-1.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
              >
                {EASY_DAY_MODE_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>

              {mode === "custom" ? (
                <div className="flex items-center gap-2">
                  <input
                    id={`easy-day-custom-${day.key}`}
                    type="number"
                    min={0}
                    max={100}
                    step={5}
                    aria-label={`${day.label} custom percentage`}
                    disabled={disabled}
                    value={percent}
                    onChange={(event) => handleCustomPercentChange(day.key, event.target.value)}
                    className="w-full min-h-9 rounded-md border border-input bg-background px-2.5 py-1 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                  <span className="text-xs text-muted-foreground">%</span>
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
    </div>
  );
}
