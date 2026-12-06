import {
  extractMediaAssetIdsFromCss,
  extractMediaAssetIdsFromHtml,
  extractMediaAssetIdsFromNote,
} from "@openstudy/card-runtime";
import type {
  CollectionPreferences,
  CollectionSnapshot,
  SchedulingState,
  StudyDay,
} from "@openstudy/domain";
import { addStudyDays, getStudyDay, isIntradayLearningCard } from "@openstudy/scheduler";

type WindowSnapshot = Pick<CollectionSnapshot, "decks" | "cards" | "notes" | "noteTypes"> & {
  readonly collection: CollectionPreferences;
};

export interface DeckMediaWindow {
  readonly assetIds: ReadonlySet<string>;
  readonly assetsByCard: ReadonlyMap<string, readonly string[]>;
}

function withinWindow(state: SchedulingState, end: StudyDay, context: CollectionPreferences) {
  if (
    state.suspended ||
    state.filteredDeckId ||
    (state.buriedUntilDay && state.buriedUntilDay >= end)
  ) {
    return false;
  }
  if (state.state === "new") return true;
  const dueDay =
    isIntradayLearningCard(state) && state.dueAt !== null
      ? getStudyDay(state.dueAt, context)
      : state.dueDay;
  return dueDay !== null && dueDay < end;
}

/** Today plus six Study Days, with descendants and without predicting future ratings or daily limits. */
export function buildDeckMediaWindow(
  snapshot: WindowSnapshot,
  studyDay: StudyDay,
): ReadonlyMap<string, DeckMediaWindow> {
  const end = addStudyDays(studyDay, 7);
  const decks = new Map(
    snapshot.decks.filter((deck) => deck.trashedAt === null).map((deck) => [deck.id, deck]),
  );
  const windows = new Map(
    [...decks.keys()].map((id) => [
      id,
      {
        assetIds: new Set<string>(),
        assetsByCard: new Map<string, readonly string[]>(),
      },
    ]),
  );
  const notes = new Map(
    snapshot.notes.filter((note) => note.trashedAt === null).map((note) => [note.id, note]),
  );
  const types = new Map(
    snapshot.noteTypes.map((type) => [
      type.id,
      {
        type,
        cssAssets: extractMediaAssetIdsFromCss(type.css),
        templateAssets: new Map(
          type.cardTemplates.map((template) => [
            template.id,
            [
              ...extractMediaAssetIdsFromHtml(template.frontTemplate),
              ...extractMediaAssetIdsFromHtml(template.backTemplate),
            ],
          ]),
        ),
      },
    ]),
  );
  const assetsByNote = new Map<string, readonly string[]>();

  for (const card of snapshot.cards) {
    if (
      card.trashedAt !== null ||
      !decks.has(card.deckId) ||
      !withinWindow(card.scheduling, end, snapshot.collection)
    )
      continue;
    const note = notes.get(card.noteId);
    const assets = note && types.get(note.noteTypeId);
    if (!note || !assets) continue;
    let noteAssets = assetsByNote.get(note.id);
    if (!noteAssets) {
      noteAssets = extractMediaAssetIdsFromNote(assets.type, note.fields);
      assetsByNote.set(note.id, noteAssets);
    }
    const templateId =
      assets.type.kind === "cloze" || assets.type.kind === "image_occlusion"
        ? assets.type.cardTemplates[0]?.id
        : card.generationKey;
    const cardAssets = [
      ...new Set([
        ...noteAssets,
        ...assets.cssAssets,
        ...(templateId ? (assets.templateAssets.get(templateId) ?? []) : []),
      ]),
    ];
    let deckId: string | null = card.deckId;
    const visited = new Set<string>();
    while (deckId && !visited.has(deckId)) {
      const window = windows.get(deckId);
      if (!window) break;
      window.assetsByCard.set(card.id, cardAssets);
      for (const assetId of cardAssets) window.assetIds.add(assetId);
      visited.add(deckId);
      deckId = decks.get(deckId)?.parentDeckId ?? null;
    }
  }
  return windows;
}
