import type {
  AttemptGradingResult,
  BuiltInNoteTypeKind,
  CardQueueState,
  CollectionPreferences,
  DeckOverrides,
  DeckPresetConfig,
  NoteFieldDefinition,
  NoteTypeKind,
  ReviewKind,
  ReviewRating,
  ReviewStateBeforeSnapshot,
  SchedulingState,
  StudyDay,
} from "./models";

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

export type DomainCommand =
  | {
      readonly type: "collection.update_preferences";
      readonly payload: Partial<CollectionPreferences>;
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
      readonly type: "deck.update";
      readonly payload: {
        readonly id: string;
        readonly presetId?: string;
        readonly overrides?: DeckOverrides;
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
        readonly createCards?: readonly CreateCardInput[];
        readonly orphanCardIds?: readonly string[];
        readonly restoreCardIds?: readonly string[];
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
        readonly burySiblings?: {
          readonly cardIds: readonly string[];
          readonly untilDay: StudyDay;
        };
        readonly addLeechTagToNote?: boolean;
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

export interface DomainCommandReceipt {
  readonly operationId: string;
  readonly collectionId: string;
  readonly commandType: DomainCommand["type"];
  readonly baseRevision: number | null;
  readonly resultingRevision: number;
  readonly appliedAt: number;
  readonly entityIds: readonly string[];
  readonly replayed: boolean;
}

export type DomainCommandErrorCode =
  | "INVALID_COMMAND"
  | "COLLECTION_NOT_FOUND"
  | "FORBIDDEN"
  | "STALE_BASE_REVISION"
  | "IDEMPOTENCY_CONFLICT"
  | "ENTITY_NOT_FOUND"
  | "ENTITY_ALREADY_EXISTS"
  | "INVARIANT_VIOLATION";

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
    };
