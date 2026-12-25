import {
  DEFAULT_CLOZE_CARD_CSS,
  DEFAULT_STANDARD_CARD_CSS,
  IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE,
  type MediaAsset,
  type NoteType,
} from "@openstudy/domain";
import { useState } from "react";
import {
  type NoteTypeCreatePayload,
  NoteTypeEditor,
  type NoteTypeEditorDeckOption,
  type NoteTypeEditorUsageSummary,
  type NoteTypeSaveResult,
  type NoteTypeUpdatePayload,
} from "./note-type-editor";

const NOW = Date.UTC(2026, 6, 1, 12, 0, 0);

const INITIAL_NOTE_TYPES: readonly NoteType[] = [
  {
    id: "nt-basic-rev",
    collectionId: "col-1",
    name: "Basic (and reversed card)",
    kind: "standard",
    builtInKind: "basic_reversed",
    css: `${DEFAULT_STANDARD_CARD_CSS}\n.nightMode .card { border-top: 2px solid #60a5fa; }`,
    fields: [
      {
        id: "fld-front",
        name: "Front",
        kind: "rich_text",
        ordinal: 0,
        sticky: false,
        rtl: false,
        isSortField: true,
      },
      {
        id: "fld-back",
        name: "Back",
        kind: "rich_text",
        ordinal: 1,
        sticky: false,
        rtl: false,
      },
    ],
    cardTemplates: [
      {
        id: "tpl-card-1",
        noteTypeId: "nt-basic-rev",
        name: "Card 1",
        ordinal: 0,
        frontTemplate: "<div class='q'>{{Front}}</div>",
        backTemplate: "{{FrontSide}}<hr id=answer><div class='a'>{{Back}}</div>",
        deckOverrideId: null,
      },
      {
        id: "tpl-card-2",
        noteTypeId: "nt-basic-rev",
        name: "Card 2",
        ordinal: 1,
        frontTemplate: "<div class='q'>{{Back}}</div>",
        backTemplate: "{{FrontSide}}<hr id=answer><div class='a'>{{Front}}</div>",
        deckOverrideId: "deck-reverse",
      },
    ],
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "nt-cloze",
    collectionId: "col-1",
    name: "Cloze",
    kind: "cloze",
    builtInKind: "cloze",
    css: DEFAULT_CLOZE_CARD_CSS,
    fields: [
      {
        id: "fld-text",
        name: "Text",
        kind: "cloze_text",
        ordinal: 0,
        sticky: false,
        rtl: false,
        isSortField: true,
      },
      {
        id: "fld-extra",
        name: "Back Extra",
        kind: "rich_text",
        ordinal: 1,
        sticky: false,
        rtl: false,
      },
    ],
    cardTemplates: [
      {
        id: "tpl-cloze-1",
        noteTypeId: "nt-cloze",
        name: "Cloze",
        ordinal: 0,
        frontTemplate: "{{cloze:Text}}",
        backTemplate: "{{cloze:Text}}<br>{{Back Extra}}",
        deckOverrideId: null,
      },
    ],
    createdAt: NOW,
    updatedAt: NOW,
  },
  {
    id: "nt-io",
    collectionId: "col-1",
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
      noteTypeId: "nt-io",
      ordinal,
      deckOverrideId: null,
      ...tpl,
    })),
    createdAt: NOW,
    updatedAt: NOW,
  },
];

const ACTIVE_DECKS: readonly NoteTypeEditorDeckOption[] = [
  { id: "deck-default", name: "Default", path: "Default", isDefault: true },
  { id: "deck-reverse", name: "Reverse", path: "Languages::Reverse", isDefault: false },
];

const INITIAL_USAGE: Readonly<Record<string, NoteTypeEditorUsageSummary>> = {
  "nt-basic-rev": {
    noteTypeId: "nt-basic-rev",
    activeNoteCount: 2,
    trashedNoteCount: 0,
    activeCardCount: 4,
    sampleNotes: [
      {
        id: "note-sample-1",
        fields: { Front: "Photosynthesis", Back: "Light to chemical energy" },
        tags: ["biology"],
        deckPath: "Default",
      },
    ],
  },
  "nt-cloze": {
    noteTypeId: "nt-cloze",
    activeNoteCount: 0,
    trashedNoteCount: 0,
    activeCardCount: 0,
    sampleNotes: [],
  },
  "nt-io": {
    noteTypeId: "nt-io",
    activeNoteCount: 0,
    trashedNoteCount: 0,
    activeCardCount: 0,
    sampleNotes: [],
  },
};

const TINY_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAEklEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

const INITIAL_MEDIA: readonly MediaAsset[] = [
  {
    id: "static-crest-png",
    collectionId: "col-1",
    originalFilename: "crest.png",
    mimeType: "image/png",
    byteSize: 92,
    sha256: "a".repeat(64),
    isStaticTemplateAsset: true,
    createdAt: NOW,
  },
];

