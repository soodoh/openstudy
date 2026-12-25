export type StudyDay = string;

export interface CollectionPreferences {
  readonly timezone: string;
  readonly timezoneAutomatic: boolean;
  readonly dayRolloverHour: number;
}

export interface CleanupPreferences {
  readonly trashRetentionDays: number;
  readonly unusedMediaCleanupEnabled: boolean;
  readonly unusedMediaCleanupHour: number;
  readonly unusedMediaGraceHours: number;
}

export type BrowserMode = "cards" | "notes";
export type BrowserSortDirection = "asc" | "desc";
export type BrowserInspectorPosition = "right" | "bottom";

export type BrowserCardColumnKey =
  | "sortField"
  | "templateName"
  | "homeDeck"
  | "due"
  | "state"
  | "intervalStability"
  | "lapses"
  | "tags"
  | "difficulty"
  | "retrievability"
  | "reps"
  | "noteType"
  | "createdAt"
  | "updatedAt";

export type BrowserNoteColumnKey =
  | "sortField"
  | "noteType"
  | "cardCount"
  | "tags"
  | "updatedAt"
  | "homeDecks"
  | "createdAt";

export interface BrowserPreferences {
  readonly cardsVisibleColumns: readonly BrowserCardColumnKey[];
  readonly notesVisibleColumns: readonly BrowserNoteColumnKey[];
  readonly cardsSortBy: BrowserCardColumnKey;
  readonly cardsSortDirection: BrowserSortDirection;
  readonly notesSortBy: BrowserNoteColumnKey;
  readonly notesSortDirection: BrowserSortDirection;
  readonly inspectorPosition: BrowserInspectorPosition;
}

export type BrowserPreferencesPatch = Partial<BrowserPreferences>;

export interface StudyPreferences {
  readonly showRemainingCounts: boolean;
  readonly showNextIntervals: boolean;
  readonly showReviewTimer: boolean;
  readonly swipeGesturesEnabled: boolean;
  readonly wakeLockEnabled: boolean;
}

export type StudyPreferencesPatch = Partial<StudyPreferences>;

export interface CollectionUiPreferences {
  readonly browser: BrowserPreferences;
  readonly study: StudyPreferences;
}

export interface CollectionUiPreferencesPatch {
  readonly browser?: BrowserPreferencesPatch;
  readonly study?: StudyPreferencesPatch;
}

