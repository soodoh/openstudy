import type { AudioCue } from "@openstudy/card-runtime";
import type {
  AttemptGradingResult,
  BrowserCardColumnKey,
  BrowserMode,
  BrowserNoteColumnKey,
  BrowserPreferences,
  BrowserSortDirection,
  BulkCardStateAction,
  Card,
  CardQueueState,
  CardTemplateInput,
  CardTrashReason,
  CleanupPreferences,
  Collection,
  CollectionPreferences,
  CollectionUiPreferencesPatch,
  Deck,
  DeckOverrides,
  DeckPreset,
  DeckPresetConfig,
  DomainCommandEnvelope,
  DomainCommandErrorCode,
  DomainCommandReceipt,
  DomainCommandResult,
  ExamDeadline,
  FilteredDeck,
  FilteredDeckCramDelays,
  FilteredDeckFilter,
  LeechAction,
  MediaAsset,
  Note,
  NoteFieldDefinition,
  NoteType,
  NoteTypeKind,
  OrphanConfirmationImpact,
  OrphanedCardImpactEntry,
  RescheduleMode,
  ReviewKind,
  ReviewRating,
  SchedulingState,
  SearchDiagnostic,
  SearchFilterChip,
  SearchIsState,
  StudyDay,
} from "@openstudy/domain";

export interface ReadinessResult {
  readonly ready: boolean;
}

export interface ReadinessProbeTarget {
  checkReadiness(): ReadinessResult;
}

export type RuntimeAuthMode = "local" | "oidc";
export type RuntimeUserRole = "user" | "admin";

export interface AuthPublicMetadata {
  readonly mode: RuntimeAuthMode;
  readonly passwordResetEnabled: boolean;
}

export interface ActiveSessionUser {
  readonly id: string;
  readonly email: string;
  readonly name: string;
  readonly role: RuntimeUserRole;
  readonly emailVerified: boolean;
}

export interface ActiveSessionInfo {
  readonly user: ActiveSessionUser;
  readonly session: {
    readonly id: string;
    readonly expiresAt: string;
  };
}

export type InvitationInvalidReason =
  | "not_found"
  | "expired"
  | "used"
  | "revoked"
  | "unsupported_mode";

export type InvitationPreview =
  | {
      readonly valid: true;
      readonly email: string;
      readonly expiresAt: string;
    }
  | {
      readonly valid: false;
      readonly reason: InvitationInvalidReason;
    };

export interface CreateInvitationInput {
  readonly email: string;
  readonly expiresInHours?: number;
}

export type AdminUserStatus = "active" | "disabled";

export interface AdminUserSummary {
  readonly id: string;
  readonly name: string;
  readonly email: string;
  readonly role: RuntimeUserRole;
  readonly emailVerified: boolean;
  readonly status: AdminUserStatus;
  readonly disabledAt: string | null;
  readonly identityProvider: RuntimeAuthMode;
  readonly createdAt: string;
}

export type AdminListUsersResult =
  | {
      readonly ok: true;
      readonly users: readonly AdminUserSummary[];
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly error: string;
    };

export type AdminMutateUserResult =
  | {
      readonly ok: true;
      readonly user: AdminUserSummary;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly error: string;
    };

export type AdminInvitationStatus = "pending" | "redeemed" | "revoked" | "expired";

export interface AdminInvitationSummary {
  readonly id: string;
  readonly email: string;
  readonly status: AdminInvitationStatus;
  readonly expiresAt: string;
  readonly createdAt: string;
  readonly redeemedAt: string | null;
  readonly revokedAt: string | null;
}

export type AdminListInvitationsResult =
  | {
      readonly ok: true;
      readonly invitations: readonly AdminInvitationSummary[];
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly error: string;
    };

export type AdminRevokeInvitationResult =
  | {
      readonly ok: true;
      readonly invitation: AdminInvitationSummary;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly error: string;
    };

export type CreateInvitationResult =
  | {
      readonly ok: true;
      readonly id: string;
      readonly email: string;
      readonly token: string;
      readonly invitePath: string;
      readonly expiresAt: string;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly error: string;
    };

export interface RedeemInvitationInput {
  readonly token: string;
  readonly name: string;
  readonly password: string;
  readonly timezone?: string;
  readonly headers: Headers;
}

export interface DeckRollupCountsSummary {
  readonly newCount: number;
  readonly learnCount: number;
  readonly dueCount: number;
  readonly totalCards: number;
}

export interface InheritedExamDeadlineData {
  readonly examDeadline: ExamDeadline;
  readonly sourceDeckId: string;
  readonly sourceDeckPath: string;
}

export interface DeckExamDeadlineStatusData {
  readonly deckId: string;
  readonly examDeadline: ExamDeadline;
  readonly sourceDeckId: string;
  readonly sourceDeckPath: string;
  readonly isInherited: boolean;
  readonly isActiveFuture: boolean;
  readonly daysUntilTarget: number;
  readonly marginDate: StudyDay;
  readonly daysUntilMargin: number;
  readonly paceDays: number;
  readonly remainingNewCount: number;
  readonly remainingDueCount: number;
  readonly backlogCount: number;
  readonly requiredDailyPace: number;
  readonly requiredNewPerDay: number;
  readonly effectiveNewPerDay: number;
  readonly lowNewPerDayWarning: boolean;
}

