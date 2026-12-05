import { cardRuntime } from "@openstudy/card-runtime";
import {
  IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE,
  type ImageOcclusionPayload,
  type NoteType,
  serializeImageOcclusionPayload,
} from "@openstudy/domain";
import { useEffect, useRef, useState } from "react";
import {
  ActiveReview,
  type ActiveReviewCardFront,
  type ActiveReviewRevealState,
} from "./active-review";
import { ImageOcclusionFieldEditor } from "./image-occlusion-field-editor";
import { NoteEditor, type NoteEditorSubmitPayload } from "./note-editor";
import type { NoteEditorUploadedMedia } from "./rich-text-field-editor";

const IO_NOTE_TYPE: NoteType = {
  id: "nt-io-story",
  collectionId: "col-story",
  name: IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE.name,
  kind: "image_occlusion",
  builtInKind: "image_occlusion",
  css: IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE.css,
  fields: IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE.fields.map((field, ordinal) => ({
    id: `fld-io-${ordinal}`,
    ordinal,
    ...field,
  })),
  cardTemplates: IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE.cardTemplates.map((tpl, ordinal) => ({
    id: `tpl-io-${ordinal}`,
    noteTypeId: "nt-io-story",
    ordinal,
    deckOverrideId: null,
    ...tpl,
  })),
  createdAt: 1,
  updatedAt: 1,
};

const STORY_DECKS = [{ id: "deck-default", name: "Anatomy", path: "Medicine::Anatomy" }];

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === "string" ? reader.result : "");
    reader.onerror = () => reject(new Error("Could not read file."));
    reader.readAsDataURL(file);
  });
}