export function InteractiveNoteTypeEditor({
  deferMutations = false,
}: {
  readonly deferMutations?: boolean;
} = {}) {
  const [noteTypes, setNoteTypes] = useState<readonly NoteType[]>(INITIAL_NOTE_TYPES);
  const [usageByNoteTypeId, setUsageByNoteTypeId] =
    useState<Readonly<Record<string, NoteTypeEditorUsageSummary>>>(INITIAL_USAGE);
  const [staticMediaAssets, setStaticMediaAssets] = useState<readonly MediaAsset[]>(INITIAL_MEDIA);
  const [mediaUrls, setMediaUrls] = useState<Readonly<Record<string, string>>>({
    "static-crest-png": TINY_PNG_DATA_URL,
  });
  const [lastSavedSummary, setLastSavedSummary] = useState<string>("none");

  const handleCreate = async (payload: NoteTypeCreatePayload) => {
    if (deferMutations) {
      await fetch("/__story/note-type-create", { method: "POST" });
    }
    const id = `nt-custom-${Date.now()}`;
    const created: NoteType = {
      id,
      collectionId: "col-1",
      name: payload.name,
      kind: payload.kind,
      builtInKind: null,
      css: payload.css,
      fields: payload.fields,
      cardTemplates: payload.cardTemplates.map((tpl) => ({
        ...tpl,
        noteTypeId: id,
      })),
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    setNoteTypes((prev) => [...prev, created]);
    setUsageByNoteTypeId((prev) => ({
      ...prev,
      [id]: {
        noteTypeId: id,
        activeNoteCount: 0,
        trashedNoteCount: 0,
        activeCardCount: 0,
        sampleNotes: [],
      },
    }));
    setLastSavedSummary(`created:${payload.name}`);
    return { noteTypeId: id };
  };

  const handleUpdate = async (payload: NoteTypeUpdatePayload): Promise<NoteTypeSaveResult> => {
    const existing = noteTypes.find((nt) => nt.id === payload.noteTypeId);
    if (!existing) {
      return { ok: false, error: "Note Type not found." };
    }
    const usage = usageByNoteTypeId[existing.id];
    const removedTemplates = existing.cardTemplates.filter(
      (prevTpl) => !payload.cardTemplates.some((nextTpl) => nextTpl.id === prevTpl.id),
    );
    if (
      removedTemplates.length > 0 &&
      (usage?.activeNoteCount ?? 0) > 0 &&
      !payload.confirmOrphanCards
    ) {
      return {
        ok: false,
        code: "ORPHAN_CONFIRMATION_REQUIRED",
        error: "Orphan confirmation required.",
        impact: {
          kind: "orphan_cards_confirmation_required",
          affectedCount: 2,
          affectedCards: [
            {
              cardId: "card-orphan-a",
              noteId: "note-sample-1",
              generationKey: removedTemplates[0]?.id ?? "tpl-card-2",
              templateName: removedTemplates[0]?.name ?? "Card 2",
              deckId: "deck-reverse",
            },
            {
              cardId: "card-orphan-b",
              noteId: "note-sample-2",
              generationKey: removedTemplates[0]?.id ?? "tpl-card-2",
              templateName: removedTemplates[0]?.name ?? "Card 2",
              deckId: "deck-reverse",
            },
          ],
        },
      };
    }

    if (deferMutations && payload.confirmOrphanCards) {
      await fetch("/__story/note-type-orphan-save", { method: "POST" });
    }

    const updatedAt = Date.now();
    setNoteTypes((prev) =>
      prev.map((nt) =>
        nt.id === payload.noteTypeId
          ? {
              ...nt,
              name: payload.name,
              css: payload.css,
              fields: payload.fields,
              cardTemplates: payload.cardTemplates.map((tpl) => ({
                ...tpl,
                noteTypeId: nt.id,
              })),
              updatedAt,
            }
          : nt,
      ),
    );
    setLastSavedSummary(
      `updated:${payload.name}:confirmed=${payload.confirmOrphanCards}:tpls=${payload.cardTemplates.length}`,
    );
    return { ok: true };
  };

  const handleDelete = async (noteTypeId: string) => {
    if (deferMutations) {
      await fetch("/__story/note-type-delete", { method: "POST" });
    }
    const usage = usageByNoteTypeId[noteTypeId];
    if ((usage?.activeNoteCount ?? 0) + (usage?.trashedNoteCount ?? 0) > 0) {
      throw new Error("Cannot delete Note Type while active or trashed Notes still reference it.");
    }
    setNoteTypes((prev) => prev.filter((nt) => nt.id !== noteTypeId));
    setLastSavedSummary(`deleted:${noteTypeId}`);
  };

  const handleUploadMedia = async (file: File) => {
    const id = `static-upload-${Date.now()}`;
    const asset: MediaAsset = {
      id,
      collectionId: "col-1",
      originalFilename: file.name,
      mimeType: file.type || "image/png",
      byteSize: file.size || 64,
      sha256: "b".repeat(64),
      isStaticTemplateAsset: true,
      createdAt: Date.now(),
    };
    setStaticMediaAssets((prev) => [asset, ...prev]);
    setMediaUrls((prev) => ({ ...prev, [id]: TINY_PNG_DATA_URL }));
    return {
      mediaAsset: asset,
      uri: `openstudy-media://${id}`,
      url: TINY_PNG_DATA_URL,
    };
  };

  return (
    <div className="mx-auto max-w-6xl space-y-4 p-4">
      <div data-testid="story-last-action" className="font-mono text-xs text-muted-foreground">
        {lastSavedSummary}
      </div>
      <NoteTypeEditor
        noteTypes={noteTypes}
        usageByNoteTypeId={usageByNoteTypeId}
        activeDecks={ACTIVE_DECKS}
        staticMediaAssets={staticMediaAssets}
        mediaUrls={mediaUrls}
        onCreateNoteType={handleCreate}
        onUpdateNoteType={handleUpdate}
        onDeleteNoteType={handleDelete}
        onUploadStaticMediaAsset={handleUploadMedia}
      />
    </div>
  );
}
