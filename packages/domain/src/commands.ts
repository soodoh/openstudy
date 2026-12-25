import type {
  OfflineDeckChange,
  OfflineNoteAuthoring,
  OfflineNoteChange,
  OfflineTrashChange,
} from "./collection-sync";
import type {
  AttemptGradingResult,
  BuiltInNoteTypeKind,
  CardQueueState,
  CleanupPreferences,
  CollectionPreferences,
  CollectionUiPreferencesPatch,
  DeckOverrides,
  DeckPresetConfig,
  FilteredDeckCramDelays,
  FilteredDeckFilter,
  LeechAction,
  NoteFieldDefinition,
  NoteTypeKind,
  RescheduleMode,
  ReviewKind,
  ReviewRating,
  ReviewStateBeforeSnapshot,
  SchedulingState,
  StudyDay,
} from "./models";
import type { OfflineStudySettingsPayload } from "./offline-study-settings";

export const DOMAIN_COMMAND_SCHEMA_VERSION = 1;

export interface CardTemplateInput {
  readonly id: string;
  readonly name: string;
  readonly ordinal: number;
  readonly frontTemplate: string;
  readonly backTemplate: string;
  readonly deckOverrideId: string | null;
}

export interface CreateCardInput {
  readonly id: string;
  readonly generationKey: string;
  readonly deckId: string;
  readonly scheduling?: SchedulingState;
}

export interface OrphanedCardImpactEntry {
  readonly cardId: string;
  readonly noteId: string;
  readonly generationKey: string;
  readonly templateName: string;
  readonly deckId: string;
}

export interface OrphanConfirmationImpact {
  readonly kind: "orphan_cards_confirmation_required";
  readonly affectedCards: readonly OrphanedCardImpactEntry[];
  readonly affectedCount: number;
}

export type BulkCardStateAction = "suspend" | "unsuspend" | "bury" | "unbury";
/** Which Cards a study action names: the studied Card, or every Card of its Note. */
export type StudyActionScope = "card" | "note";

