import type {
  BrowserCardColumnKey,
  BrowserMode,
  BrowserNoteColumnKey,
  BrowserPreferences,
  BrowserSortDirection,
  BulkCardStateAction,
  CardQueueState,
  NoteFieldDefinition,
  NoteTypeKind,
  OrphanedCardImpactEntry,
  SearchDiagnostic,
  SearchFilterChip,
  SearchIsState,
  StudyDay,
} from "@openstudy/domain";

export interface BrowserDeckFacetData {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly depth: number;
  readonly hasChildren: boolean;
  readonly cardCount: number;
  readonly noteCount: number;
}

export interface BrowserTagFacetNodeData {
  readonly name: string;
  readonly fullTag: string;
  readonly depth: number;
  readonly cardCount: number;
  readonly noteCount: number;
  readonly children: readonly BrowserTagFacetNodeData[];
}

export interface BrowserNoteTypeFacetData {
  readonly id: string;
  readonly name: string;
  readonly cardCount: number;
  readonly noteCount: number;
}

export interface BrowserSidebarFacetsData {
  readonly decks: readonly BrowserDeckFacetData[];
  readonly tags: readonly BrowserTagFacetNodeData[];
  readonly untaggedCardCount: number;
  readonly untaggedNoteCount: number;
  readonly noteTypes: readonly BrowserNoteTypeFacetData[];
  readonly states: Readonly<Record<SearchIsState, number>>;
}

