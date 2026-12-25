import { cardRuntime } from "@openstudy/card-runtime";
import {
  DEFAULT_STANDARD_CARD_CSS,
  type NoteType,
  STANDARD_BUILTIN_NOTE_TYPES,
} from "@openstudy/domain";
import { useCallback, useState } from "react";
import {
  ActiveReview,
  type ActiveReviewCardFront,
  type ActiveReviewRevealState,
} from "./active-review";
import { EditNoteDrawer } from "./edit-note-drawer";
import { NoteEditor, type NoteEditorDeckOption, type NoteEditorSubmitPayload } from "./note-editor";
import { NoteEditorOrphanDialog } from "./note-editor-orphan-dialog";
import type { NoteEditorUploadedMedia } from "./rich-text-field-editor";

const STORY_NOTE_TYPES: readonly NoteType[] = [
  ...STANDARD_BUILTIN_NOTE_TYPES.map((spec, idx) => ({
    id: `nt-${spec.builtInKind}`,
    collectionId: "col-story",
    name: spec.name,
    kind: spec.kind,
    builtInKind: spec.builtInKind,
    css: DEFAULT_STANDARD_CARD_CSS,
    fields: spec.fields.map((field, fIdx) => ({
      id: `f-${spec.builtInKind}-${fIdx}`,
      name: field.name,
      kind: field.kind,
      ordinal: fIdx,
      sticky: field.sticky,
      rtl: field.rtl,
      isSortField: field.isSortField,
    })),
    cardTemplates: spec.cardTemplates.map((tpl, tIdx) => ({
      id: `tpl-${spec.builtInKind}-${tIdx}`,
      noteTypeId: `nt-${spec.builtInKind}`,
      name: tpl.name,
      ordinal: tIdx,
      frontTemplate: tpl.frontTemplate,
      backTemplate: tpl.backTemplate,
      deckOverrideId: null,
    })),
    createdAt: 1_700_000_000_000 + idx,
    updatedAt: 1_700_000_000_000 + idx,
  })),
  {
    id: "nt-cloze",
    collectionId: "col-story",
    name: "Cloze",
    kind: "cloze",
    builtInKind: "cloze",
    css: DEFAULT_STANDARD_CARD_CSS,
    fields: [
      {
        id: "f-cloze-0",
        name: "Text",
        kind: "cloze_text",
        ordinal: 0,
        sticky: false,
        rtl: false,
        isSortField: true,
      },
      {
        id: "f-cloze-1",
        name: "Back Extra",
        kind: "rich_text",
        ordinal: 1,
        sticky: false,
        rtl: false,
        isSortField: false,
      },
    ],
    cardTemplates: [
      {
        id: "tpl-cloze-0",
        noteTypeId: "nt-cloze",
        name: "Cloze",
        ordinal: 0,
        frontTemplate: "{{cloze:Text}}",
        backTemplate: "{{cloze:Text}}<br>\n{{Back Extra}}",
        deckOverrideId: null,
      },
    ],
    createdAt: 1_700_000_000_010,
    updatedAt: 1_700_000_000_010,
  },
];

const STORY_DECKS: readonly NoteEditorDeckOption[] = [
  { id: "deck-default", name: "Default", path: "Default" },
  { id: "deck-sci", name: "Science", path: "Science" },
];

// Minimal 1x1 blue PNG data URL for offline deterministic story previews
const SAMPLE_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAADElEQVR4nGNgYPgPAAEDAQAIicLsAAAAAElFTkSuQmCC";

function createFileDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ""));
    reader.onerror = () => reject(new Error("Could not read file."));
    reader.readAsDataURL(file);
  });
}