export type DomainCommand =
  | {
      readonly type: "collection.update_preferences";
      readonly payload: Partial<CollectionPreferences & CleanupPreferences> & {
        readonly uiPreferences?: CollectionUiPreferencesPatch;
        /**
         * Automatic device time zone follow: applies `timezone` only when the Collection is on
         * Automatic (and not awaiting initial choice) and the Study Day would not move backwards.
         */
        readonly automaticUpdate?: true;
      };
    }
  | {
      readonly type: "deck_preset.create";
      readonly payload: {
        readonly id: string;
        readonly name: string;
        readonly config: DeckPresetConfig;
      };
    }
  | {
      readonly type: "deck_preset.update";
      readonly payload: {
        readonly id: string;
        readonly name?: string;
        readonly config?: DeckPresetConfig;
      };
    }
  | {
      readonly type: "deck_preset.delete";
      readonly payload: {
        readonly id: string;
      };
    }
  | {
      readonly type: "deck_preset.reschedule_cards";
      readonly payload: {
        readonly presetId: string;
        readonly mode: RescheduleMode;
      };
    }
  | {
      readonly type: "study_settings.offline_change";
      readonly payload: OfflineStudySettingsPayload;
    }
  | {
      readonly type: "deck.create";
      readonly payload: {
        readonly id: string;
        readonly parentDeckId: string | null;
        readonly name: string;
        readonly presetId: string;
        readonly overrides?: DeckOverrides;
      };
    }
  | {
      readonly type: "deck.rename";
      readonly payload: {
        readonly id: string;
        readonly name: string;
      };
    }
  | {
      readonly type: "deck.move";
      readonly payload: {
        readonly id: string;
        readonly parentDeckId: string | null;
      };
    }
  | {
      /** Private offline sync only: one Deck hierarchy change with explicit preconditions. */
      readonly type: "deck.offline_change";
      readonly payload: {
        readonly id: string;
        readonly change: OfflineDeckChange;
        readonly dependsOn: readonly string[];
      };
    }
  | {
      readonly type: "deck.update";
      readonly payload: {
        readonly id: string;
        readonly presetId?: string;
        readonly overrides?: DeckOverrides;
      };
    }
  | {
      readonly type: "deck.apply_preset_to_subdecks";
      readonly payload: {
        readonly id: string;
        readonly presetId: string;
      };
    }
  | {
      readonly type: "deck.unbury";
      readonly payload: {
        readonly id: string;
      };
    }
  | {
      readonly type: "deck.trash";
      readonly payload: {
        readonly id: string;
      };
    }
  | {
      readonly type: "deck.restore";
      readonly payload: {
        readonly id: string;
      };
    }
  | {
      readonly type: "filtered_deck.create";
      readonly payload: {
        readonly id: string;
        readonly name: string;
        readonly filters: readonly FilteredDeckFilter[];
        readonly reschedule: boolean;
        readonly cramDelays?: FilteredDeckCramDelays;
        readonly buildNow?: boolean;
      };
    }
  | {
      readonly type: "filtered_deck.update";
      readonly payload: {
        readonly id: string;
        readonly name?: string;
        readonly filters?: readonly FilteredDeckFilter[];
        readonly reschedule?: boolean;
        readonly cramDelays?: FilteredDeckCramDelays;
        readonly rebuildNow?: boolean;
      };
    }
  | {
      readonly type: "filtered_deck.build";
      readonly payload: {
        readonly id: string;
      };
    }
  | {
      readonly type: "filtered_deck.empty";
      readonly payload: {
        readonly id: string;
      };
    }
  | {
      readonly type: "filtered_deck.delete";
      readonly payload: {
        readonly id: string;
      };
    }
  | {
      readonly type: "note_type.create";
      readonly payload: {
        readonly id: string;
        readonly name: string;
        readonly kind: NoteTypeKind;
        readonly builtInKind?: BuiltInNoteTypeKind | null;
        readonly css: string;
        readonly fields: readonly NoteFieldDefinition[];
        readonly cardTemplates: readonly CardTemplateInput[];
      };
    }
  | {
      readonly type: "note_type.update";
      readonly payload: {
        readonly id: string;
        readonly name?: string;
        readonly css?: string;
        readonly fields?: readonly NoteFieldDefinition[];
        readonly cardTemplates?: readonly CardTemplateInput[];
        readonly confirmOrphanCards?: boolean;
      };
    }
  | {
      readonly type: "note_type.delete";
      readonly payload: {
        readonly id: string;
      };
    }
  | {
      readonly type: "note.create";
      readonly payload: {
        readonly id: string;
        readonly noteTypeId: string;
        readonly fields: Readonly<Record<string, string>>;
        readonly tags: readonly string[];
        readonly cards: readonly CreateCardInput[];
      };
    }
  | {
      readonly type: "note.update";
      readonly payload: {
        readonly id: string;
        readonly fields?: Readonly<Record<string, string>>;
        readonly tags?: readonly string[];
        readonly defaultDeckId?: string;
        readonly createCards?: readonly CreateCardInput[];
        readonly confirmOrphanCards?: boolean;
      };
    }
  | {
      readonly type: "note.edit_field";
      readonly payload: {
        readonly id: string;
        readonly fieldName: string;
        readonly value: string;
      };
    }
  | {
      readonly type: "note.offline_author";
      readonly payload: OfflineNoteAuthoring;
    }
  | {
      readonly type: "note.offline_change";
      readonly payload: {
        readonly id: string;
        readonly change: OfflineNoteChange;
        readonly dependsOn: readonly string[];
        readonly resolution: boolean;
      };
    }
  | {
      readonly type: "note.trash";
      readonly payload: {
        readonly id: string;
      };
    }
  | {
      readonly type: "note.restore";
      readonly payload: {
        readonly id: string;
        readonly targetDeckId?: string;
      };
    }
  | {
      readonly type: "note.bulk_update_tags";
      readonly payload: {
        readonly noteIds: readonly string[];
        readonly addTags?: readonly string[];
        readonly removeTags?: readonly string[];
      };
    }
  | {
      readonly type: "note.bulk_trash";
      readonly payload: {
        readonly noteIds: readonly string[];
      };
    }
  | {
      readonly type: "note.bulk_change_note_type";
      readonly payload: {
        readonly noteIds: readonly string[];
        readonly targetNoteTypeId: string;
        readonly fieldMapping: Readonly<Record<string, string | null>>;
        readonly templateMapping: Readonly<Record<string, string | null>>;
        readonly confirmOrphanCards?: boolean;
      };
    }
  | {
      readonly type: "note.bulk_find_replace";
      readonly payload: {
        readonly noteIds: readonly string[];
        readonly find: string;
        readonly replace: string;
        readonly fieldName: string | null;
        readonly useRegex: boolean;
        readonly caseSensitive: boolean;
        readonly confirmOrphanCards?: boolean;
      };
    }
  | {
      readonly type: "card.trash";
      readonly payload: {
        readonly id: string;
      };
    }
  | {
      readonly type: "card.restore";
      readonly payload: {
        readonly id: string;
        readonly targetDeckId?: string;
      };
    }
  | {
      readonly type: "trash.offline_change";
      readonly payload: {
        readonly change: OfflineTrashChange;
        readonly dependsOn: readonly string[];
      };
    }
  | {
      readonly type: "trash.purge_items";
      readonly payload: {
        readonly noteIds?: readonly string[];
        readonly cardIds?: readonly string[];
        readonly deckIds?: readonly string[];
      };
    }
  | {
      readonly type: "trash.empty";
      readonly payload: {
        readonly olderThanOrEqualTo?: number;
      };
    }
  | {
      readonly type: "card.update_scheduling";
      readonly payload: {
        readonly id: string;
        readonly deckId?: string;
        readonly scheduling: SchedulingState;
      };
    }
  | {
      readonly type: "card.batch_update_scheduling";
      readonly payload: {
        readonly updates: readonly {
          readonly id: string;
          readonly scheduling: SchedulingState;
        }[];
      };
    }
  | {
      readonly type: "card.set_due_date";
      readonly payload: {
        readonly cardIds: readonly string[];
        readonly minOffsetDays: number;
        readonly maxOffsetDays: number;
        readonly updateInterval: boolean;
        readonly reviewIds?: readonly string[];
      };
    }
  | {
      readonly type: "card.reset";
      readonly payload: {
        readonly cardIds: readonly string[];
        readonly restoreNewPosition: boolean;
        readonly resetCounts: boolean;
        readonly reviewIds?: readonly string[];
      };
    }
  | {
      readonly type: "card.bulk_change_home_deck";
      readonly payload: {
        readonly cardIds: readonly string[];
        readonly targetDeckId: string;
      };
    }
  | {
      readonly type: "card.bulk_set_state";
      readonly payload: {
        readonly cardIds: readonly string[];
        readonly action: BulkCardStateAction;
      };
    }
  | {
      /**
       * Buries the studied Card, or every Card of its Note, until the end of the current Study
       * Day. The Instance picks the Cards in the command transaction and skips Siblings that are
       * suspended or already buried; `entityIds` are the Cards it buried.
       */
      readonly type: "card.bury";
      readonly payload: {
        readonly cardId: string;
        readonly scope: StudyActionScope;
      };
    }
  | {
      /**
       * Suspends the studied Card, or every Card of its Note. The Instance picks the Cards in
       * the command transaction and skips Siblings already suspended; `entityIds` are the Cards
       * it suspended.
       */
      readonly type: "card.suspend";
      readonly payload: {
        readonly cardId: string;
        readonly scope: StudyActionScope;
      };
    }
  | {
      /**
       * Undoes `card.bury`: lifts a manual burial from each named Card that still has one.
       * `entityIds` are the Cards it unburied.
       */
      readonly type: "card.unbury";
      readonly payload: {
        readonly cardIds: readonly string[];
      };
    }
  | {
      /**
       * Undoes `card.suspend`: unsuspends each named Card that is still suspended. `entityIds`
       * are the Cards it unsuspended.
       */
      readonly type: "card.unsuspend";
      readonly payload: {
        readonly cardIds: readonly string[];
      };
    }
  | {
      readonly type: "attempt.create";
      readonly payload: {
        readonly id: string;
        readonly cardId: string;
        readonly seed: string;
        readonly submittedAnswer: string;
        readonly gradingResult: AttemptGradingResult;
        readonly createdAt?: number;
      };
    }
  | {
      readonly type: "review.record";
      readonly payload: {
        readonly id: string;
        readonly cardId: string;
        readonly attemptId: string | null;
        readonly reviewedAt: number;
        readonly studyDay: StudyDay;
        readonly kind: ReviewKind;
        readonly rating: ReviewRating | null;
        readonly durationMs: number;
        readonly cardStateBefore: CardQueueState | null;
        readonly scheduledDaysBefore: number | null;
        readonly elapsedDays: number | null;
        readonly stateBefore: ReviewStateBeforeSnapshot;
        readonly nextScheduling: SchedulingState;
        readonly expectedFilteredDeckId?: string | null;
        readonly burySiblings?: {
          readonly cardIds: readonly string[];
          readonly untilDay: StudyDay;
        };
        readonly addLeechTagToNote?: boolean;
      };
    }
  | {
      /**
       * An online rating. The Instance loads the Card and the Deck rules and schedules it inside
       * the command transaction; the answer time is the command's `now`, and the handler picks
       * the Review ID (`entityIds[0]`), so a retry with the same operation ID replays.
       */
      readonly type: "review.rate";
      readonly payload: {
        readonly cardId: string;
        readonly rating: ReviewRating;
        /** Raw answer time; the scheduler caps and rounds it with the Deck Preset's limit. */
        readonly durationMs: number;
        readonly attemptId: string | null;
        /** The Filtered Deck the Card is studied in; null rates it in its Home Deck. */
        readonly filteredDeckId: string | null;
        /**
         * The Deck being studied, for Rating Admission. Required for a Home Deck rating and
         * null for a Filtered Deck rating, which has no queue check.
         */
        readonly targetDeckId: string | null;
        /** Whether the study session admits waiting learning Cards early. */
        readonly studyEarly: boolean;
      };
    }
  | {
      readonly type: "review.offline_rate";
      readonly payload: {
        readonly id: string;
        readonly cardId: string;
        readonly targetDeckId: string;
        readonly reviewedAt: number;
        readonly studyDay: StudyDay;
        readonly rating: ReviewRating;
        readonly durationMs: number;
        readonly studyEarly: boolean;
        readonly before: string;
        readonly rules: string;
        readonly buriedSiblingIds: readonly string[];
        readonly dayLoad?: Readonly<Record<StudyDay, number>>;
        readonly dependsOn: readonly string[];
      };
    }
  | {
      readonly type: "review.offline_undo";
      readonly payload: {
        readonly reviewId: string;
        readonly ratingOperationId: string;
      };
    }
  | {
      readonly type: "review.undo";
      readonly payload: {
        readonly reviewId: string;
        readonly undoneAt?: number;
      };
    }
  | {
      readonly type: "media_asset.create";
      readonly payload: {
        readonly id: string;
        readonly originalFilename: string;
        readonly mimeType: string;
        readonly byteSize: number;
        readonly sha256: string;
        readonly isStaticTemplateAsset?: boolean;
      };
    }
  | {
      readonly type: "media_asset.delete";
      readonly payload: {
        readonly id: string;
      };
    };

