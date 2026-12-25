import type { AudioCue } from "@openstudy/card-runtime";
import type { AttemptGradingResult, ReviewRating, StudyDay } from "@openstudy/domain";
import type { ReactNode } from "react";
import type { CommandPaletteItem } from "../lib/command-palette";
import type { CardInfoDetails } from "./card-info-dialog";
import type { CardStageMediaErrorEvent } from "./card-stage";
import type { ResetCardsDialogSubmitPayload } from "./reset-cards-dialog";
import type { SetDueDateDialogSubmitPayload } from "./set-due-date-dialog";

export type ActiveReviewStatus = "active" | "waiting_learning" | "caught_up";

export type ActiveReviewCardAction =
  | "bury_card"
  | "bury_note"
  | "suspend_card"
  | "suspend_note"
  | "trash_note";

export interface ActiveReviewCounts {
  readonly newCount: number;
  readonly learnCount: number;
  readonly dueCount: number;
  readonly totalDue: number;
}

export interface ActiveReviewCardFront {
  readonly cardId: string;
  readonly noteId: string;
  readonly homeDeckPath: string;
  readonly noteTypeName: string;
  readonly templateName: string;
  readonly seed: string;
  readonly frontHtml: string;
  readonly css: string;
  readonly frontAudio?: readonly AudioCue[];
  readonly hasTypeIn: boolean;
  readonly maxAnswerSeconds: number;
}

export interface ActiveReviewRatingPreview {
  readonly rating: ReviewRating;
  readonly label: string;
  readonly intervalKind: "intraday" | "interday" | "exit";
  readonly delayMs: number | null;
  readonly intervalDays: number | null;
  readonly dueAt: number | null;
  readonly dueDay: StudyDay | null;
}

export type ActiveReviewRatingPreviews = Readonly<Record<ReviewRating, ActiveReviewRatingPreview>>;

export interface ActiveReviewRevealState {
  readonly cardId: string;
  readonly backHtml: string;
  readonly backCss: string;
  readonly backAudio?: readonly AudioCue[];
  readonly attemptId: string | null;
  readonly gradingResult: AttemptGradingResult | null;
  readonly ratingPreviews: ActiveReviewRatingPreviews;
}

export interface ActiveReviewUndoSummary {
  readonly id: string;
  readonly label: string;
}

export interface ActiveReviewToast {
  readonly id: string;
  readonly message: string;
  readonly tone: "info" | "warning" | "error";
  readonly canUndo?: boolean;
}

export interface ActiveReviewLiveAnnouncement {
  readonly id: string | number;
  readonly message: string;
}

export interface ActiveReviewProps {
  readonly deckName: string;
  readonly deckPath: string;
  readonly filteredDeckMode?: "reschedule" | "cram" | null;
  readonly studyDay?: StudyDay;
  readonly status: ActiveReviewStatus;
  readonly counts: ActiveReviewCounts;
  readonly totalCardsInDeck: number;
  readonly card: ActiveReviewCardFront | null;
  readonly reveal: ActiveReviewRevealState | null;
  readonly nextWaitingLearningDueAt: number | null;
  readonly waitingLearningCount: number;
  readonly studyEarly?: boolean;
  readonly busy?: boolean;
  readonly undoStack: readonly ActiveReviewUndoSummary[];
  readonly toast?: ActiveReviewToast | null;
  readonly liveAnnouncement?: ActiveReviewLiveAnnouncement | null;
  readonly showRemainingCounts?: boolean;
  readonly showNextIntervals?: boolean;
  readonly defaultShowReviewTimer?: boolean;
  readonly swipeGesturesEnabled?: boolean;
  readonly wakeLockEnabled?: boolean;
  readonly cardInfoOpen?: boolean;
  readonly cardInfo?: CardInfoDetails | null;
  readonly cardInfoLoading?: boolean;
  readonly cardInfoError?: string | null;
  readonly editNoteOpen?: boolean;
  readonly allowedMediaOrigin?: string | null;
  readonly mediaUrls?: Readonly<Record<string, string>>;
  readonly bluetoothKeepAwake?: boolean;
  readonly defaultAutoplayAudio?: boolean;
  readonly onExit: () => void;
  readonly onReveal: (input: {
    readonly cardId: string;
    readonly submittedAnswer?: string;
  }) => Promise<void> | void;
  readonly onRate: (input: {
    readonly cardId: string;
    readonly rating: ReviewRating;
    readonly durationMs: number;
    readonly attemptId: string | null;
  }) => Promise<void> | void;
  readonly onCardAction: (action: ActiveReviewCardAction) => Promise<void> | void;
  readonly onSetDueDate?: (payload: SetDueDateDialogSubmitPayload) => Promise<void> | void;
  readonly onResetCard?: (payload: ResetCardsDialogSubmitPayload) => Promise<void> | void;
  readonly onUndo: () => Promise<void> | void;
  readonly onStudyEarly: () => Promise<void> | void;
  readonly onWaitingDueReached?: () => Promise<void> | void;
  readonly onOpenCardInfo: () => void;
  readonly onCloseCardInfo: () => void;
  readonly onEditNote?: () => void;
  readonly onDismissToast?: () => void;
  readonly onAddNote?: () => void;
  readonly onMediaError?: (event: CardStageMediaErrorEvent) => void;
  readonly onRegisterContextualActions?: (actions: readonly CommandPaletteItem[]) => void;
  /** Optional custom view rendered in place of the default caught-up card (e.g. Deck Overview / All caught up). */
  readonly caughtUpContent?: ReactNode;
}

export function formatTimerClock(totalSeconds: number): string {
  const clamped = Math.max(0, Math.floor(totalSeconds));
  const mins = Math.floor(clamped / 60);
  const secs = clamped % 60;
  return `${String(mins).padStart(2, "0")}:${String(secs).padStart(2, "0")}`;
}
