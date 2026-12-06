import type { DeckMediaReadiness } from "./deck-media";

export const deckMediaSectionPrefix = "offline-deck-";

export function deckMediaSectionId(deckId: string) {
  return `${deckMediaSectionPrefix}${deckId}`;
}

export function deckMediaCount({ available, required }: DeckMediaReadiness) {
  return `${available}/${required} Media Assets available`;
}

export function deckMediaBadge({ available, required }: DeckMediaReadiness) {
  return available === required ? "7d" : `${available}/${required}`;
}