export interface UpcomingExamDeadlineData {
  readonly deckId: string;
  readonly deckName: string;
  readonly deckPath: string;
  readonly examDeadline: ExamDeadline;
  readonly daysUntilTarget: number;
  readonly marginDate: StudyDay;
  readonly paceDays: number;
  readonly remainingNewCount: number;
  readonly remainingDueCount: number;
  readonly backlogCount: number;
  readonly requiredDailyPace: number;
  readonly requiredNewPerDay: number;
  readonly effectiveNewPerDay: number;
  readonly lowNewPerDayWarning: boolean;
  readonly todayDueTotal: number;
}

export interface DeckTreeRowSummary extends Deck {
  readonly path: string;
  readonly depth: number;
  readonly hasChildren: boolean;
  readonly counts: DeckRollupCountsSummary;
  readonly buriedCount: number;
  readonly examDeadlineStatus: DeckExamDeadlineStatusData | null;
  readonly inheritedExamDeadline: InheritedExamDeadlineData | null;
}

export interface FilteredDeckSummaryData extends FilteredDeck {
  readonly counts: StudyQueueCounts;
  readonly totalCards: number;
  readonly waitingLearningCount: number;
  readonly nextWaitingLearningDueAt: number | null;
}

export interface FilteredDeckFilterPreviewData {
  readonly search: string;
  readonly valid: boolean;
  readonly diagnostics: readonly SearchDiagnostic[];
  readonly rawMatchedCount: number;
  readonly eligibleCount: number;
  readonly selectedCount: number;
}

export interface FilteredDeckMatchPreviewData {
  readonly valid: boolean;
  readonly filters: readonly FilteredDeckFilterPreviewData[];
  readonly totalSelectedCount: number;
}

export interface PreviewFilteredDeckRequest {
  readonly filters: readonly FilteredDeckFilter[];
  readonly excludeFilteredDeckId?: string | null;
  readonly now?: number;
}

export interface CreateFilteredDeckRequest {
  readonly id?: string;
  readonly name: string;
  readonly filters: readonly FilteredDeckFilter[];
  readonly reschedule: boolean;
  readonly cramDelays?: FilteredDeckCramDelays;
  readonly buildNow?: boolean;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
  readonly now?: number;
}

export interface UpdateFilteredDeckRequest {
  readonly filteredDeckId: string;
  readonly name?: string;
  readonly filters?: readonly FilteredDeckFilter[];
  readonly reschedule?: boolean;
  readonly cramDelays?: FilteredDeckCramDelays;
  readonly rebuildNow?: boolean;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
  readonly now?: number;
}

export interface RebuildFilteredDeckRequest {
  readonly filteredDeckId: string;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
  readonly now?: number;
}

export interface EmptyFilteredDeckRequest {
  readonly filteredDeckId: string;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
  readonly now?: number;
}

export interface DeleteFilteredDeckRequest {
  readonly filteredDeckId: string;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
  readonly now?: number;
}

export interface CollectionOverviewData {
  readonly collection: Collection;
  readonly studyDay: StudyDay;
  readonly defaultPresetId: string;
  readonly defaultDeckId: string;
  readonly presets: readonly DeckPreset[];
  readonly decks: readonly DeckTreeRowSummary[];
  readonly filteredDecks: readonly FilteredDeckSummaryData[];
  readonly upcomingExamDeadlines: readonly UpcomingExamDeadlineData[];
  readonly noteTypes: readonly NoteType[];
  readonly tags: readonly string[];
}

export interface CreateDeckRequest {
  readonly id?: string;
  readonly name: string;
  readonly parentDeckId?: string | null;
  readonly presetId?: string;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
}

export interface RenameDeckRequest {
  readonly deckId: string;
  readonly name: string;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
}

export interface MoveDeckRequest {
  readonly deckId: string;
  readonly parentDeckId: string | null;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
}

export interface UpdateDeckSettingsRequest {
  readonly deckId: string;
  readonly presetId?: string;
  readonly overrides?: DeckOverrides;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
}

export interface ApplyPresetToSubdecksRequest {
  readonly deckId: string;
  readonly presetId: string;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
}

export interface UnburyDeckRequest {
  readonly deckId: string;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
  readonly now?: number;
}

export interface CreateDeckPresetRequest {
  readonly id?: string;
  readonly name: string;
  readonly config: DeckPresetConfig;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
}

export interface UpdateDeckPresetRequest {
  readonly presetId: string;
  readonly name?: string;
  readonly config?: DeckPresetConfig;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
}

export interface DeleteDeckPresetRequest {
  readonly presetId: string;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
}

export interface PreviewDeckPresetRescheduleRequest {
  readonly presetId: string;
  readonly mode: RescheduleMode;
  readonly configOverride?: DeckPresetConfig;
  readonly now?: number;
}

export interface DeckPresetRescheduleSampleChangeData {
  readonly cardId: string;
  readonly homeDeckId: string;
  readonly deckPath: string;
  readonly notePreview: string;
  readonly oldDueDay: StudyDay | null;
  readonly newDueDay: StudyDay | null;
  readonly shiftDays: number | null;
  readonly oldIntervalDays: number | null;
  readonly newIntervalDays: number | null;
}

