import { BUILTIN_NOTE_TYPES, type NoteType, normalizeSortField } from "@openstudy/domain";
import { useRef, useState } from "react";
import {
  type NoteComposerDeckOption,
  type NoteComposerSubmitPayload,
  StandardNoteComposer,
} from "./standard-note-composer";

const STORY_NOTE_TYPES: NoteType[] = BUILTIN_NOTE_TYPES.map((spec, typeIdx) => ({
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

interface DuplicateRaceOptions {
  /** Time `onCheckDuplicate` takes to answer; it reads stored Notes when it answers. */
  readonly checkLatencyMs: number;
  /** Reject `onSubmit` instead of storing the Note. */
  readonly failSubmit?: boolean;
}

function DuplicateRaceComposer({ checkLatencyMs, failSubmit = false }: DuplicateRaceOptions) {
  const storedRef = useRef<string[]>(failSubmit ? [normalizeSortField("Existing Prompt")] : []);
  const checksStartedRef = useRef<HTMLElement | null>(null);
  const submitSettledRef = useRef<HTMLElement | null>(null);
  const checksStartedCountRef = useRef(0);

  // The counters are written to the DOM directly: a state update here would re-render the
  // composer and give it a new `onCheckDuplicate`, which re-runs its check and hides the race.
  return (
    <div className="mx-auto max-w-5xl space-y-4 p-4">
      <div className="flex gap-4 text-xs text-muted-foreground">
        <span>
          Checks started:{" "}
          <strong data-testid="checks-started" ref={checksStartedRef}>
            0
          </strong>
        </span>
        <span>
          Submit settled:{" "}
          <strong data-testid="submit-settled" ref={submitSettledRef}>
            false
          </strong>
        </span>
      </div>
      <StandardNoteComposer
        noteTypes={STORY_NOTE_TYPES}
        decks={STORY_DECKS}
        onCheckDuplicate={async (_noteTypeId, rawSortValue) => {
          checksStartedCountRef.current += 1;
          if (checksStartedRef.current) {
            checksStartedRef.current.textContent = String(checksStartedCountRef.current);
          }
          await new Promise((resolve) => setTimeout(resolve, checkLatencyMs));
          const norm = normalizeSortField(rawSortValue);
          const count = storedRef.current.filter((item) => item === norm).length;
          return { isDuplicate: count > 0, matchingCount: count };
        }}
        onSubmit={async (payload) => {
          const markSettled = () => {
            if (submitSettledRef.current) {
              submitSettledRef.current.textContent = "true";
            }
          };
          if (failSubmit) {
            await new Promise((resolve) => setTimeout(resolve, 300));
            markSettled();
            throw new Error("Server unavailable");
          }
          // Store the Note first, then stay pending so a late check can see it.
          storedRef.current.push(normalizeSortField(payload.fields.Front ?? ""));
          await new Promise((resolve) => setTimeout(resolve, 400));
          markSettled();
          return { noteId: "note-1", cardCount: 1, deckPath: "Default" };
        }}
      />
    </div>
  );
}

/** The duplicate check answers fast, so a submit right after typing beats its 120 ms timer. */
export function DuplicateRacePendingTimer() {
  return <DuplicateRaceComposer checkLatencyMs={0} />;
}

/** The duplicate check is slow, so it is still in flight when the submit starts. */
export function DuplicateRaceInFlightCheck() {
  return <DuplicateRaceComposer checkLatencyMs={200} />;
}

/** `onSubmit` rejects while a real duplicate of the sort field already exists. */
export function DuplicateRaceFailedSubmit() {
  return <DuplicateRaceComposer checkLatencyMs={0} failSubmit />;
}
