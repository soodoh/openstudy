import { type NoteType, normalizeSortField, STANDARD_BUILTIN_NOTE_TYPES } from "@openstudy/domain";
import { useState } from "react";
import {
  type NoteComposerDeckOption,
  type NoteComposerSubmitPayload,
  StandardNoteComposer,
} from "./standard-note-composer";

const STORY_NOTE_TYPES: NoteType[] = STANDARD_BUILTIN_NOTE_TYPES.map((spec, typeIdx) => ({
  id: `nt-${spec.builtInKind}`,
  collectionId: "col-story",
  name: spec.name,
  kind: spec.kind,
  builtInKind: spec.builtInKind,
  css: spec.css,
  fields: spec.fields.map((field, ordinal) => ({
    id: `f-${typeIdx}-${ordinal}`,
    name: field.name,
    kind: field.kind,
    ordinal,
    sticky: field.sticky,
    rtl: field.rtl,
    ...(field.isSortField !== undefined ? { isSortField: field.isSortField } : {}),
  })),
  cardTemplates: spec.cardTemplates.map((tpl, ordinal) => ({
    id: `tpl-${spec.builtInKind}-${ordinal}`,
    noteTypeId: `nt-${spec.builtInKind}`,
    name: tpl.name,
    ordinal,
    frontTemplate: tpl.frontTemplate,
    backTemplate: tpl.backTemplate,
    deckOverrideId: null,
  })),
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
}));

const STORY_DECKS: NoteComposerDeckOption[] = [
  { id: "deck-default", name: "Default", path: "Default" },
  { id: "deck-lang", name: "Languages", path: "Languages" },
  { id: "deck-jp", name: "Japanese", path: "Languages::Japanese" },
];

export function StandardAuthoring() {
  const [submitted, setSubmitted] = useState<NoteComposerSubmitPayload[]>([]);
  const [existingSortValues, setExistingSortValues] = useState<string[]>([
    normalizeSortField("Existing Prompt"),
  ]);

  const last = submitted[submitted.length - 1];

  return (
    <div className="mx-auto max-w-5xl space-y-4 p-4">
      <div className="flex gap-4 text-xs text-muted-foreground">
        <span>
          Submitted: <strong data-testid="submitted-count">{submitted.length}</strong>
        </span>
        <span>
          Last deck: <strong data-testid="last-submitted-deck">{last ? last.deckId : ""}</strong>
        </span>
        <span>
          Last tags:{" "}
          <strong data-testid="last-submitted-tags">{last ? last.tags.join(",") : ""}</strong>
        </span>
      </div>

      <StandardNoteComposer
        noteTypes={STORY_NOTE_TYPES}
        decks={STORY_DECKS}
        existingTags={["languages::japanese", "languages::japanese::n5", "geography"]}
        onCheckDuplicate={(_noteTypeId, rawSortValue) => {
          const norm = normalizeSortField(rawSortValue);
          const count = existingSortValues.filter((item) => item === norm).length;
          return { isDuplicate: count > 0, matchingCount: count };
        }}
        onSubmit={async (payload) => {
          setSubmitted((prev) => [...prev, payload]);
          const front = payload.fields.Front ?? "";
          if (front) {
            setExistingSortValues((prev) => [...prev, normalizeSortField(front)]);
          }
          const deck = STORY_DECKS.find((d) => d.id === payload.deckId) ?? STORY_DECKS[0];
          return {
            noteId: `note-${submitted.length + 1}`,
            cardCount: 1,
            deckPath: deck?.path ?? "Default",
          };
        }}
      />
    </div>
  );
}