export interface DeckPresetReschedulePreviewData {
  readonly presetId: string;
  readonly mode: RescheduleMode;
  readonly studyDay: StudyDay;
  readonly totalEvaluatedCount: number;
  readonly affectedCount: number;
  readonly movedEarlierCount: number;
  readonly movedLaterCount: number;
  readonly becameDueTodayOrOverdueCount: number;
  readonly unchangedDueDateCount: number;
  readonly averageShiftDays: number;
  readonly sampleChanges: readonly DeckPresetRescheduleSampleChangeData[];
}

export interface RescheduleDeckPresetCardsRequest {
  readonly presetId: string;
  readonly mode: RescheduleMode;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
  readonly now?: number;
}

export interface TrashDeckRequest {
  readonly deckId: string;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
}

export interface RestoreDeckRequest {
  readonly deckId: string;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
}

export interface NoteDetailData {
  readonly revision: number;
  readonly note: Note;
  readonly noteType: NoteType;
  readonly cards: readonly Card[];
}

export interface UpdateNoteRequest {
  readonly noteId: string;
  readonly fields?: Readonly<Record<string, string>>;
  readonly tags?: readonly string[];
  readonly defaultDeckId?: string;
  readonly confirmOrphanCards?: boolean;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
}

export interface TrashNoteRequest {
  readonly noteId: string;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
}

export interface RestoreNoteRequest {
  readonly noteId: string;
  readonly targetDeckId?: string;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
}

export interface TrashCardRequest {
  readonly cardId: string;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
}

export interface RestoreCardRequest {
  readonly cardId: string;
  readonly targetDeckId?: string;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
}

export interface DeleteNoteTypeRequest {
  readonly noteTypeId: string;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
}

export interface CreateNoteTypeRequest {
  readonly id?: string;
  readonly name: string;
  readonly kind: NoteTypeKind;
  readonly css: string;
  readonly fields: readonly NoteFieldDefinition[];
  readonly cardTemplates: readonly CardTemplateInput[];
  readonly operationId?: string;
  readonly baseRevision?: number | null;
}

export interface UpdateNoteTypeRequest {
  readonly noteTypeId: string;
  readonly name?: string;
  readonly css?: string;
  readonly fields?: readonly NoteFieldDefinition[];
  readonly cardTemplates?: readonly CardTemplateInput[];
  readonly confirmOrphanCards?: boolean;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
}

export interface NoteTypePreviewSampleNoteData {
  readonly id: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly tags: readonly string[];
  readonly deckPath: string;
}

export interface NoteTypeUsageSummaryData {
  readonly noteTypeId: string;
  readonly activeNoteCount: number;
  readonly trashedNoteCount: number;
  readonly activeCardCount: number;
  readonly sampleNotes: readonly NoteTypePreviewSampleNoteData[];
}

export interface NoteTypeActiveDeckOptionData {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly isDefault: boolean;
}

export interface NoteTypesOverviewData {
  readonly collectionId: string;
  readonly revision: number;
  readonly noteTypes: readonly NoteType[];
  readonly usageByNoteTypeId: Readonly<Record<string, NoteTypeUsageSummaryData>>;
  readonly activeDecks: readonly NoteTypeActiveDeckOptionData[];
  readonly staticMediaAssets: readonly MediaAsset[];
  readonly mediaUrls: Readonly<Record<string, string>>;
  readonly mediaUrlsExpiresAt: number | null;
  readonly mediaMimeTypes: Readonly<Record<string, string>>;
  readonly allowedMediaOrigin: string;
}

export interface TrashActiveDeckChoice {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly isDefault: boolean;
}

export interface TrashDeckItemData {
  readonly kind: "deck";
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly parentDeckId: string | null;
  readonly parentIsTrashed: boolean;
  readonly containedCardCount: number;
  readonly trashedAt: number;
  readonly purgeAt: number;
  readonly daysUntilPurge: number;
}

export interface TrashNoteItemData {
  readonly kind: "note";
  readonly id: string;
  readonly noteTypeId: string;
  readonly noteTypeName: string;
  readonly previewText: string;
  readonly cardCount: number;
  readonly tags: readonly string[];
  readonly originalDeckIds: readonly string[];
  readonly needsTargetDeck: boolean;
  readonly trashedAt: number;
  readonly purgeAt: number;
  readonly daysUntilPurge: number;
}

export interface TrashCardItemData {
  readonly kind: "card";
  readonly id: string;
  readonly noteId: string;
  readonly noteTypeId: string;
  readonly noteTypeName: string;
  readonly templateName: string;
  readonly generationKey: string;
  readonly notePreviewText: string;
  readonly deckId: string;
  readonly deckPath: string;
  readonly trashReason: Exclude<CardTrashReason, "orphan"> | null;
  readonly needsTargetDeck: boolean;
  readonly trashedAt: number;
  readonly purgeAt: number;
  readonly daysUntilPurge: number;
}