export interface Collection extends CollectionPreferences, CleanupPreferences {
  readonly id: string;
  readonly userId: string;
  readonly uiPreferences: CollectionUiPreferences;
  readonly revision: number;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface ExamDeadline {
  readonly targetDate: StudyDay;
  readonly leadTimeDays: number;
}

export interface DeckDailyLimitOverride {
  readonly newPerDay?: number | null;
  readonly reviewsPerDay?: number | null;
  readonly studyDay?: StudyDay | null;
}

export interface DeckOverrides {
  readonly dailyLimits?: DeckDailyLimitOverride | null;
  readonly todayDailyLimits?: (DeckDailyLimitOverride & { readonly studyDay: StudyDay }) | null;
  readonly desiredRetention?: number | null;
  readonly examDeadline?: ExamDeadline | null;
}

export interface Deck {
  readonly id: string;
  readonly collectionId: string;
  readonly parentDeckId: string | null;
  readonly name: string;
  readonly presetId: string;
  readonly isDefault: boolean;
  readonly overrides: DeckOverrides;
  readonly trashedAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export type FilteredDeckSortOrder =
  | "order_due"
  | "oldest_seen_first"
  | "random"
  | "increasing_intervals"
  | "decreasing_intervals"
  | "most_lapses"
  | "order_added"
  | "latest_added_first"
  | "relative_overdueness";

export interface FilteredDeckFilter {
  readonly search: string;
  readonly limit: number;
  readonly order: FilteredDeckSortOrder;
}

export interface FilteredDeckCramDelays {
  readonly againMinutes: number;
  readonly hardMinutes: number;
  readonly goodMinutes: number;
}

export interface FilteredDeck {
  readonly id: string;
  readonly collectionId: string;
  readonly name: string;
  readonly filters: readonly FilteredDeckFilter[];
  readonly reschedule: boolean;
  readonly cramDelays: FilteredDeckCramDelays;
  readonly lastBuiltAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export type NewCardMix = "after_reviews" | "before_reviews" | "mix";
export type NewSortOrder = "sequential" | "random";
export type ReviewSortOrder =
  | "due_then_random"
  | "due_then_descending_retrievability"
  | "due_then_ascending_retrievability"
  | "ascending_intervals"
  | "descending_intervals"
  | "random";
export type RescheduleMode = "memory_state" | "replay_history";
export type LeechAction = "suspend" | "tag_only";

export interface EasyDaysWeights {
  readonly sun: number;
  readonly mon: number;
  readonly tue: number;
  readonly wed: number;
  readonly thu: number;
  readonly fri: number;
  readonly sat: number;
}

export interface DeckPresetConfig {
  readonly fsrsWeights: readonly number[];
  readonly desiredRetention: number;
  readonly maximumInterval: number;
  readonly enableShortTerm: boolean;
  readonly newPerDay: number;
  readonly reviewsPerDay: number;
  readonly newCardsIgnoreReviewLimit: boolean;
  readonly learningStepsMinutes: readonly number[];
  readonly relearningStepsMinutes: readonly number[];
  readonly learnAheadMinutes: number;
  readonly newCardMix: NewCardMix;
  readonly newSortOrder: NewSortOrder;
  readonly reviewSortOrder: ReviewSortOrder;
  readonly buryNewSiblings: boolean;
  readonly buryReviewSiblings: boolean;
  readonly buryInterdayLearningSiblings: boolean;
  readonly leechThreshold: number;
  readonly leechAction: LeechAction;
  readonly maxAnswerSeconds: number;
  readonly easyDays: EasyDaysWeights;
}

export interface DeckPreset {
  readonly id: string;
  readonly collectionId: string;
  readonly name: string;
  readonly isDefault: boolean;
  readonly config: DeckPresetConfig;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export type NoteTypeKind = "standard" | "cloze" | "image_occlusion" | "programmable";

export type BuiltInNoteTypeKind =
  | "basic"
  | "basic_reversed"
  | "basic_optional_reversed"
  | "basic_type_in"
  | "cloze"
  | "image_occlusion";

export type StandardBuiltInNoteTypeKind =
  | "basic"
  | "basic_reversed"
  | "basic_optional_reversed"
  | "basic_type_in";

export type NoteFieldKind = "rich_text" | "plain_text" | "cloze_text" | "image_occlusion";

export interface NoteFieldDefinition {
  readonly id: string;
  readonly name: string;
  readonly kind: NoteFieldKind;
  readonly ordinal: number;
  readonly sticky: boolean;
  readonly rtl: boolean;
  readonly isSortField?: boolean;
}

export interface CardTemplate {
  readonly id: string;
  readonly noteTypeId: string;
  readonly name: string;
  readonly ordinal: number;
  readonly frontTemplate: string;
  readonly backTemplate: string;
  readonly deckOverrideId: string | null;
}

export interface NoteType {
  readonly id: string;
  readonly collectionId: string;
  readonly name: string;
  readonly kind: NoteTypeKind;
  readonly builtInKind: BuiltInNoteTypeKind | null;
  readonly css: string;
  readonly fields: readonly NoteFieldDefinition[];
  readonly cardTemplates: readonly CardTemplate[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface Note {
  readonly id: string;
  readonly collectionId: string;
  readonly noteTypeId: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly sortFieldNormalized: string;
  readonly tags: readonly string[];
  readonly trashedAt: number | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface Tag {
  readonly id: string;
  readonly collectionId: string;
  readonly name: string;
  readonly nameNormalized: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface MediaAsset {
  readonly id: string;
  readonly collectionId: string;
  readonly originalFilename: string;
  readonly mimeType: string;
  readonly byteSize: number;
  readonly sha256: string;
  readonly isStaticTemplateAsset: boolean;
  readonly createdAt: number;
}

export type CardQueueState = "new" | "learning" | "review" | "relearning";
export type BuryKind = "manual" | "sibling";

export interface SchedulingState {
  readonly state: CardQueueState;
  readonly dueAt: number | null;
  readonly dueDay: StudyDay | null;
  readonly newPosition: number;
  readonly stepIndex: number | null;
  readonly stability: number | null;
  readonly difficulty: number | null;
  readonly reps: number;
  readonly lapses: number;
  readonly scheduledDays: number | null;
  readonly lastReviewAt: number | null;
  readonly lastReviewStudyDay: StudyDay | null;
  readonly suspended: boolean;
  readonly buriedUntilDay: StudyDay | null;
  readonly buryKind: BuryKind | null;
  readonly filteredDeckId: string | null;
  readonly filteredOrder: number | null;
  readonly filteredCramDueAt: number | null;
}

export type CardTrashReason = "manual" | "note" | "deck" | "orphan";

export interface Card {
  readonly id: string;
  readonly collectionId: string;
  readonly noteId: string;
  readonly generationKey: string;
  readonly deckId: string;
  readonly scheduling: SchedulingState;
  readonly trashedAt: number | null;
  readonly trashReason: CardTrashReason | null;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface AttemptDiffSegment {
  readonly kind: "good" | "bad" | "missed";
  readonly text: string;
}

export interface AttemptGradingResult {
  readonly passed: boolean;
  readonly expected: string;
  readonly submitted: string;
  readonly segments?: readonly AttemptDiffSegment[];
  readonly details?: Readonly<Record<string, unknown>>;
}

export interface Attempt {
  readonly id: string;
  readonly collectionId: string;
  readonly cardId: string | null;
  readonly seed: string;
  readonly submittedAnswer: string;
  readonly gradingResult: AttemptGradingResult;
  readonly createdAt: number;
}

export type ReviewKind = "learn" | "review" | "relearn" | "cram" | "manual" | "rescheduled";
export type ReviewRating = 1 | 2 | 3 | 4;

export const RATING_LABELS: Readonly<Record<ReviewRating, string>> = {
  1: "Again",
  2: "Hard",
  3: "Good",
  4: "Easy",
};

export interface ReviewStateBeforeSnapshot {
  readonly scheduling: SchedulingState;
  readonly buriedSiblingIds: readonly string[];
  readonly addedLeechTag: boolean;
}

export interface Review {
  readonly id: string;
  readonly collectionId: string;
  readonly cardId: string | null;
  readonly attemptId: string | null;
  readonly reviewedAt: number;
  readonly studyDay: StudyDay;
  readonly kind: ReviewKind;
  readonly rating: ReviewRating | null;
  readonly durationMs: number;
  readonly cardStateBefore: CardQueueState | null;
  readonly scheduledDaysBefore: number | null;
  readonly elapsedDays: number | null;
  readonly undoneAt: number | null;
  readonly stateBefore: ReviewStateBeforeSnapshot | null;
}

export function createInitialSchedulingState(newPosition = 0): SchedulingState {
  return {
    state: "new",
    dueAt: null,
    dueDay: null,
    newPosition,
    stepIndex: null,
    stability: null,
    difficulty: null,
    reps: 0,
    lapses: 0,
    scheduledDays: null,
    lastReviewAt: null,
    lastReviewStudyDay: null,
    suspended: false,
    buriedUntilDay: null,
    buryKind: null,
    filteredDeckId: null,
    filteredOrder: null,
    filteredCramDueAt: null,
  };
}
