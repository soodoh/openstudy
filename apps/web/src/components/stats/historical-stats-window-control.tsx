import { type HistoricalStatsWindow, isHistoricalStatsWindow } from "@openstudy/domain";

const labels = { "1m": "1m", "3m": "3m", "1y": "1y", all: "All time" } as const satisfies Record<
  HistoricalStatsWindow,
  string
>;

export function HistoricalStatsWindowControl({
  window,
  onChange,
}: {
  readonly window: HistoricalStatsWindow;
  readonly onChange: (window: HistoricalStatsWindow) => void;
}) {
  return (
    <label className="block w-fit max-w-full text-sm font-medium">
      Historical window
      <select
        className="mt-1 block h-10 w-full rounded-md border border-input bg-background px-3 text-base text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        value={window}
        onChange={(event) => {
          const value = event.currentTarget.value;
          if (isHistoricalStatsWindow(value)) onChange(value);
        }}
      >
        {Object.entries(labels).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
    </label>
  );
}