export interface TrashOrphanedCardItemData {
  readonly kind: "orphaned_card";
  readonly id: string;
  readonly noteId: string;
  readonly noteTypeId: string;
  readonly noteTypeName: string;
  readonly templateName: string;
  readonly generationKey: string;
  readonly notePreviewText: string;
  readonly deckId: string;
  readonly deckPath: string;
  readonly noteIsTrashed: boolean;
  readonly reps: number;
  readonly lapses: number;
  readonly trashedAt: number;
  readonly purgeAt: number;
  readonly daysUntilPurge: number;
}

export type TrashItemData =
  | TrashDeckItemData
  | TrashNoteItemData
  | TrashCardItemData
  | TrashOrphanedCardItemData;

export interface TrashOverviewData {
  readonly collectionId: string;
  readonly revision: number;
  readonly retentionDays: number;
  readonly now: number;
  readonly activeDecks: readonly TrashActiveDeckChoice[];
  readonly items: readonly TrashItemData[];
}

export interface RestoreTrashItemsRequest {
  readonly deckIds?: readonly string[];
  readonly noteIds?: readonly string[];
  readonly cardIds?: readonly string[];
  readonly targetDeckId?: string;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
}

export interface PurgeTrashItemsRequest {
  readonly deckIds?: readonly string[];
  readonly noteIds?: readonly string[];
  readonly cardIds?: readonly string[];
  readonly operationId?: string;
  readonly baseRevision?: number | null;
}

export interface EmptyTrashRequest {
  readonly operationId?: string;
  readonly baseRevision?: number | null;
}

export type UpdateCollectionPreferencesRequest = Partial<
  CollectionPreferences & CleanupPreferences
> & {
  readonly uiPreferences?: CollectionUiPreferencesPatch;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
};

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

export interface CheckNoteDuplicateRequest {
  readonly noteTypeId: string;
  readonly sortFieldValue: string;
  readonly excludeNoteId?: string;
}

export interface NoteDuplicateCheckResult {
  readonly isDuplicate: boolean;
  readonly normalizedSortField: string;
  readonly matchingCount: number;
  readonly matchingNoteIds: readonly string[];
}

export interface CreateStandardNoteRequest {
  readonly id?: string;
  readonly noteTypeId: string;
  readonly deckId: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly tags: readonly string[];
  readonly operationId?: string;
  readonly baseRevision?: number | null;
}

export interface GeneratedCardSummary {
  readonly id: string;
  readonly generationKey: string;
  readonly templateName: string;
  readonly deckId: string;
}

export interface CreateStandardNoteData {
  readonly noteId: string;
  readonly sanitizedFields: Readonly<Record<string, string>>;
  readonly tags: readonly string[];
  readonly generatedCards: readonly GeneratedCardSummary[];
  readonly duplicateWarning: NoteDuplicateCheckResult;
}

export type CollectionQueryResult<TData> =
  | { readonly ok: true; readonly data: TData }
  | { readonly ok: false; readonly status: number; readonly error: string };

export type CollectionMutationResult<TData> =
  | {
      readonly ok: true;
      readonly status: number;
      readonly data: TData;
      readonly receipt: DomainCommandReceipt;
    }
  | {
      readonly ok: false;
      readonly status: number;
      readonly code: DomainCommandErrorCode;
      readonly error: string;
      readonly currentRevision?: number;
      readonly impact?: OrphanConfirmationImpact;
    };

export type StudySessionStatus = "active" | "waiting_learning" | "caught_up";
export type StudySessionScope = "deck" | "filtered_deck" | "collection";
export type FilteredDeckStudyMode = "reschedule" | "cram";

export type StudyLastActiveTarget =
  | {
      readonly kind: "deck";
      readonly deckId: string;
    }
  | {
      readonly kind: "filtered_deck";
      readonly filteredDeckId: string;
    };

export interface StudyQueueCounts {
  readonly newCount: number;
  readonly learnCount: number;
  readonly dueCount: number;
  readonly totalDue: number;
}

export type MediaUploadByteSource =
  | Uint8Array
  | ReadableStream<Uint8Array>
  | AsyncIterable<Uint8Array>;

export interface UploadMediaAssetRequest {
  readonly id?: string;
  readonly originalFilename: string;
  readonly mimeType: string;
  readonly bytes: MediaUploadByteSource;
  readonly isStaticTemplateAsset?: boolean;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
  readonly now?: number;
}

export interface UploadMediaAssetData {
  readonly mediaAsset: MediaAsset;
  readonly uri: string;
  readonly url: string;
  readonly expiresAt: number;
}

export interface SignMediaAssetsRequest {
  readonly mediaAssetIds: readonly string[];
  readonly now?: number;
}

export interface SignedMediaUrlsData {
  readonly urls: Readonly<Record<string, string>>;
  readonly mimeTypes: Readonly<Record<string, string>>;
  readonly expiresAt: number | null;
  readonly allowedMediaOrigin: string;
}

export interface DeleteMediaAssetRequest {
  readonly mediaAssetId: string;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
}

export interface StudyActiveCardFront {
  readonly cardId: string;
  readonly noteId: string;
  readonly homeDeckId: string;
  readonly homeDeckName: string;
  readonly homeDeckPath: string;
  readonly noteTypeName: string;
  readonly templateName: string;
  readonly seed: string;
  readonly frontHtml: string;
  readonly css: string;
  readonly frontAudio: readonly AudioCue[];
  readonly mediaAssetIds: readonly string[];
  readonly mediaUrls: Readonly<Record<string, string>>;
  readonly mediaUrlsExpiresAt: number | null;
  readonly mediaMimeTypes?: Readonly<Record<string, string>>;
  readonly hasTypeIn: boolean;
  readonly maxAnswerSeconds: number;
}

