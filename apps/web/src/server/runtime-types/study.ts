import type { AudioCue } from "@openstudy/card-runtime";
import type {
  AttemptGradingResult,
  CardQueueState,
  LeechAction,
  ReviewKind,
  ReviewRating,
  SchedulingState,
  StudyDay,
} from "@openstudy/domain";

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
  readonly collectionRevision?: number;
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
  readonly admittedCardId?: string;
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
  readonly collectionRevision?: number;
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
      /** Lifts the manual burial from these Cards (`card.unbury`). */
      readonly kind: "unbury";
      readonly cardIds: readonly string[];
    }
  | {
      /** Unsuspends these Cards (`card.unsuspend`). */
      readonly kind: "unsuspend";
      readonly cardIds: readonly string[];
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
