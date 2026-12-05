import type { ReviewRating } from "@openstudy/domain";
import { type RefObject, useEffect, useMemo, useRef } from "react";
import type { CommandPaletteItem } from "../lib/command-palette";
import type {
  ActiveReviewCardAction,
  ActiveReviewStatus,
  ActiveReviewUndoSummary,
} from "./active-review-types";
import type { AudioPlayerDockHandle } from "./audio-player-dock";
import type { CardStageHandle } from "./card-stage";
import { type ShortcutBindingSpec, useShortcutBindings } from "./shortcut-provider";

export interface UseActiveReviewShortcutsInput {
  readonly status: ActiveReviewStatus;
  readonly activeCardId: string | null;
  readonly deckPath: string;
  readonly isRevealed: boolean;
  readonly busy: boolean;
  readonly menuOpen: boolean;
  readonly cardInfoOpen: boolean;
  readonly editNoteOpen: boolean;
  readonly hasHintOnActiveFace: boolean;
  readonly hasIoStageOnBack: boolean;
  readonly undoCount: number;
  readonly topUndo: ActiveReviewUndoSummary | null;
  readonly cardStageRef: RefObject<CardStageHandle | null>;
  readonly audioDockRef: RefObject<AudioPlayerDockHandle | null>;
  readonly onCloseMenu: () => void;
  readonly onOpenSetDueDate: () => void;
  readonly onOpenResetCard: () => void;
  readonly onOpenCardInfo: () => void;
  readonly onCloseCardInfo: () => void;
  readonly onEditNote?: () => void;
  readonly hasSetDueDateHandler: boolean;
  readonly hasResetCardHandler: boolean;
  readonly onCardAction: (action: ActiveReviewCardAction) => Promise<void> | void;
  readonly onUndo: () => Promise<void> | void;
  readonly triggerReveal: (explicitSubmission?: string) => void;
  readonly triggerRate: (rating: ReviewRating) => void;
  readonly onRegisterContextualActions?: (actions: readonly CommandPaletteItem[]) => void;
}