export interface StudySessionData {
  readonly scope: StudySessionScope;
  readonly deckId: string;
  readonly filteredDeckId?: string | null;
  readonly filteredDeckMode?: FilteredDeckStudyMode | null;
  readonly deckName: string;
  readonly deckPath: string;
  readonly studyDay: StudyDay;
  readonly status: StudySessionStatus;
  readonly studyEarly: boolean;
  readonly counts: StudyQueueCounts;
  readonly totalCardsInDeck: number;
  readonly card: StudyActiveCardFront | null;
  readonly nextWaitingLearningDueAt: number | null;
  readonly waitingLearningCount: number;
  readonly allowedMediaOrigin: string | null;
}

export interface GetStudySessionOptions {
  readonly deckId?: string;
  readonly filteredDeckId?: string;
  readonly lastActiveTarget?: StudyLastActiveTarget | null;
  readonly studyEarly?: boolean;
  readonly preferredCardId?: string;
  readonly now?: number;
}

export interface StudyRatingPreviewOption {
  readonly rating: ReviewRating;
  readonly label: string;
  readonly intervalKind: "intraday" | "interday" | "exit";
  readonly delayMs: number | null;
  readonly intervalDays: number | null;
  readonly dueAt: number | null;
  readonly dueDay: StudyDay | null;
}

export type StudyRatingPreviews = Readonly<Record<ReviewRating, StudyRatingPreviewOption>>;

export interface RevealStudyCardRequest {
  readonly deckId?: string;
  readonly filteredDeckId?: string;
  readonly cardId: string;
  readonly seed?: string;
  readonly submittedAnswer?: string;
  readonly refreshOnly?: boolean;
  readonly existingAttemptId?: string | null;
  readonly operationId?: string;
  readonly now?: number;
}

export interface RevealStudyCardData {
  readonly cardId: string;
  readonly backHtml: string;
  readonly backCss: string;
  readonly backAudio: readonly AudioCue[];
  readonly mediaAssetIds: readonly string[];
  readonly mediaUrls: Readonly<Record<string, string>>;
  readonly mediaUrlsExpiresAt: number | null;
  readonly mediaMimeTypes?: Readonly<Record<string, string>>;
  readonly attemptId: string | null;
  readonly gradingResult: AttemptGradingResult | null;
  readonly ratingPreviews: StudyRatingPreviews;
}

export type StudyCardActionKind =
  | "bury_card"
  | "bury_note"
  | "suspend_card"
  | "suspend_note"
  | "set_due_date"
  | "reset_card"
  | "trash_note";

export type StudyUndoActionPayload =
  | {
      readonly kind: "review";
      readonly reviewId: string;
    }
  | {
      readonly kind: "scheduling_restore";
      readonly actionKind: StudyCardActionKind;
      readonly snapshots: readonly {
        readonly cardId: string;
        readonly previousScheduling: SchedulingState;
      }[];
    }
  | {
      readonly kind: "note_restore";
      readonly noteId: string;
    };

export interface StudyUndoEntry {
  readonly id: string;
  readonly label: string;
  readonly cardId: string;
  readonly action: StudyUndoActionPayload;
}

export interface RateStudyCardRequest {
  readonly deckId?: string;
  readonly filteredDeckId?: string;
  readonly cardId: string;
  readonly rating: ReviewRating;
  readonly durationMs: number;
  readonly attemptId?: string | null;
  readonly studyEarly?: boolean;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
  readonly now?: number;
}

export interface RateStudyCardData {
  readonly reviewId: string;
  readonly cardId: string;
  readonly rating: ReviewRating;
  readonly studyDay: StudyDay;
  readonly durationMs: number;
  readonly nextScheduling: SchedulingState;
  readonly buriedSiblingIds: readonly string[];
  readonly leechTriggered: boolean;
  readonly leechActionApplied: LeechAction | null;
  readonly addedLeechTag: boolean;
  readonly undoEntry: StudyUndoEntry;
  readonly nextSession: StudySessionData;
}

export interface StudyCardActionRequest {
  readonly deckId?: string;
  readonly filteredDeckId?: string;
  readonly cardId: string;
  readonly action: StudyCardActionKind;
  readonly setDueDate?: {
    readonly minOffsetDays: number;
    readonly maxOffsetDays: number;
    readonly updateInterval: boolean;
  };
  readonly resetCard?: {
    readonly restoreNewPosition: boolean;
    readonly resetCounts: boolean;
  };
  readonly studyEarly?: boolean;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
  readonly now?: number;
}

export interface StudyCardActionData {
  readonly action: StudyCardActionKind;
  readonly affectedCardIds: readonly string[];
  readonly undoEntry: StudyUndoEntry;
  readonly nextSession: StudySessionData;
}

export interface UndoStudyActionRequest {
  readonly deckId?: string;
  readonly filteredDeckId?: string;
  readonly entry: StudyUndoEntry;
  readonly studyEarly?: boolean;
  readonly operationId?: string;
  readonly baseRevision?: number | null;
  readonly now?: number;
}

