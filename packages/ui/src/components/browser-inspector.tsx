import { resolveCardTemplateName } from "@openstudy/card-runtime";
import type { BrowserInspectorPosition, CardQueueState } from "@openstudy/domain";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { cn } from "../lib/utils";
import type { BrowserInspectorCallbacks, BrowserNoteDetailSnapshot } from "./browser-types";
import { type CardInfoDetails, CardSchedulingInfoPanel } from "./card-scheduling-info-panel";
import { XIcon } from "./icons";
import {
  NoteEditor,
  type NoteEditorSubmitPayload,
  type NoteEditorSubmitResult,
} from "./note-editor";

export type BrowserInspectorTab = "note" | "cards" | "scheduling";

export interface BrowserInspectorSelection {
  readonly noteId: string;
  readonly cardId: string | null;
}

export interface BrowserInspectorProps {
  readonly selection: BrowserInspectorSelection | null;
  readonly visibleOnDesktop: boolean;
  readonly position: BrowserInspectorPosition;
  readonly mobileOpen: boolean;
  readonly callbacks: BrowserInspectorCallbacks;
  readonly onClose: () => void;
  readonly onSelectCardId: (cardId: string) => void;
}

const STATE_LABELS: Readonly<Record<CardQueueState, string>> = {
  new: "New",
  learning: "Learning",
  review: "Review",
  relearning: "Relearning",
};

