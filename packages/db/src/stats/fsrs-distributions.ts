import { type FsrsDistributions, summarizeFsrsDistributions } from "@openstudy/scheduler";
import { and, eq, ne } from "drizzle-orm";
import type { OpenStudyDatabase } from "../client";
import { mapDeckPresetRow } from "../row-mappers";
import { cards, deckPresets, decks } from "../schema";
import type { ResolvedStatsScope } from "./scope";

export type { FsrsDistributions, FsrsHistogramBin } from "@openstudy/scheduler";

export function queryFsrsDistributions(
  connection: OpenStudyDatabase,
  scope: ResolvedStatsScope,
  includeSuspended = false,
): FsrsDistributions {
  const population = connection.db
    .select({
      state: cards.state,
      stability: cards.stability,
      difficulty: cards.difficulty,
      lastReviewStudyDay: cards.lastReviewStudyDay,
      presetId: decks.presetId,
    })
    .from(cards)
    .innerJoin(decks, and(eq(decks.collectionId, cards.collectionId), eq(decks.id, cards.deckId)))
    .where(
      and(
        scope.activeCardsWhere,
        ne(cards.state, "new"),
        includeSuspended ? undefined : eq(cards.suspended, false),
      ),
    )
    .all();

  return summarizeFsrsDistributions(
    population,
    (presetId) => {
      const row = connection.db
        .select()
        .from(deckPresets)
        .where(and(eq(deckPresets.collectionId, scope.collectionId), eq(deckPresets.id, presetId)))
        .get();
      if (!row) throw new Error(`Deck Preset "${presetId}" not found.`);
      return mapDeckPresetRow(row).config;
    },
    scope.currentStudyDay,
  );
}