export function useActiveReviewShortcuts({
  status,
  activeCardId,
  deckPath,
  isRevealed,
  busy,
  menuOpen,
  cardInfoOpen,
  editNoteOpen,
  hasHintOnActiveFace,
  hasIoStageOnBack,
  undoCount,
  topUndo,
  cardStageRef,
  audioDockRef,
  onCloseMenu,
  onOpenSetDueDate,
  onOpenResetCard,
  onOpenCardInfo,
  onCloseCardInfo,
  onEditNote,
  hasSetDueDateHandler,
  hasResetCardHandler,
  onCardAction,
  onUndo,
  triggerReveal,
  triggerRate,
  onRegisterContextualActions,
}: UseActiveReviewShortcutsInput) {
  const isActiveCardAvailable = status === "active" && Boolean(activeCardId) && !editNoteOpen;

  const studyShortcutBindings = useMemo<readonly ShortcutBindingSpec[]>(
    () => [
      {
        id: "global.escape",
        handler: () => {
          if (menuOpen) {
            onCloseMenu();
            return true;
          }
          return false;
        },
        options: { priority: 60, enabled: menuOpen },
      },
      {
        id: "review.card_info",
        handler: () => {
          if (cardInfoOpen) {
            onCloseCardInfo();
            return true;
          }
          if (!isActiveCardAvailable) {
            return false;
          }
          onOpenCardInfo();
          return true;
        },
        options: { allowInDialog: cardInfoOpen, enabled: cardInfoOpen || isActiveCardAvailable },
      },
      {
        id: "review.undo",
        handler: () => {
          if (busy || undoCount === 0 || editNoteOpen) {
            return false;
          }
          void onUndo();
          return true;
        },
      },
      {
        id: "review.trash_note",
        handler: () => {
          if (!isActiveCardAvailable || busy) {
            return false;
          }
          void onCardAction("trash_note");
          return true;
        },
      },
      {
        id: "review.set_due_date",
        handler: () => {
          if (!isActiveCardAvailable || busy || !hasSetDueDateHandler) {
            return false;
          }
          onCloseMenu();
          onOpenSetDueDate();
          return true;
        },
      },
      {
        id: "review.reset_card",
        handler: () => {
          if (!isActiveCardAvailable || busy || !hasResetCardHandler) {
            return false;
          }
          onCloseMenu();
          onOpenResetCard();
          return true;
        },
      },
      {
        id: "review.edit_note",
        handler: () => {
          if (!isActiveCardAvailable || busy || !onEditNote) {
            return false;
          }
          onCloseMenu();
          onEditNote();
          return true;
        },
      },
      {
        id: "review.reveal_hint",
        handler: () => {
          if (!isActiveCardAvailable) {
            return false;
          }
          cardStageRef.current?.revealNextHint();
          return true;
        },
      },
      {
        id: "review.toggle_io_masks",
        handler: () => {
          // Only consume `G` when an Image Occlusion back face is active;
          // otherwise decline so Global `g d` / `g b` / `g s` / `g y` / `g t` chords work cleanly.
          if (!isActiveCardAvailable || !hasIoStageOnBack) {
            return false;
          }
          cardStageRef.current?.toggleIoMasks();
          return true;
        },
      },
      {
        id: "review.play_pause_audio",
        handler: () => {
          if (!isActiveCardAvailable) {
            return false;
          }
          audioDockRef.current?.togglePlayPause();
          return true;
        },
      },
      {
        id: "review.replay_audio",
        handler: () => {
          if (!isActiveCardAvailable) {
            return false;
          }
          audioDockRef.current?.replay();
          return true;
        },
      },
      {
        id: "review.bury_card",
        handler: () => {
          if (!isActiveCardAvailable || busy) {
            return false;
          }
          void onCardAction("bury_card");
          return true;
        },
      },
      {
        id: "review.bury_note",
        handler: () => {
          if (!isActiveCardAvailable || busy) {
            return false;
          }
          void onCardAction("bury_note");
          return true;
        },
      },
      {
        id: "review.suspend_card",
        handler: () => {
          if (!isActiveCardAvailable || busy) {
            return false;
          }
          void onCardAction("suspend_card");
          return true;
        },
      },
      {
        id: "review.suspend_note",
        handler: () => {
          if (!isActiveCardAvailable || busy) {
            return false;
          }
          void onCardAction("suspend_note");
          return true;
        },
      },
      {
        id: "review.show_or_good",
        handler: () => {
          if (!isActiveCardAvailable || busy) {
            return false;
          }
          if (!isRevealed) {
            triggerReveal();
          } else {
            triggerRate(3);
          }
          return true;
        },
      },
      {
        id: "review.rate_again",
        handler: () => {
          if (!isActiveCardAvailable || !isRevealed || busy) {
            return false;
          }
          triggerRate(1);
          return true;
        },
      },
      {
        id: "review.rate_hard",
        handler: () => {
          if (!isActiveCardAvailable || !isRevealed || busy) {
            return false;
          }
          triggerRate(2);
          return true;
        },
      },
      {
        id: "review.rate_good",
        handler: () => {
          if (!isActiveCardAvailable || !isRevealed || busy) {
            return false;
          }
          triggerRate(3);
          return true;
        },
      },
      {
        id: "review.rate_easy",
        handler: () => {
          if (!isActiveCardAvailable || !isRevealed || busy) {
            return false;
          }
          triggerRate(4);
          return true;
        },
      },
    ],
    [
      menuOpen,
      onCloseMenu,
      cardInfoOpen,
      onCloseCardInfo,
      isActiveCardAvailable,
      onOpenCardInfo,
      busy,
      undoCount,
      editNoteOpen,
      onUndo,
      onCardAction,
      hasSetDueDateHandler,
      onOpenSetDueDate,
      hasResetCardHandler,
      onOpenResetCard,
      onEditNote,
      cardStageRef,
      audioDockRef,
      hasIoStageOnBack,
      isRevealed,
      triggerReveal,
      triggerRate,
    ],
  );

  const { dispatchExternalShortcut } = useShortcutBindings(studyShortcutBindings, true);

  // Keep latest callbacks in refs so publishing contextual Command Palette actions never triggers render loops
  const contextualCallbacksRef = useRef({
    onRegisterContextualActions,
    triggerReveal,
    triggerRate,
    onEditNote,
    onOpenCardInfo,
    onCardAction,
    onUndo,
    onOpenSetDueDate,
    onOpenResetCard,
  });
  contextualCallbacksRef.current = {
    onRegisterContextualActions,
    triggerReveal,
    triggerRate,
    onEditNote,
    onOpenCardInfo,
    onCardAction,
    onUndo,
    onOpenSetDueDate,
    onOpenResetCard,
  };

  const hasContextualRegistry = Boolean(onRegisterContextualActions);
  const hasEditNoteHandler = Boolean(onEditNote);
  const topUndoId = topUndo?.id ?? null;
  const topUndoLabel = topUndo?.label ?? null;

  // Publish live contextual study actions to the Command Palette while Active Review is mounted
  useEffect(() => {
    const register = contextualCallbacksRef.current.onRegisterContextualActions;
    if (!hasContextualRegistry || !register) {
      return;
    }
    const actions: CommandPaletteItem[] = [];
    if (status === "active" && activeCardId) {
      actions.push({
        id: "study.show-or-good",
        group: "study",
        label: isRevealed ? "Rate Good" : "Show Answer",
        subtitle: deckPath,
        shortcutId: "review.show_or_good",
        disabled: busy,
        onSelect: () => {
          if (!isRevealed) {
            contextualCallbacksRef.current.triggerReveal();
          } else {
            contextualCallbacksRef.current.triggerRate(3);
          }
        },
      });
      if (hasHintOnActiveFace) {
        actions.push({
          id: "study.reveal-hint",
          group: "study",
          label: "Reveal next hint",
          subtitle: "Show next hidden hint on Card",
          shortcutId: "review.reveal_hint",
          onSelect: () => cardStageRef.current?.revealNextHint(),
        });
      }
      if (hasIoStageOnBack) {
        actions.push({
          id: "study.toggle-io-masks",
          group: "study",
          label: "Toggle Image Occlusion masks",
          subtitle: "Peek behind masks on this Card",
          shortcutId: "review.toggle_io_masks",
          onSelect: () => cardStageRef.current?.toggleIoMasks(),
        });
      }
      if (hasEditNoteHandler) {
        actions.push({
          id: "study.edit-note",
          group: "study",
          label: "Edit Note",
          subtitle: "Edit active Note without leaving review",
          shortcutId: "review.edit_note",
          disabled: busy,
          onSelect: () => contextualCallbacksRef.current.onEditNote?.(),
        });
      }
      actions.push({
        id: "study.card-info",
        group: "study",
        label: "Card Info",
        subtitle: "Inspect FSRS Scheduling State & Review history",
        shortcutId: "review.card_info",
        onSelect: () => contextualCallbacksRef.current.onOpenCardInfo(),
      });
      if (hasSetDueDateHandler) {
        actions.push({
          id: "study.set-due-date",
          group: "study",
          label: "Set Due Date…",
          subtitle: "Manually schedule this Card",
          shortcutId: "review.set_due_date",
          disabled: busy,
          onSelect: () => contextualCallbacksRef.current.onOpenSetDueDate(),
        });
      }
      if (hasResetCardHandler) {
        actions.push({
          id: "study.reset-card",
          group: "study",
          label: "Reset / Forget Card…",
          subtitle: "Reset Card to New while preserving Reviews",
          shortcutId: "review.reset_card",
          disabled: busy,
          onSelect: () => contextualCallbacksRef.current.onOpenResetCard(),
        });
      }
      actions.push(
        {
          id: "study.bury-card",
          group: "study",
          label: "Bury Card",
          subtitle: "Hide Card until next Study Day",
          shortcutId: "review.bury_card",
          disabled: busy,
          onSelect: () => void contextualCallbacksRef.current.onCardAction("bury_card"),
        },
        {
          id: "study.suspend-card",
          group: "study",
          label: "Suspend Card",
          subtitle: "Remove Card from study queue until unsuspended",
          shortcutId: "review.suspend_card",
          disabled: busy,
          onSelect: () => void contextualCallbacksRef.current.onCardAction("suspend_card"),
        },
      );
    }
    if (topUndoId && topUndoLabel) {
      actions.push({
        id: "study.undo",
        group: "study",
        label: topUndoLabel,
        subtitle: "Undo last study action",
        shortcutId: "review.undo",
        disabled: busy,
        onSelect: () => void contextualCallbacksRef.current.onUndo(),
      });
    }
    register(actions);
  }, [
    hasContextualRegistry,
    status,
    activeCardId,
    isRevealed,
    deckPath,
    busy,
    hasHintOnActiveFace,
    hasIoStageOnBack,
    hasEditNoteHandler,
    hasSetDueDateHandler,
    hasResetCardHandler,
    topUndoId,
    topUndoLabel,
    cardStageRef,
  ]);

  useEffect(() => {
    return () => {
      contextualCallbacksRef.current.onRegisterContextualActions?.([]);
    };
  }, []);

  return { dispatchExternalShortcut };
}