export interface DomainCommandEnvelope {
  readonly schemaVersion: typeof DOMAIN_COMMAND_SCHEMA_VERSION;
  readonly operationId: string;
  readonly collectionId: string;
  readonly baseRevision?: number | null;
  readonly issuedAt?: number;
  readonly command: DomainCommand;
}

/** Exact post-Review checkpoints for the two schedules of a verified rating. */
export interface OfflineSchedulingAdjustment {
  readonly instanceState: string;
  readonly deviceState: string;
  readonly deviceDueDay: StudyDay;
  readonly deviceScheduledDays: number;
}

export interface ReviewUndoCardEffect {
  readonly id: string;
  readonly before: SchedulingState;
  /** The saved post-Review Card precondition, not a restorable Scheduling State. */
  readonly after: string;
}

/** Authoritative inverse of an accepted offline Review, not supplied by the device. */
export interface OfflineReviewUndo {
  readonly syncEpoch: string;
  readonly reviewId: string;
  readonly targetDeckId: string;
  readonly cardId: string;
  readonly noteId: string;
  readonly cards: readonly ReviewUndoCardEffect[];
  readonly addedLeechTag: boolean;
  readonly reviewedAt: number;
  readonly studyDay: StudyDay;
  readonly usage: { readonly newCount: number; readonly reviewCount: number };
}