export function TipTapCreateAndMedia() {
  const [submissions, setSubmissions] = useState<readonly NoteEditorSubmitPayload[]>([]);
  const [uploadCount, setUploadCount] = useState(0);

  const handleUploadMedia = useCallback(
    async (file: File): Promise<NoteEditorUploadedMedia> => {
      const nextNum = uploadCount + 1;
      setUploadCount(nextNum);
      const id = `media-${nextNum}`;
      const dataUrl = await createFileDataUrl(file);
      return {
        mediaAssetId: id,
        uri: `openstudy-media://${id}`,
        url: dataUrl,
        expiresAt: Date.now() + 900_000,
        mimeType: file.type || "image/png",
        originalFilename: file.name || `upload-${nextNum}.png`,
      };
    },
    [uploadCount],
  );

  const last = submissions[submissions.length - 1];

  return (
    <div className="mx-auto max-w-5xl p-4">
      <div className="mb-3 flex flex-wrap gap-3 text-xs text-muted-foreground">
        <span>
          Submitted: <strong data-testid="submitted-count">{submissions.length}</strong>
        </span>
        <span>
          Uploads: <strong data-testid="uploaded-count">{uploadCount}</strong>
        </span>
        {last ? (
          <code data-testid="last-submitted-fields" className="break-all">
            {JSON.stringify(last.fields)}
          </code>
        ) : null}
      </div>

      <NoteEditor
        mode="create"
        noteTypes={STORY_NOTE_TYPES}
        decks={STORY_DECKS}
        existingTags={["science::chemistry", "science::biology"]}
        initialDeckId="deck-sci"
        onUploadMedia={handleUploadMedia}
        onSubmit={async (payload) => {
          setSubmissions((prev) => [...prev, payload]);
          const noteType = STORY_NOTE_TYPES.find((nt) => nt.id === payload.noteTypeId);
          const specs = noteType
            ? await cardRuntime.listCards(noteType, { fields: payload.fields })
            : [];
          return {
            status: "saved",
            noteId: `note-${submissions.length + 1}`,
            cardCount: specs.length,
            deckPath: "Science",
          };
        }}
      />
    </div>
  );
}

export function EditWithOrphanConfirmation() {
  const [savedFields, setSavedFields] = useState<Record<string, string>>({
    Text: '<p>{{c1::Paris}} is the capital of {{c2::France}} <img src="openstudy-media://existing-img" alt="map.png"></p>',
    "Back Extra": "<p>European geography</p>",
  });
  const [confirmedCount, setConfirmedCount] = useState(0);

  return (
    <div className="mx-auto max-w-5xl p-4">
      <div className="mb-3 flex flex-wrap gap-3 text-xs text-muted-foreground">
        <span>
          Confirmed orphan saves:{" "}
          <strong data-testid="orphan-confirmed-count">{confirmedCount}</strong>
        </span>
        <code data-testid="saved-fields">{JSON.stringify(savedFields)}</code>
      </div>

      <NoteEditor
        mode="edit"
        noteTypes={STORY_NOTE_TYPES}
        decks={STORY_DECKS}
        initialNote={{
          id: "note-edit-1",
          noteTypeId: "nt-cloze",
          deckId: "deck-sci",
          fields: savedFields,
          tags: ["geo::europe"],
        }}
        onResolveMediaUrls={async (ids) => {
          const urls: Record<string, string> = {};
          const mimeTypes: Record<string, string> = {};
          for (const id of ids) {
            if (id === "existing-img") {
              urls[id] = SAMPLE_PNG_DATA_URL;
              mimeTypes[id] = "image/png";
            }
          }
          return { urls, mimeTypes };
        }}
        onSubmit={async (payload) => {
          const hasC1 = (payload.fields.Text ?? "").includes("c1::");
          if (!hasC1 && !payload.confirmOrphanCards) {
            return {
              status: "orphan_confirmation_required",
              impact: {
                kind: "orphan_cards_confirmation_required",
                affectedCount: 1,
                affectedCards: [
                  {
                    cardId: "card-c1",
                    noteId: "note-edit-1",
                    generationKey: "c1",
                    templateName: "Cloze 1",
                    deckId: "deck-sci",
                  },
                ],
              },
            };
          }
          if (payload.confirmOrphanCards) {
            setConfirmedCount((c) => c + 1);
          }
          setSavedFields({ ...payload.fields });
          return {
            status: "saved",
            noteId: "note-edit-1",
            cardCount: hasC1 ? 2 : 1,
          };
        }}
      />
    </div>
  );
}

