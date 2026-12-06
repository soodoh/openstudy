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

export const COLLECTION_SNAPSHOT_VERSION = 1;

export interface StudyUsageBaseline {
  readonly studyDay: StudyDay;
  readonly byDeckId: Readonly<
    Record<string, { readonly newCount: number; readonly reviewCount: number }>
  >;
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
}