export function BrowserInspector({
  selection,
  visibleOnDesktop,
  position,
  mobileOpen,
  callbacks,
  onClose,
  onSelectCardId,
}: BrowserInspectorProps) {
  const [activeTab, setActiveTab] = useState<BrowserInspectorTab>("note");
  const [noteDetail, setNoteDetail] = useState<BrowserNoteDetailSnapshot | null>(null);
  const [noteLoading, setNoteLoading] = useState(false);
  const [noteError, setNoteError] = useState<string | null>(null);

  const [cardInfo, setCardInfo] = useState<CardInfoDetails | null>(null);
  const [cardInfoLoading, setCardInfoLoading] = useState(false);
  const [cardInfoError, setCardInfoError] = useState<string | null>(null);
  const [saveNotice, setSaveNotice] = useState<string | null>(null);
  const [editorVersion, setEditorVersion] = useState(0);

  const selectedNoteId = selection?.noteId ?? null;
  const selectedCardId = selection?.cardId ?? null;
  const shouldRender = visibleOnDesktop || (mobileOpen && selection !== null);

  const inspectorSessionRef = useRef(0);
  const activeInspectorRef = useRef({ noteId: selectedNoteId, open: shouldRender });
  activeInspectorRef.current = { noteId: selectedNoteId, open: shouldRender };

  // Load Note detail whenever the selected Note changes or the Inspector reopens
  useEffect(() => {
    inspectorSessionRef.current += 1;
    if (!shouldRender || !selectedNoteId) {
      setNoteDetail(null);
      setNoteError(null);
      setSaveNotice(null);
      return;
    }

    let cancelled = false;
    setNoteLoading(true);
    setNoteError(null);
    setSaveNotice(null);

    void callbacks
      .onLoadNoteDetail(selectedNoteId)
      .then((detail) => {
        if (!cancelled) {
          setNoteDetail(detail);
          setEditorVersion((v) => v + 1);
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setNoteError(error instanceof Error ? error.message : "Could not load Note.");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setNoteLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [shouldRender, selectedNoteId, callbacks.onLoadNoteDetail]);

  const effectiveCardId = useMemo(() => {
    if (selectedCardId) {
      return selectedCardId;
    }
    if (!noteDetail) {
      return null;
    }
    const firstActive = noteDetail.cards.find((c) => c.trashedAt === null);
    return firstActive?.id ?? noteDetail.cards[0]?.id ?? null;
  }, [selectedCardId, noteDetail]);

  // Load Card Info whenever the inspected Card changes (or when Scheduling tab is open)
  useEffect(() => {
    if (!effectiveCardId) {
      setCardInfo(null);
      setCardInfoError(null);
      return;
    }

    let cancelled = false;
    setCardInfoLoading(true);
    setCardInfoError(null);

    void callbacks
      .onLoadCardInfo(effectiveCardId)
      .then((info) => {
        if (!cancelled) {
          setCardInfo(info);
        }
      })
      .catch((error) => {
        if (!cancelled) {
          setCardInfoError(
            error instanceof Error ? error.message : "Could not load Card Scheduling State.",
          );
        }
      })
      .finally(() => {
        if (!cancelled) {
          setCardInfoLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [effectiveCardId, callbacks.onLoadCardInfo]);

  const deckPathById = useMemo(
    () => new Map(callbacks.decks.map((d) => [d.id, d.path])),
    [callbacks.decks],
  );

  const orphanedCardsForEditor = useMemo(() => {
    if (!noteDetail) {
      return [];
    }
    return noteDetail.cards
      .filter((c) => c.trashedAt !== null && c.trashReason === "orphan")
      .map((card) => {
        const tplName = resolveCardTemplateName(noteDetail.noteType, card.generationKey);
        const repsSuffix =
          card.scheduling.reps > 0
            ? ` (${card.scheduling.reps} ${card.scheduling.reps === 1 ? "review" : "reviews"})`
            : "";
        return {
          generationKey: card.generationKey,
          label: `${tplName}${repsSuffix}`,
        };
      });
  }, [noteDetail]);

  const handleSaveNote = useCallback(
    async (payload: NoteEditorSubmitPayload): Promise<NoteEditorSubmitResult> => {
      if (!noteDetail) {
        throw new Error("No Note loaded.");
      }
      const savedNoteId = noteDetail.note.id;
      const saveSession = inspectorSessionRef.current;
      const isStillCurrent = () =>
        activeInspectorRef.current.open &&
        activeInspectorRef.current.noteId === savedNoteId &&
        inspectorSessionRef.current === saveSession;

      setSaveNotice(null);
      const result = await callbacks.onSaveNote(noteDetail, payload);
      if (result.status === "orphan_confirmation_required") {
        return result;
      }
      if (result.status === "stale_refreshed") {
        if (isStillCurrent()) {
          setNoteDetail((prev) => (prev?.note.id === savedNoteId ? result.refreshedDetail : prev));
        }
        throw new Error(result.message);
      }
      if (result.status === "conflict") {
        throw new Error(result.message);
      }
      if (isStillCurrent()) {
        const updatedDetail = result.updatedDetail;
        if (updatedDetail) {
          setNoteDetail((prev) => (prev?.note.id === savedNoteId ? updatedDetail : prev));
          setEditorVersion((v) => v + 1);
        }
        setSaveNotice("Saved Note changes.");
      }
      return result;
    },
    [noteDetail, callbacks.onSaveNote],
  );

  const inspectorContent = (
    <div className="flex h-full min-h-0 flex-col bg-card text-card-foreground">
      {/* Header & Tabs */}
      <div className="flex items-center justify-between gap-2 border-b border-border px-4 py-2.5">
        <div role="tablist" aria-label="Inspector sections" className="flex items-center gap-1">
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "note"}
            data-testid="browser-inspector-tab-note"
            onClick={() => setActiveTab("note")}
            className={cn(
              "min-h-9 rounded-md px-3 text-xs font-medium transition-colors",
              activeTab === "note"
                ? "bg-primary/15 text-primary"
                : "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
            )}
          >
            Note
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "cards"}
            data-testid="browser-inspector-tab-cards"
            onClick={() => setActiveTab("cards")}
            className={cn(
              "min-h-9 rounded-md px-3 text-xs font-medium transition-colors",
              activeTab === "cards"
                ? "bg-primary/15 text-primary"
                : "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
            )}
          >
            Cards{noteDetail ? ` (${noteDetail.cards.length})` : ""}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === "scheduling"}
            data-testid="browser-inspector-tab-scheduling"
            onClick={() => setActiveTab("scheduling")}
            className={cn(
              "min-h-9 rounded-md px-3 text-xs font-medium transition-colors",
              activeTab === "scheduling"
                ? "bg-primary/15 text-primary"
                : "text-muted-foreground hover:bg-accent hover:text-accent-foreground",
            )}
          >
            Scheduling & Reviews
          </button>
        </div>

        <button
          type="button"
          aria-label="Close Inspector"
          data-testid="browser-inspector-close"
          onClick={onClose}
          className="inline-flex h-9 w-9 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground"
        >
          <XIcon className="h-4 w-4" />
        </button>
      </div>

      {/* Body */}
      <div className="min-h-0 flex-1 overflow-y-auto p-4">
        {!selection ? (
          <div
            data-testid="browser-inspector-empty"
            className="flex h-full min-h-40 flex-col items-center justify-center text-center text-sm text-muted-foreground"
          >
            <p className="font-medium text-foreground">No Card or Note selected</p>
            <p className="mt-1 max-w-xs text-xs">
              Select any row in the results table to edit its Note, view generated Cards, or inspect
              FSRS Scheduling State and Review history.
            </p>
          </div>
        ) : activeTab === "note" ? (
          noteLoading ? (
            <p className="py-8 text-center text-sm text-muted-foreground">Loading Note…</p>
          ) : noteError ? (
            <div
              role="alert"
              className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive-text"
            >
              {noteError}
            </div>
          ) : noteDetail ? (
            <div className="space-y-3" data-testid="browser-inspector-note-panel">
              {saveNotice ? (
                <div
                  role="status"
                  data-testid="browser-inspector-save-status"
                  className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-3 py-2 text-xs font-medium text-emerald-700 dark:text-emerald-300"
                >
                  {saveNotice}
                </div>
              ) : null}
              <NoteEditor
                key={`${noteDetail.note.id}-${editorVersion}`}
                mode="edit"
                heading="Edit Note"
                subtitle={`${noteDetail.noteType.name} · ${noteDetail.cards.filter((c) => c.trashedAt === null).length} active ${noteDetail.cards.filter((c) => c.trashedAt === null).length === 1 ? "Card" : "Cards"}`}
                submitLabel="Save Note"
                noteTypes={[noteDetail.noteType]}
                decks={callbacks.decks}
                existingTags={callbacks.existingTags}
                customFieldEditors={callbacks.customFieldEditors}
                initialNote={{
                  id: noteDetail.note.id,
                  noteTypeId: noteDetail.note.noteTypeId,
                  deckId:
                    noteDetail.cards.find((c) => c.trashedAt === null)?.deckId ??
                    noteDetail.cards[0]?.deckId ??
                    callbacks.decks[0]?.id,
                  fields: noteDetail.note.fields,
                  tags: noteDetail.note.tags,
                  orphanedCards: orphanedCardsForEditor,
                }}
                onCheckDuplicate={callbacks.onCheckDuplicate}
                onUploadMedia={callbacks.onUploadMedia}
                onResolveMediaUrls={callbacks.onResolveMediaUrls}
                onSubmit={handleSaveNote}
              />
            </div>
          ) : null
        ) : activeTab === "cards" ? (
          noteLoading ? (
            <p className="py-8 text-center text-sm text-muted-foreground">Loading Cards…</p>
          ) : noteDetail ? (
            <div className="space-y-2.5" data-testid="browser-inspector-cards-panel">
              <p className="text-xs text-muted-foreground">
                Generated Cards for this {noteDetail.noteType.name} Note. Select a Card to inspect
                its FSRS Scheduling State and Review history.
              </p>
              <div className="space-y-2">
                {noteDetail.cards.map((card) => {
                  const templateName = resolveCardTemplateName(
                    noteDetail.noteType,
                    card.generationKey,
                  );
                  const deckPath = deckPathById.get(card.deckId) ?? "Default";
                  const isCurrent = card.id === effectiveCardId;
                  const isOrphaned = card.trashedAt !== null && card.trashReason === "orphan";
                  const isTrashed = card.trashedAt !== null && !isOrphaned;

                  return (
                    <button
                      key={card.id}
                      type="button"
                      data-testid={`browser-inspector-card-item-${card.id}`}
                      onClick={() => {
                        onSelectCardId(card.id);
                        setActiveTab("scheduling");
                      }}
                      className={cn(
                        "flex w-full items-center justify-between gap-3 rounded-xl border p-3 text-left transition-colors",
                        isCurrent
                          ? "border-primary bg-primary/10"
                          : "border-border bg-background/60 hover:bg-accent/60",
                      )}
                    >
                      <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="text-sm font-semibold">{templateName}</span>
                          {isOrphaned ? (
                            <span className="rounded-full bg-amber-500/15 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-300">
                              Orphaned (Trash)
                            </span>
                          ) : isTrashed ? (
                            <span className="rounded-full bg-destructive/15 px-2 py-0.5 text-[11px] font-medium text-destructive-text">
                              Trashed
                            </span>
                          ) : card.scheduling.suspended ? (
                            <span className="rounded-full bg-destructive/15 px-2 py-0.5 text-[11px] font-medium text-destructive-text">
                              Suspended
                            </span>
                          ) : (
                            <span className="rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-secondary-foreground">
                              {STATE_LABELS[card.scheduling.state]}
                            </span>
                          )}
                        </div>
                        <p className="truncate text-xs text-muted-foreground">
                          Home Deck: {deckPath}
                        </p>
                      </div>
                      <div className="shrink-0 text-right font-mono text-xs text-muted-foreground">
                        <div>
                          {card.scheduling.reps} reps · {card.scheduling.lapses} lapses
                        </div>
                        <div>
                          {card.scheduling.dueDay ??
                            (card.scheduling.state === "new"
                              ? `New #${card.scheduling.newPosition}`
                              : "—")}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : null
        ) : (
          <div className="space-y-4" data-testid="browser-inspector-scheduling-panel">
            {/* Allow switching between Cards if Note has > 1 Card */}
            {noteDetail && noteDetail.cards.length > 1 ? (
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-xs font-medium text-muted-foreground">Card:</span>
                {noteDetail.cards.map((card) => {
                  const templateName = resolveCardTemplateName(
                    noteDetail.noteType,
                    card.generationKey,
                  );
                  return (
                    <button
                      key={card.id}
                      type="button"
                      onClick={() => onSelectCardId(card.id)}
                      className={cn(
                        "rounded-md border px-2 py-1 text-xs font-medium transition-colors",
                        card.id === effectiveCardId
                          ? "border-primary bg-primary/15 text-primary"
                          : "border-input bg-background text-muted-foreground hover:bg-accent",
                      )}
                    >
                      {templateName}
                    </button>
                  );
                })}
              </div>
            ) : null}

            {cardInfoLoading ? (
              <p className="py-8 text-center text-sm text-muted-foreground">
                Loading Scheduling State & Reviews…
              </p>
            ) : cardInfoError ? (
              <div
                role="alert"
                className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-3 text-sm text-destructive-text"
              >
                {cardInfoError}
              </div>
            ) : cardInfo ? (
              <CardSchedulingInfoPanel
                info={cardInfo}
                compact={position === "right"}
                headingPrefix="browser-inspector"
              />
            ) : (
              <p className="py-8 text-center text-sm text-muted-foreground">
                No Card available for Scheduling inspection.
              </p>
            )}
          </div>
        )}
      </div>
    </div>
  );

  if (!shouldRender) {
    return null;
  }

  const showOnMobile = mobileOpen && selection !== null;

  return (
    <section
      aria-label="Card and Note Inspector"
      data-testid="browser-inspector"
      data-position={position}
      data-mobile-open={showOnMobile ? "true" : "false"}
      className={cn(
        "min-h-0 shrink-0 overflow-hidden bg-card",
        showOnMobile ? "fixed inset-0 z-50 flex flex-col" : "hidden",
        visibleOnDesktop
          ? position === "right"
            ? "lg:static lg:z-auto lg:flex lg:w-[440px] lg:flex-col lg:border-l lg:border-border xl:w-[500px]"
            : "lg:static lg:z-auto lg:flex lg:h-[360px] lg:flex-col lg:border-t lg:border-border"
          : "lg:hidden",
      )}
    >
      {inspectorContent}
    </section>
  );
}
