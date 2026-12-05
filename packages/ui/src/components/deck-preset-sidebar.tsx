import type { DeckPreset } from "@openstudy/domain";
import { cn } from "../lib/utils";

export interface DeckPresetSidebarProps {
  readonly presets: readonly DeckPreset[];
  readonly selectedPresetId: string | null;
  readonly deckCountByPresetId: ReadonlyMap<string, number>;
  readonly onSelectPreset: (presetId: string) => void;
}

export function DeckPresetSidebar({
  presets,
  selectedPresetId,
  deckCountByPresetId,
  onSelectPreset,
}: DeckPresetSidebarProps) {
  return (
    <aside aria-label="Deck Presets list" className="space-y-2">
      <div className="rounded-xl border border-border bg-card p-2 shadow-xs">
        <ul className="space-y-1">
          {presets.map((preset) => {
            const count = deckCountByPresetId.get(preset.id) ?? 0;
            const isSelected = selectedPresetId === preset.id;
            return (
              <li key={preset.id}>
                <button
                  type="button"
                  data-testid={`preset-item-${preset.id}`}
                  aria-current={isSelected ? "true" : undefined}
                  onClick={() => onSelectPreset(preset.id)}
                  className={cn(
                    "flex min-h-11 w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    isSelected
                      ? "bg-primary/10 font-semibold text-primary"
                      : "text-card-foreground hover:bg-accent hover:text-accent-foreground",
                  )}
                >
                  <span className="min-w-0 truncate">{preset.name}</span>
                  <span className="flex shrink-0 items-center gap-1.5">
                    {preset.isDefault ? (
                      <span className="rounded bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-secondary-foreground">
                        Default
                      </span>
                    ) : null}
                    <span className="font-mono text-xs text-muted-foreground">
                      {count} {count === 1 ? "Deck" : "Decks"}
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </div>
    </aside>
  );
}
