import type {
  AnkiCard,
  AnkiDeck,
  AnkiDeckConfig,
  AnkiReadDiagnostic,
  AnkiRevlogEntry,
} from "./types";

/** Match Anki's V1→V2 upgrade without changing the source's timing anchor or moving cards. */
export function upgradeSchedulerV1(
  cards: readonly AnkiCard[],
  revlogs: readonly AnkiRevlogEntry[],
  decks: readonly AnkiDeck[],
  configs: readonly AnkiDeckConfig[],
  diagnostics: AnkiReadDiagnostic[],
) {
  const decksById = new Map(decks.map((deck) => [deck.id, deck]));
  const configsById = new Map(configs.map((config) => [config.id, config]));
  return {
    cards: cards.map((card) => {
      let { cardType, queue, left } = card;
      if (cardType === 2 && (queue === 1 || queue === 3)) cardType = 3;
      const filtered = card.originalDeckId === 0 ? undefined : decksById.get(card.deckId);
      if (filtered?.kind === "filtered") {
        if (filtered.legacyDelays.length > 0) {
          const home = decksById.get(card.originalDeckId);
          const config = home?.kind === "normal" ? configsById.get(home.configId) : undefined;
          if (config) {
            // Anki chooses the original step list before converting review to relearn.
            left = Math.min(
              left % 1000,
              (card.cardType === 2 ? config.relearnSteps : config.learnSteps).length,
            );
          } else {
            diagnostics.push({
              code: "MISSING_SCHEDULER_CONFIG",
              severity: "error",
              entityKind: "card",
              entityId: String(card.id),
              message: "Cannot cap V1 filtered learning steps without the home deck preset",
            });
          }
        }
        if (filtered.reschedule) {
          if (queue === 0 && cardType !== 0) {
            queue = cardType === 2 ? 2 : card.due > 1_000_000_000 ? 1 : 3;
          }
        } else {
          if (queue === 0) queue = 2;
          if (cardType === 1) {
            queue = 4;
            cardType = 0;
          }
        }
      }
      return { ...card, cardType, queue, left };
    }),
    revlogs: revlogs.map((row) =>
      (row.reviewKind === 0 || row.reviewKind === 2) && (row.ease === 2 || row.ease === 3)
        ? { ...row, ease: row.ease + 1 }
        : row,
    ),
  };
}