export interface BrowserCardRowData {
  readonly cardId: string;
  readonly noteId: string;
  readonly noteCardCount: number;
  readonly sortField: string;
  readonly templateName: string;
  readonly noteTypeId: string;
  readonly noteTypeName: string;
  readonly homeDeckId: string;
  readonly homeDeckPath: string;
  readonly state: CardQueueState;
  readonly dueAt: number | null;
  readonly dueDay: StudyDay | null;
  readonly newPosition: number;
  readonly scheduledDays: number | null;
  readonly stability: number | null;
  readonly difficulty: number | null;
  readonly retrievability: number | null;
  readonly reps: number;
  readonly lapses: number;
  readonly suspended: boolean;
  readonly buriedUntilDay: StudyDay | null;
  readonly buryKind: "manual" | "sibling" | null;
  readonly isCurrentlyBuried: boolean;
  readonly isDue: boolean;
  readonly isFiltered: boolean;
  readonly tags: readonly string[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface BrowserNoteRowData {
  readonly noteId: string;
  readonly primaryCardId: string | null;
  readonly sortField: string;
  readonly noteTypeId: string;
  readonly noteTypeName: string;
  readonly cardCount: number;
  readonly homeDecks: readonly string[];
  readonly tags: readonly string[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface QueryCollectionBrowserRequest {
  readonly mode?: BrowserMode;
  readonly query?: string;
  readonly sortBy?: BrowserCardColumnKey | BrowserNoteColumnKey;
  readonly sortDirection?: BrowserSortDirection;
  readonly now?: number;
}

export interface CollectionBrowserData {
  readonly collectionId: string;
  readonly revision: number;
  readonly studyDay: StudyDay;
  readonly mode: BrowserMode;
  readonly query: string;
  readonly valid: boolean;
  readonly diagnostics: readonly SearchDiagnostic[];
  readonly chips: readonly SearchFilterChip[];
  readonly sortBy: BrowserCardColumnKey | BrowserNoteColumnKey;
  readonly sortDirection: BrowserSortDirection;
  readonly preferences: BrowserPreferences;
  readonly totalActiveCards: number;
  readonly totalActiveNotes: number;
  readonly totalMatched: number;
  readonly cards: readonly BrowserCardRowData[];
  readonly notes: readonly BrowserNoteRowData[];
  readonly facets: BrowserSidebarFacetsData;
}

export interface BrowserBulkActionBaseRequest {
  readonly operationId?: string;
  readonly baseRevision?: number | null;
  readonly now?: number;
}

export type BrowserBulkActionRequest =
  | (BrowserBulkActionBaseRequest & {
      readonly action: "change_home_deck";
      readonly mode: BrowserMode;
      readonly ids: readonly string[];
      readonly targetDeckId: string;
    })
  | (BrowserBulkActionBaseRequest & {
      readonly action: "set_card_state";
      readonly cardIds: readonly string[];
      readonly stateAction: BulkCardStateAction;
    })
  | (BrowserBulkActionBaseRequest & {
      readonly action: "set_due_date";
      readonly cardIds: readonly string[];
      readonly minOffsetDays: number;
      readonly maxOffsetDays: number;
      readonly updateInterval: boolean;
    })
  | (BrowserBulkActionBaseRequest & {
      readonly action: "reset_cards";
      readonly cardIds: readonly string[];
      readonly restoreNewPosition: boolean;
      readonly resetCounts: boolean;
    })
  | (BrowserBulkActionBaseRequest & {
      readonly action: "update_tags";
      readonly mode: BrowserMode;
      readonly ids: readonly string[];
      readonly addTags?: readonly string[];
      readonly removeTags?: readonly string[];
    })
  | (BrowserBulkActionBaseRequest & {
      readonly action: "trash_notes";
      readonly mode: BrowserMode;
      readonly ids: readonly string[];
    })
  | (BrowserBulkActionBaseRequest & {
      readonly action: "change_note_type";
      readonly noteIds: readonly string[];
      readonly targetNoteTypeId: string;
      readonly fieldMapping: Readonly<Record<string, string | null>>;
      readonly templateMapping: Readonly<Record<string, string | null>>;
      readonly confirmOrphanCards?: boolean;
    })
  | (BrowserBulkActionBaseRequest & {
      readonly action: "find_replace";
      readonly noteIds: readonly string[];
      readonly find: string;
      readonly replace: string;
      readonly fieldName: string | null;
      readonly useRegex: boolean;
      readonly caseSensitive: boolean;
      readonly confirmOrphanCards?: boolean;
    });

export interface BrowserBulkActionData {
  readonly action: BrowserBulkActionRequest["action"];
  readonly affectedCardCount: number;
  readonly affectedNoteCount: number;
  readonly summary: string;
}

export interface PreviewBrowserChangeNoteTypeRequest {
  readonly noteIds: readonly string[];
  readonly targetNoteTypeId: string;
  readonly fieldMapping: Readonly<Record<string, string | null>>;
  readonly templateMapping: Readonly<Record<string, string | null>>;
}

export type BrowserChangeNoteTypePreviewData =
  | {
      readonly compatible: true;
      readonly sourceNoteType: {
        readonly id: string;
        readonly name: string;
        readonly kind: NoteTypeKind;
        readonly fields: readonly NoteFieldDefinition[];
        readonly cardTemplates: readonly {
          readonly id: string;
          readonly name: string;
          readonly ordinal: number;
        }[];
      };
      readonly targetNoteType: {
        readonly id: string;
        readonly name: string;
        readonly kind: NoteTypeKind;
        readonly fields: readonly NoteFieldDefinition[];
        readonly cardTemplates: readonly {
          readonly id: string;
          readonly name: string;
          readonly ordinal: number;
        }[];
      };
      readonly totalSelectedNotes: number;
      readonly preservedCardCount: number;
      readonly newCardCount: number;
      readonly orphanedCardCount: number;
      readonly orphanedCards: readonly OrphanedCardImpactEntry[];
    }
  | {
      readonly compatible: false;
      readonly reason: string;
      readonly sourceNoteTypes: readonly { readonly id: string; readonly name: string }[];
    };

export interface PreviewBrowserFindReplaceRequest {
  readonly noteIds: readonly string[];
  readonly find: string;
  readonly replace: string;
  readonly fieldName: string | null;
  readonly useRegex: boolean;
  readonly caseSensitive: boolean;
}

export interface BrowserFindReplacePreviewSampleData {
  readonly noteId: string;
  readonly sortField: string;
  readonly fieldName: string;
  readonly before: string;
  readonly after: string;
  readonly matchCount: number;
}

export type BrowserFindReplacePreviewData =
  | {
      readonly ok: true;
      readonly totalSelectedNotes: number;
      readonly affectedNoteCount: number;
      readonly totalMatchCount: number;
      readonly orphanedCardCount: number;
      readonly orphanedCards: readonly OrphanedCardImpactEntry[];
      readonly availableFields: readonly string[];
      readonly samples: readonly BrowserFindReplacePreviewSampleData[];
    }
  | {
      readonly ok: false;
      readonly error: string;
      readonly availableFields: readonly string[];
    };
