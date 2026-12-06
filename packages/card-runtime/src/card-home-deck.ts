import type { CardSpec } from "./types";

export function activeCardDeckOverride(
  { deckOverrideId }: Pick<CardSpec, "deckOverrideId">,
  activeDeckIds: ReadonlySet<string>,
): string | null {
  return deckOverrideId && activeDeckIds.has(deckOverrideId) ? deckOverrideId : null;
}

export function findFallbackActiveDeckId(
  preferredDeckId: string | undefined,
  siblingDeckIds: readonly string[],
  activeDeckIds: ReadonlySet<string>,
  defaultDeckId: string | null,
): string | null {
  if (preferredDeckId && activeDeckIds.has(preferredDeckId)) return preferredDeckId;
  return (
    siblingDeckIds.find((id) => activeDeckIds.has(id)) ??
    (defaultDeckId && activeDeckIds.has(defaultDeckId) ? defaultDeckId : null)
  );
}