export function EditWithOrphanConfirmationError() {
  return (
    <div className="mx-auto max-w-5xl p-4">
      <NoteEditor
        mode="edit"
        noteTypes={STORY_NOTE_TYPES}
        decks={STORY_DECKS}
        initialNote={{
          id: "note-edit-error-1",
          noteTypeId: "nt-cloze",
          deckId: "deck-sci",
          fields: {
            Text: "<p>{{c1::Paris}} is the capital of {{c2::France}}</p>",
            "Back Extra": "<p>European geography</p>",
          },
          tags: ["geo::europe"],
        }}
        onSubmit={async (payload) => {
          const hasC1 = (payload.fields.Text ?? "").includes("c1::");
          if (!hasC1 && !payload.confirmOrphanCards) {
            return {
              status: "orphan_confirmation_required",
              impact: {
                kind: "orphan_cards_confirmation_required",
                affectedCount: 1,
                affectedCards: [
                  {
                    cardId: "card-c1",
                    noteId: "note-edit-error-1",
                    generationKey: "c1",
                    templateName: "Cloze 1",
                    deckId: "deck-sci",
                  },
                ],
              },
            };
          }
          throw new Error("Simulated save failure after confirmation.");
        }}
      />
    </div>
  );
}

const RATING_PREVIEWS = {
  1: {
    rating: 1 as const,
    label: "1m",
    intervalKind: "intraday" as const,
    delayMs: 60_000,
    intervalDays: null,
    dueAt: null,
    dueDay: null,
  },
  2: {
    rating: 2 as const,
    label: "6m",
    intervalKind: "intraday" as const,
    delayMs: 360_000,
    intervalDays: null,
    dueAt: null,
    dueDay: null,
  },
  3: {
    rating: 3 as const,
    label: "10m",
    intervalKind: "intraday" as const,
    delayMs: 600_000,
    intervalDays: null,
    dueAt: null,
    dueDay: null,
  },
  4: {
    rating: 4 as const,
    label: "4d",
    intervalKind: "interday" as const,
    delayMs: null,
    intervalDays: 4,
    dueAt: null,
    dueDay: null,
  },
};

