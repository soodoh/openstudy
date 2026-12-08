import type {
  Card,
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
  DomainCommandErrorCode,
  DomainCommandReceipt,
  ExamDeadline,
  FilteredDeck,
  FilteredDeckCramDelays,
  FilteredDeckFilter,
  MediaAsset,
  Note,
  NoteFieldDefinition,
  NoteType,
  NoteTypeKind,
  OrphanConfirmationImpact,
  RescheduleMode,
  SearchDiagnostic,
  StudyDay,
} from "@openstudy/domain";
import type { StudyQueueCounts } from "./study";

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

/** Changes any of a Deck's name, parent, Deck Preset, and overrides, all or nothing. */
export interface PatchDeckRequest {
  readonly deckId: string;
  readonly name?: string;
  /** Present (a string or null) moves the Deck; absent keeps its parent. */
  readonly parentDeckId?: string | null;
  readonly presetId?: string;
  readonly overrides?: DeckOverrides;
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