export interface UndoStudyActionData {
  readonly undoneLabel: string;
  readonly restoredCardId: string | null;
  readonly nextSession: StudySessionData;
}

export interface StudyCardInfoReviewEntry {
  readonly id: string;
  readonly reviewedAt: number;
  readonly studyDay: StudyDay;
  readonly kind: ReviewKind;
  readonly rating: ReviewRating | null;
  readonly durationMs: number;
  readonly cardStateBefore: CardQueueState | null;
  readonly scheduledDaysBefore: number | null;
  readonly elapsedDays: number | null;
  readonly undoneAt: number | null;
  readonly attemptId: string | null;
}

export interface StudyCardInfoData {
  readonly cardId: string;
  readonly noteId: string;
  readonly homeDeckId: string;
  readonly homeDeckName: string;
  readonly homeDeckPath: string;
  readonly noteTypeName: string;
  readonly templateName: string;
  readonly tags: readonly string[];
  readonly scheduling: SchedulingState;
  readonly retrievability: number | null;
  readonly createdAt: number;
  readonly reviews: readonly StudyCardInfoReviewEntry[];
}

export interface InstanceRuntimeHandle extends ReadinessProbeTarget {
  getAuthMetadata(): AuthPublicMetadata;
  isTrustedRequestOrigin(headers: Headers): boolean;
  handleAuthRequest(request: Request): Promise<Response>;
  getActiveSession(headers: Headers): Promise<ActiveSessionInfo | null>;
  previewInvitation(token: string): InvitationPreview;
  redeemInvitation(input: RedeemInvitationInput): Promise<Response>;
  createInvitation(
    adminUserId: string,
    input: CreateInvitationInput,
  ): Promise<CreateInvitationResult>;
  listInvitations(adminUserId: string): Promise<AdminListInvitationsResult>;
  revokeInvitation(adminUserId: string, invitationId: string): Promise<AdminRevokeInvitationResult>;
  listUsers(adminUserId: string): Promise<AdminListUsersResult>;
  setUserRole(
    adminUserId: string,
    targetUserId: string,
    role: RuntimeUserRole,
  ): Promise<AdminMutateUserResult>;
  setUserDisabled(
    adminUserId: string,
    targetUserId: string,
    disabled: boolean,
  ): Promise<AdminMutateUserResult>;
  getUserCollection(userId: string): Collection | null;
  getCollectionOverview(
    userId: string,
    now?: number,
  ): CollectionQueryResult<CollectionOverviewData>;
  createDeck(
    userId: string,
    input: CreateDeckRequest,
  ): CollectionMutationResult<{ readonly deckId: string }>;
  renameDeck(
    userId: string,
    input: RenameDeckRequest,
  ): CollectionMutationResult<{ readonly deckId: string }>;
  moveDeck(
    userId: string,
    input: MoveDeckRequest,
  ): CollectionMutationResult<{ readonly deckId: string }>;
  updateDeckSettings(
    userId: string,
    input: UpdateDeckSettingsRequest,
  ): CollectionMutationResult<{ readonly deckId: string }>;
  applyPresetToSubdecks(
    userId: string,
    input: ApplyPresetToSubdecksRequest,
  ): CollectionMutationResult<{ readonly updatedDeckIds: readonly string[] }>;
  unburyDeck(
    userId: string,
    input: UnburyDeckRequest,
  ): CollectionMutationResult<{ readonly unburiedCardIds: readonly string[] }>;
  previewFilteredDeck(
    userId: string,
    input: PreviewFilteredDeckRequest,
  ): CollectionQueryResult<FilteredDeckMatchPreviewData>;
  createFilteredDeck(
    userId: string,
    input: CreateFilteredDeckRequest,
  ): CollectionMutationResult<{
    readonly filteredDeckId: string;
    readonly pulledCount: number;
  }>;
  updateFilteredDeck(
    userId: string,
    input: UpdateFilteredDeckRequest,
  ): CollectionMutationResult<{
    readonly filteredDeckId: string;
    readonly pulledCount: number;
  }>;
  rebuildFilteredDeck(
    userId: string,
    input: RebuildFilteredDeckRequest,
  ): CollectionMutationResult<{
    readonly filteredDeckId: string;
    readonly pulledCount: number;
  }>;
  emptyFilteredDeck(
    userId: string,
    input: EmptyFilteredDeckRequest,
  ): CollectionMutationResult<{
    readonly filteredDeckId: string;
    readonly returnedCount: number;
  }>;
  deleteFilteredDeck(
    userId: string,
    input: DeleteFilteredDeckRequest,
  ): CollectionMutationResult<{
    readonly filteredDeckId: string;
    readonly returnedCount: number;
  }>;
  createDeckPreset(
    userId: string,
    input: CreateDeckPresetRequest,
  ): CollectionMutationResult<{ readonly presetId: string }>;
  updateDeckPreset(
    userId: string,
    input: UpdateDeckPresetRequest,
  ): CollectionMutationResult<{ readonly presetId: string }>;
  deleteDeckPreset(
    userId: string,
    input: DeleteDeckPresetRequest,
  ): CollectionMutationResult<{ readonly presetId: string }>;
  previewDeckPresetReschedule(
    userId: string,
    input: PreviewDeckPresetRescheduleRequest,
  ): CollectionQueryResult<DeckPresetReschedulePreviewData>;
  rescheduleDeckPresetCards(
    userId: string,
    input: RescheduleDeckPresetCardsRequest,
  ): CollectionMutationResult<{ readonly affectedCardIds: readonly string[] }>;
  trashDeck(
    userId: string,
    input: TrashDeckRequest,
  ): CollectionMutationResult<{ readonly deckId: string }>;
  restoreDeck(
    userId: string,
    input: RestoreDeckRequest,
  ): CollectionMutationResult<{ readonly deckId: string }>;
  getNoteDetail(userId: string, noteId: string): CollectionQueryResult<NoteDetailData>;
  updateNote(
    userId: string,
    input: UpdateNoteRequest,
  ): CollectionMutationResult<{ readonly noteId: string }>;
  trashNote(
    userId: string,
    input: TrashNoteRequest,
  ): CollectionMutationResult<{ readonly noteId: string }>;
  restoreNote(
    userId: string,
    input: RestoreNoteRequest,
  ): CollectionMutationResult<{ readonly noteId: string }>;
  trashCard(
    userId: string,
    input: TrashCardRequest,
  ): CollectionMutationResult<{ readonly cardId: string }>;
  restoreCard(
    userId: string,
    input: RestoreCardRequest,
  ): CollectionMutationResult<{ readonly cardId: string }>;
  getNoteTypesOverview(userId: string, now?: number): CollectionQueryResult<NoteTypesOverviewData>;
  createNoteType(
    userId: string,
    input: CreateNoteTypeRequest,
  ): CollectionMutationResult<{ readonly noteTypeId: string }>;
  updateNoteType(
    userId: string,
    input: UpdateNoteTypeRequest,
  ): CollectionMutationResult<{ readonly noteTypeId: string }>;
  deleteNoteType(
    userId: string,
    input: DeleteNoteTypeRequest,
  ): CollectionMutationResult<{ readonly noteTypeId: string }>;
  getCollectionTrash(userId: string, now?: number): CollectionQueryResult<TrashOverviewData>;
  queryCollectionBrowser(
    userId: string,
    input?: QueryCollectionBrowserRequest,
  ): CollectionQueryResult<CollectionBrowserData>;
  executeBrowserBulkAction(
    userId: string,
    input: BrowserBulkActionRequest,
  ): CollectionMutationResult<BrowserBulkActionData>;
  previewBrowserChangeNoteType(
    userId: string,
    input: PreviewBrowserChangeNoteTypeRequest,
  ): CollectionQueryResult<BrowserChangeNoteTypePreviewData>;
  previewBrowserFindReplace(
    userId: string,
    input: PreviewBrowserFindReplaceRequest,
  ): CollectionQueryResult<BrowserFindReplacePreviewData>;
  restoreTrashItems(
    userId: string,
    input: RestoreTrashItemsRequest,
  ): CollectionMutationResult<{ readonly restoredIds: readonly string[] }>;
  purgeTrashItems(
    userId: string,
    input: PurgeTrashItemsRequest,
  ): CollectionMutationResult<{ readonly purgedIds: readonly string[] }>;
  emptyTrash(
    userId: string,
    input?: EmptyTrashRequest,
  ): CollectionMutationResult<{ readonly purgedIds: readonly string[] }>;
  updateCollectionPreferences(
    userId: string,
    input: UpdateCollectionPreferencesRequest,
  ): CollectionMutationResult<{ readonly collection: Collection }>;
  checkNoteDuplicate(
    userId: string,
    input: CheckNoteDuplicateRequest,
  ): CollectionQueryResult<NoteDuplicateCheckResult>;
  createStandardNote(
    userId: string,
    input: CreateStandardNoteRequest,
  ): Promise<CollectionMutationResult<CreateStandardNoteData>>;
  executeCollectionCommand(userId: string, envelope: DomainCommandEnvelope): DomainCommandResult;
  getStudySession(
    userId: string,
    options?: GetStudySessionOptions,
  ): Promise<CollectionQueryResult<StudySessionData>>;
  revealStudyCard(
    userId: string,
    input: RevealStudyCardRequest,
  ): Promise<CollectionQueryResult<RevealStudyCardData>>;
  rateStudyCard(
    userId: string,
    input: RateStudyCardRequest,
  ): Promise<CollectionMutationResult<RateStudyCardData>>;
  applyStudyCardAction(
    userId: string,
    input: StudyCardActionRequest,
  ): Promise<CollectionMutationResult<StudyCardActionData>>;
  undoStudyAction(
    userId: string,
    input: UndoStudyActionRequest,
  ): Promise<CollectionMutationResult<UndoStudyActionData>>;
  getStudyCardInfo(
    userId: string,
    cardId: string,
    now?: number,
  ): CollectionQueryResult<StudyCardInfoData>;
  uploadMediaAsset(
    userId: string,
    input: UploadMediaAssetRequest,
  ): Promise<CollectionMutationResult<UploadMediaAssetData>>;
  signMediaAssets(
    userId: string,
    input: SignMediaAssetsRequest,
  ): CollectionQueryResult<SignedMediaUrlsData>;
  deleteMediaAsset(
    userId: string,
    input: DeleteMediaAssetRequest,
  ): CollectionMutationResult<{ readonly mediaAssetId: string }>;
  serveSignedMediaRequest(mediaAssetId: string, request: Request): Promise<Response>;
}