function createSampleSvgDataUrl(label: string, bg: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500" viewBox="0 0 800 500"><rect width="800" height="500" fill="${bg}"/><text x="400" y="250" text-anchor="middle" font-family="sans-serif" font-size="36" fill="#0f172a">${label}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

export function ImageOcclusionEditorWorkbench() {
  const uploadCounterRef = useRef(0);
  const [submittedPayloads, setSubmittedPayloads] = useState<NoteEditorSubmitPayload[]>([]);

  const handleUploadMedia = async (file: File): Promise<NoteEditorUploadedMedia> => {
    uploadCounterRef.current += 1;
    const mediaAssetId = `io-media-${uploadCounterRef.current}`;
    const url = await readFileAsDataUrl(file);
    return {
      mediaAssetId,
      uri: `openstudy-media://${mediaAssetId}`,
      url,
      expiresAt: Date.now() + 900_000,
      mimeType: file.type || "image/png",
      originalFilename: file.name || `diagram-${uploadCounterRef.current}.png`,
    };
  };

  return (
    <div className="mx-auto max-w-5xl space-y-4 p-4">
      <NoteEditor
        mode="create"
        noteTypes={[IO_NOTE_TYPE]}
        decks={STORY_DECKS}
        initialNoteTypeId={IO_NOTE_TYPE.id}
        initialDeckId={STORY_DECKS[0]?.id}
        customFieldEditors={{ image_occlusion: ImageOcclusionFieldEditor }}
        onUploadMedia={handleUploadMedia}
        onSubmit={async (payload) => {
          setSubmittedPayloads((prev) => [...prev, payload]);
          return {
            status: "saved",
            noteId: `note-${submittedPayloads.length + 1}`,
            cardCount: 1,
            deckPath: STORY_DECKS[0]?.path,
          };
        }}
      />

      <div className="rounded-lg border border-border bg-muted/20 p-3 text-xs">
        <p>
          Submitted count:{" "}
          <strong data-testid="io-submitted-count">{submittedPayloads.length}</strong>
        </p>
        <pre data-testid="io-last-submitted-occlusion" className="mt-1 overflow-x-auto font-mono">
          {submittedPayloads[submittedPayloads.length - 1]?.fields.Occlusion ?? ""}
        </pre>
      </div>
    </div>
  );
}

const SAMPLE_STUDY_PAYLOAD: ImageOcclusionPayload = {
  imageAssetId: "study-diagram-1",
  naturalWidth: 800,
  naturalHeight: 500,
  revealMode: "hide-all-guess-one",
  shapes: [
    {
      id: "mask-target-1",
      groupId: "grp-aorta",
      kind: "rect",
      x: 0.1,
      y: 0.15,
      width: 0.25,
      height: 0.2,
      label: "Aorta",
    },
    {
      id: "mask-target-2",
      groupId: "grp-aorta",
      kind: "ellipse",
      cx: 0.5,
      cy: 0.5,
      rx: 0.12,
      ry: 0.1,
    },
    {
      id: "mask-sibling-1",
      groupId: "grp-vena",
      kind: "polygon",
      points: [
        { x: 0.72, y: 0.2 },
        { x: 0.9, y: 0.25 },
        { x: 0.8, y: 0.45 },
      ],
      label: "Vena Cava",
    },
  ],
};

export function ImageOcclusionStudyStage() {
  const [card, setCard] = useState<ActiveReviewCardFront | null>(null);
  const [reveal, setReveal] = useState<ActiveReviewRevealState | null>(null);
  const [preparedBack, setPreparedBack] = useState<{ html: string; css: string } | null>(null);

  const mediaUrls = {
    "study-diagram-1": createSampleSvgDataUrl("Heart Diagram", "#e2e8f0"),
  };

  useEffect(() => {
    let cancelled = false;
    void cardRuntime
      .prepare({
        noteType: IO_NOTE_TYPE,
        note: {
          fields: {
            Occlusion: serializeImageOcclusionPayload(SAMPLE_STUDY_PAYLOAD),
            Header: "Identify the highlighted vessel",
            "Back Extra": "The aorta is the main artery leaving the left ventricle.",
            Comments: "Clinical pearl: check coarctation.",
          },
          tags: ["anatomy::heart"],
        },
        generationKey: "grp-aorta",
        deckContext: { deckPath: "Medicine::Anatomy" },
        seed: "io-story:0",
      })
      .then((prepared) => {
        if (cancelled) return;
        setCard({
          cardId: "card-io-1",
          noteId: "note-io-1",
          homeDeckPath: "Medicine::Anatomy",
          noteTypeName: IO_NOTE_TYPE.name,
          templateName: prepared.templateName,
          seed: prepared.seed,
          frontHtml: prepared.front.html,
          css: prepared.css,
          hasTypeIn: false,
          maxAnswerSeconds: 60,
        });
        setPreparedBack({
          html: prepared.back.html,
          css: prepared.back.css,
        });
      });

    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <ActiveReview
      deckName="Anatomy"
      deckPath="Medicine::Anatomy"
      status="active"
      counts={{ newCount: 2, learnCount: 0, dueCount: 0, totalDue: 2 }}
      totalCardsInDeck={2}
      card={card}
      reveal={reveal}
      nextWaitingLearningDueAt={null}
      waitingLearningCount={0}
      undoStack={[]}
      mediaUrls={mediaUrls}
      onExit={() => {}}
      onReveal={() => {
        if (!card || !preparedBack) return;
        setReveal({
          cardId: card.cardId,
          backHtml: preparedBack.html,
          backCss: preparedBack.css,
          attemptId: null,
          gradingResult: null,
          ratingPreviews: {
            1: {
              rating: 1,
              label: "1m",
              intervalKind: "intraday",
              delayMs: 60_000,
              intervalDays: null,
              dueAt: null,
              dueDay: null,
            },
            2: {
              rating: 2,
              label: "6m",
              intervalKind: "intraday",
              delayMs: 360_000,
              intervalDays: null,
              dueAt: null,
              dueDay: null,
            },
            3: {
              rating: 3,
              label: "10m",
              intervalKind: "intraday",
              delayMs: 600_000,
              intervalDays: null,
              dueAt: null,
              dueDay: null,
            },
            4: {
              rating: 4,
              label: "4d",
              intervalKind: "interday",
              delayMs: null,
              intervalDays: 4,
              dueAt: null,
              dueDay: "2026-06-19",
            },
          },
        });
      }}
      onRate={() => {}}
      onCardAction={() => {}}
      onUndo={() => {}}
      onStudyEarly={() => {}}
      onOpenCardInfo={() => {}}
      onCloseCardInfo={() => {}}
    />
  );
}

const ORPHAN_EDIT_INITIAL_PAYLOAD: ImageOcclusionPayload = {
  imageAssetId: "study-diagram-1",
  naturalWidth: 800,
  naturalHeight: 500,
  revealMode: "hide-all-guess-one",
  shapes: [
    {
      id: "shp-active-1",
      groupId: "grp-active",
      kind: "rect",
      x: 0.1,
      y: 0.15,
      width: 0.25,
      height: 0.2,
      label: "Aorta",
    },
  ],
};

export function ImageOcclusionOrphanRestoreWorkbench() {
  const [submittedJson, setSubmittedJson] = useState<string>("");

  const mediaUrls = {
    "study-diagram-1": createSampleSvgDataUrl("Heart Diagram", "#e2e8f0"),
  };

  return (
    <div className="mx-auto max-w-5xl space-y-4 p-4">
      <NoteEditor
        mode="edit"
        noteTypes={[IO_NOTE_TYPE]}
        decks={STORY_DECKS}
        customFieldEditors={{ image_occlusion: ImageOcclusionFieldEditor }}
        initialMediaUrls={mediaUrls}
        initialNote={{
          id: "note-io-orphan-1",
          noteTypeId: IO_NOTE_TYPE.id,
          deckId: STORY_DECKS[0]?.id,
          fields: {
            Occlusion: serializeImageOcclusionPayload(ORPHAN_EDIT_INITIAL_PAYLOAD),
            Header: "Heart Diagram",
            "Back Extra": "Vessels",
            Comments: "",
          },
          tags: [],
          orphanedCards: [
            {
              generationKey: "grp-orphaned-fsrs",
              label: "Image Occlusion (3 reviews)",
            },
          ],
        }}
        onSubmit={async (payload) => {
          setSubmittedJson(payload.fields.Occlusion ?? "");
          return {
            status: "saved",
            noteId: "note-io-orphan-1",
            cardCount: 2,
          };
        }}
      />
      <pre data-testid="io-orphan-submitted-occlusion" className="font-mono text-xs">
        {submittedJson}
      </pre>
    </div>
  );
}