/** The outcome of an online rating, as the Instance scheduled and wrote it. */
export interface OnlineReviewRating {
  readonly studyDay: StudyDay;
  /** The answer time after capping. */
  readonly durationMs: number;
  readonly nextScheduling: SchedulingState;
  readonly buriedSiblingIds: readonly string[];
  readonly leechTriggered: boolean;
  readonly leechActionApplied: LeechAction | null;
  readonly addedLeechTag: boolean;
}

export interface DomainCommandReceipt {
  readonly operationId: string;
  readonly collectionId: string;
  readonly commandType: DomainCommand["type"];
  readonly baseRevision: number | null;
  readonly resultingRevision: number;
  readonly appliedAt: number;
  readonly entityIds: readonly string[];
  readonly replayed: boolean;
  readonly reviewDue?: Pick<SchedulingState, "dueAt" | "dueDay">;
  readonly reviewAdjustment?: OfflineSchedulingAdjustment;
  readonly reviewBurial?: { readonly cardIds: readonly string[]; readonly untilDay: StudyDay };
  readonly reviewUndo?: OfflineReviewUndo;
  /** What an online rating (`review.rate`) wrote; replayed unchanged with the receipt. */
  readonly reviewRating?: OnlineReviewRating;
}

export type DomainCommandErrorCode =
  | "INVALID_COMMAND"
  | "COLLECTION_NOT_FOUND"
  | "FORBIDDEN"
  | "STALE_BASE_REVISION"
  | "OFFLINE_NOTE_CONFLICT"
  | "OFFLINE_REVIEW_CONFLICT"
  | "OFFLINE_SETTINGS_CONFLICT"
  | "OFFLINE_TRASH_CONFLICT"
  | "OFFLINE_DECK_CONFLICT"
  | "OFFLINE_DEPENDENCY_UNVERIFIED"
  | "IDEMPOTENCY_CONFLICT"
  | "ENTITY_NOT_FOUND"
  | "ENTITY_ALREADY_EXISTS"
  | "INVARIANT_VIOLATION"
  | "CARD_NOT_ELIGIBLE"
  | "ORPHAN_CONFIRMATION_REQUIRED";

export type DomainCommandResult =
  | {
      readonly ok: true;
      readonly receipt: DomainCommandReceipt;
    }
  | {
      readonly ok: false;
      readonly code: DomainCommandErrorCode;
      readonly message: string;
      readonly currentRevision?: number;
      readonly impact?: OrphanConfirmationImpact;
    };