export function EditInReviewDrawer() {
  const clozeNoteType = STORY_NOTE_TYPES.find((nt) => nt.id === "nt-cloze");
  if (!clozeNoteType) {
    throw new Error("Expected Cloze Note Type in story fixtures.");
  }
  const [noteFields, setNoteFields] = useState<Record<string, string>>({
    Text: "<p>{{c1::Mitochondria}} is the powerhouse of the {{c2::cell}}.</p>",
    "Back Extra": "<p>Produces ATP</p>",
  });
  const [noteTags, setNoteTags] = useState<readonly string[]>(["bio"]);
  const [activeKey, setActiveKey] = useState<"c1" | "c2">("c1");
  const [revealed, setRevealed] = useState(false);
  const [editOpen, setEditOpen] = useState(false);
  const [toast, setToast] = useState<{ id: string; message: string; tone: "info" } | null>(null);

  const [cardFront, setCardFront] = useState<ActiveReviewCardFront>({
    cardId: "card-c1",
    noteId: "note-bio-1",
    homeDeckPath: "Science",
    noteTypeName: "Cloze",
    templateName: "Cloze 1",
    seed: "card-c1:0",
    frontHtml: '<p><span class="cloze">[...]</span> is the powerhouse of the cell.</p>',
    css: DEFAULT_STANDARD_CARD_CSS,
    hasTypeIn: false,
    maxAnswerSeconds: 60,
  });
  const [revealState, setRevealState] = useState<ActiveReviewRevealState | null>(null);

  const rebuildCardFaces = useCallback(
    async (
      fields: Record<string, string>,
      tags: readonly string[],
      key: "c1" | "c2",
      isRevealedNow: boolean,
    ) => {
      const prepared = await cardRuntime.prepare({
        noteType: clozeNoteType,
        note: { fields, tags },
        generationKey: key,
        deckContext: { deckPath: "Science", subdeckName: "Science" },
        seed: `card-${key}:0`,
      });
      setCardFront({
        cardId: `card-${key}`,
        noteId: "note-bio-1",
        homeDeckPath: "Science",
        noteTypeName: "Cloze",
        templateName: prepared.templateName,
        seed: prepared.seed,
        frontHtml: prepared.front.html,
        css: prepared.front.css,
        hasTypeIn: prepared.front.hasTypeIn,
        maxAnswerSeconds: 60,
      });
      if (isRevealedNow) {
        setRevealState({
          cardId: `card-${key}`,
          backHtml: prepared.back.html,
          backCss: prepared.back.css,
          attemptId: null,
          gradingResult: null,
          ratingPreviews: RATING_PREVIEWS,
        });
      } else {
        setRevealState(null);
      }
    },
    [clozeNoteType],
  );

  return (
    <div className="relative min-h-screen">
      <ActiveReview
        deckName="Science"
        deckPath="Science"
        status="active"
        counts={{
          newCount: activeKey === "c1" ? 2 : 1,
          learnCount: 0,
          dueCount: 0,
          totalDue: activeKey === "c1" ? 2 : 1,
        }}
        totalCardsInDeck={activeKey === "c1" ? 2 : 1}
        card={cardFront}
        reveal={revealed ? revealState : null}
        nextWaitingLearningDueAt={null}
        waitingLearningCount={0}
        undoStack={[{ id: "undo-1", label: "Undo previous review" }]}
        toast={toast}
        editNoteOpen={editOpen}
        onExit={() => {}}
        onReveal={async () => {
          setRevealed(true);
          await rebuildCardFaces(noteFields, noteTags, activeKey, true);
        }}
        onRate={() => {}}
        onCardAction={() => {}}
        onUndo={() => {}}
        onStudyEarly={() => {}}
        onOpenCardInfo={() => {}}
        onCloseCardInfo={() => {}}
        onEditNote={() => setEditOpen(true)}
        onDismissToast={() => setToast(null)}
      />

      <EditNoteDrawer open={editOpen} onClose={() => setEditOpen(false)}>
        <NoteEditor
          mode="edit"
          layout="stacked"
          noteTypes={STORY_NOTE_TYPES}
          decks={STORY_DECKS}
          initialNote={{
            id: "note-bio-1",
            noteTypeId: "nt-cloze",
            deckId: "deck-sci",
            fields: noteFields,
            tags: noteTags,
          }}
          onClose={() => setEditOpen(false)}
          onSubmit={async (payload) => {
            const specs = await cardRuntime.listCards(clozeNoteType, { fields: payload.fields });
            const activeStillExists = specs.some((s) => s.generationKey === activeKey);

            if (!activeStillExists && !payload.confirmOrphanCards) {
              return {
                status: "orphan_confirmation_required",
                impact: {
                  kind: "orphan_cards_confirmation_required",
                  affectedCount: 1,
                  affectedCards: [
                    {
                      cardId: `card-${activeKey}`,
                      noteId: "note-bio-1",
                      generationKey: activeKey,
                      templateName: activeKey === "c1" ? "Cloze 1" : "Cloze 2",
                      deckId: "deck-sci",
                    },
                  ],
                },
              };
            }

            const nextFields = { ...payload.fields };
            setNoteFields(nextFields);
            setNoteTags(payload.tags);
            setEditOpen(false);

            if (activeStillExists) {
              await rebuildCardFaces(nextFields, payload.tags, activeKey, revealed);
              setToast({ id: `t-${Date.now()}`, message: "Saved Note changes.", tone: "info" });
            } else {
              // Active Card was orphaned -> cleanly advance to Cloze 2 without resetting undo stack
              setActiveKey("c2");
              setRevealed(false);
              await rebuildCardFaces(nextFields, payload.tags, "c2", false);
              setToast({
                id: `t-${Date.now()}`,
                message: "Saved Note. Orphaned Card moved to Trash; advanced to next Card.",
                tone: "info",
              });
            }

            return {
              status: "saved",
              noteId: "note-bio-1",
              cardCount: specs.length,
            };
          }}
        />
      </EditNoteDrawer>
    </div>
  );
}