const GLOBAL_RUNTIME_KEY = Symbol.for("openstudy.instanceRuntime");

type GlobalWithRuntime = typeof globalThis & {
  [GLOBAL_RUNTIME_KEY]?: InstanceRuntimeHandle;
};

const UNREADY_RUNTIME: InstanceRuntimeHandle = {
  checkReadiness: () => ({ ready: false }),
  getAuthMetadata: () => ({ mode: "local", passwordResetEnabled: false }),
  isTrustedRequestOrigin: () => false,
  handleAuthRequest: async () =>
    new Response(JSON.stringify({ error: "Instance not ready" }), {
      status: 503,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    }),
  getActiveSession: async () => null,
  previewInvitation: () => ({ valid: false, reason: "unsupported_mode" }),
  redeemInvitation: async () =>
    new Response(JSON.stringify({ error: "Instance not ready" }), {
      status: 503,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    }),
  createInvitation: async () => ({ ok: false, status: 503, error: "Instance not ready" }),
  listInvitations: async () => ({ ok: false, status: 503, error: "Instance not ready" }),
  revokeInvitation: async () => ({ ok: false, status: 503, error: "Instance not ready" }),
  listUsers: async () => ({ ok: false, status: 503, error: "Instance not ready" }),
  setUserRole: async () => ({ ok: false, status: 503, error: "Instance not ready" }),
  setUserDisabled: async () => ({ ok: false, status: 503, error: "Instance not ready" }),
  getUserCollection: () => null,
  getCollectionOverview: () => ({ ok: false, status: 503, error: "Instance not ready" }),
  createDeck: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  renameDeck: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  moveDeck: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  updateDeckSettings: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  applyPresetToSubdecks: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  unburyDeck: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  previewFilteredDeck: () => ({
    ok: false,
    status: 503,
    error: "Instance not ready",
  }),
  createFilteredDeck: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  updateFilteredDeck: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  rebuildFilteredDeck: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  emptyFilteredDeck: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  deleteFilteredDeck: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  createDeckPreset: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  updateDeckPreset: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  deleteDeckPreset: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  previewDeckPresetReschedule: () => ({
    ok: false,
    status: 503,
    error: "Instance not ready",
  }),
  rescheduleDeckPresetCards: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  trashDeck: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  restoreDeck: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  getNoteDetail: () => ({ ok: false, status: 503, error: "Instance not ready" }),
  updateNote: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  trashNote: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  restoreNote: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  trashCard: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  restoreCard: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  getNoteTypesOverview: () => ({ ok: false, status: 503, error: "Instance not ready" }),
  createNoteType: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  updateNoteType: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  deleteNoteType: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  getCollectionTrash: () => ({ ok: false, status: 503, error: "Instance not ready" }),
  queryCollectionBrowser: () => ({ ok: false, status: 503, error: "Instance not ready" }),
  executeBrowserBulkAction: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  previewBrowserChangeNoteType: () => ({ ok: false, status: 503, error: "Instance not ready" }),
  previewBrowserFindReplace: () => ({ ok: false, status: 503, error: "Instance not ready" }),
  restoreTrashItems: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  purgeTrashItems: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  emptyTrash: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  updateCollectionPreferences: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  checkNoteDuplicate: () => ({ ok: false, status: 503, error: "Instance not ready" }),
  createStandardNote: async () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  executeCollectionCommand: () => ({
    ok: false,
    code: "INVARIANT_VIOLATION",
    message: "Instance not ready",
  }),
  getStudySession: async () => ({ ok: false, status: 503, error: "Instance not ready" }),
  revealStudyCard: async () => ({ ok: false, status: 503, error: "Instance not ready" }),
  rateStudyCard: async () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  applyStudyCardAction: async () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  undoStudyAction: async () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  getStudyCardInfo: () => ({ ok: false, status: 503, error: "Instance not ready" }),
  uploadMediaAsset: async () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  signMediaAssets: () => ({ ok: false, status: 503, error: "Instance not ready" }),
  deleteMediaAsset: () => ({
    ok: false,
    status: 503,
    code: "INVARIANT_VIOLATION",
    error: "Instance not ready",
  }),
  serveSignedMediaRequest: async () =>
    new Response(JSON.stringify({ error: "Instance not ready" }), {
      status: 503,
      headers: {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
      },
    }),
};

export function getGlobalInstanceRuntime(): InstanceRuntimeHandle {
  const holder = globalThis as GlobalWithRuntime;
  return holder[GLOBAL_RUNTIME_KEY] ?? UNREADY_RUNTIME;
}

export function registerGlobalInstanceRuntime(handle: InstanceRuntimeHandle): void {
  const holder = globalThis as GlobalWithRuntime;
  holder[GLOBAL_RUNTIME_KEY] = handle;
}

export function getGlobalReadinessTarget(): ReadinessProbeTarget {
  return getGlobalInstanceRuntime();
}
