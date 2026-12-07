import type {
  Card,
  Collection,
  Deck,
  DeckPreset,
  FilteredDeck,
  MediaAsset,
  Note,
  NoteType,
  StudyDay,
  Tag,
} from "./models";
import type { TodayStatsBaseline } from "./today-stats";

export const COLLECTION_SNAPSHOT_VERSION = 1;

type UsageCounts = Readonly<
  Record<string, { readonly newCount: number; readonly reviewCount: number }>
>;

export interface StudyUsageBaseline {
  readonly studyDay: StudyDay;
  /** Older downloads may contain only per-Deck totals; refresh before rating. */
  readonly byCardId?: UsageCounts;
  /** Kept for readers using the previous per-Deck snapshot projection. */
  readonly byDeckId?: UsageCounts;
}

/** A checkpoint and its structured Collection, with no Review history or media payloads. */
export interface CollectionSnapshot {
  readonly version: typeof COLLECTION_SNAPSHOT_VERSION;
  readonly instanceOrigin: string;
  readonly cursor: {
    readonly collectionId: string;
    readonly revision: number;
    /** Opaque history identity; optional only for older browser replicas. */
    readonly syncEpoch?: string;
  };
  readonly collection: Collection;
  readonly decks: readonly Deck[];
  readonly deckPresets: readonly DeckPreset[];
  readonly filteredDecks: readonly FilteredDeck[];
  readonly noteTypes: readonly NoteType[];
  readonly notes: readonly Note[];
  readonly cards: readonly Card[];
  readonly tags: readonly Tag[];
  readonly mediaAssets: readonly MediaAsset[];
  /** Present on snapshots supporting offline study; only counts from this Study Day. */
  readonly studyUsage?: StudyUsageBaseline;
  /** Today's eligible Review counters at `cursor`, never Review history. Absent on older replicas. */
  readonly todayStats?: TodayStatsBaseline;
  /** The Instance's maximum Media Asset upload size, checked before an offline attach. */
  readonly mediaUploadLimitBytes?: number;
}