export function EditInReviewPresignedVideoPreview() {
  const [resolveCalls, setResolveCalls] = useState<string[]>([]);

  return (
    <div className="mx-auto max-w-5xl space-y-3 p-4">
      <div data-testid="video-resolve-calls" className="text-xs text-muted-foreground">
        {resolveCalls.join(",")}
      </div>
      <NoteEditor
        mode="edit"
        layout="stacked"
        noteTypes={STORY_NOTE_TYPES}
        decks={STORY_DECKS}
        initialMediaUrls={{
          "video-clip-1": "data:video/mp4;base64,AAAA",
        }}
        initialNote={{
          id: "note-video-1",
          noteTypeId: "nt-basic",
          deckId: "deck-default",
          fields: {
            Front: "Watch this clip [sound:openstudy-media://video-clip-1]",
            Back: "Explanation",
          },
          tags: [],
        }}
        onResolveMediaUrls={async (ids) => {
          setResolveCalls((prev) => [...prev, ...ids]);
          return {
            urls: {
              "video-clip-1": "data:video/mp4;base64,AAAA",
            },
            mimeTypes: {
              "video-clip-1": "video/mp4",
            },
          };
        }}
        onSubmit={async () => ({
          status: "saved",
          noteId: "note-video-1",
          cardCount: 1,
        })}
      />
    </div>
  );
}

export function EditNoteDrawerPendingOrphanConfirm() {
  const [open, setOpen] = useState(true);

  return (
    <div className="p-4">
      <button type="button" onClick={() => setOpen(true)}>
        Open Edit Note
      </button>
      <EditNoteDrawer open={open} onClose={() => setOpen(false)}>
        <NoteEditor
          mode="edit"
          layout="stacked"
          noteTypes={STORY_NOTE_TYPES}
          decks={STORY_DECKS}
          initialNote={{
            id: "note-pending-orphan-1",
            noteTypeId: "nt-cloze",
            deckId: "deck-sci",
            fields: {
              Text: "<p>{{c1::Paris}} is the capital of {{c2::France}}</p>",
              "Back Extra": "",
            },
            tags: [],
          }}
          onClose={() => setOpen(false)}
          onSubmit={async (payload) => {
            const hasC1 = (payload.fields.Text ?? "").includes("c1::");
            if (!hasC1) {
              const impact = {
                kind: "orphan_cards_confirmation_required" as const,
                affectedCount: 1,
                affectedCards: [
                  {
                    cardId: "card-c1",
                    noteId: "note-pending-orphan-1",
                    generationKey: "c1",
                    templateName: "Cloze 1",
                    deckId: "deck-sci",
                  },
                ],
              };
              if (!payload.confirmOrphanCards) {
                return { status: "orphan_confirmation_required", impact };
              }
              const response = await fetch("/__story/orphan-confirm", { method: "POST" });
              const data = (await response.json()) as { repeatOrphanConfirmation?: boolean };
              if (data.repeatOrphanConfirmation) {
                return { status: "orphan_confirmation_required", impact };
              }
            }
            setOpen(false);
            return {
              status: "saved",
              noteId: "note-pending-orphan-1",
              cardCount: hasC1 ? 2 : 1,
            };
          }}
        />
      </EditNoteDrawer>
    </div>
  );
}

export function OrphanDialogWithoutReturnFocusRef() {
  const [open, setOpen] = useState(false);

  return (
    <div className="p-4">
      <button type="button" onClick={() => setOpen(true)}>
        Open Orphan Confirmation
      </button>
      {open ? (
        <NoteEditorOrphanDialog
          idPrefix="story-no-ref"
          impact={{
            kind: "orphan_cards_confirmation_required",
            affectedCount: 1,
            affectedCards: [
              {
                cardId: "card-c1",
                noteId: "note-1",
                generationKey: "c1",
                templateName: "Cloze 1",
                deckId: "deck-sci",
              },
            ],
          }}
          submitting={false}
          onCancel={() => setOpen(false)}
          onConfirm={() => setOpen(false)}
        />
      ) : null}
    </div>
  );
}
