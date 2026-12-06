import { resolveCardMediaAssetIds } from "@openstudy/card-runtime";
import {
  type CollectionPreferences,
  type CollectionSnapshot,
  getDeckAncestorIds,
  resolveDeckPath,
  type SchedulingState,
  type StudyDay,
} from "@openstudy/domain";
import { addStudyDays, getStudyDay, isCardBuried } from "@openstudy/scheduler";

type WindowSnapshot = Pick<CollectionSnapshot, "decks" | "cards" | "notes" | "noteTypes"> & {
  readonly collection: CollectionPreferences;
};

export interface DeckMediaWindow {
  readonly assetIds: ReadonlySet<string>;
  readonly assetsByCard: ReadonlyMap<string, readonly string[]>;
}

function withinWindow(state: SchedulingState, lastDay: StudyDay, context: CollectionPreferences) {
  if (state.suspended || state.filteredDeckId !== null || isCardBuried(state, lastDay))
    return false;
  switch (state.state) {
    case "new":
      return true;
    case "review":
      return state.dueDay !== null && state.dueDay <= lastDay;
    case "learning":
    case "relearning": {
      const dueDay = state.dueAt === null ? state.dueDay : getStudyDay(state.dueAt, context);
      return dueDay !== null && dueDay <= lastDay;
    }
    default: {
      const exhaustive: never = state.state;
      throw new Error(`Unsupported Scheduling State: ${exhaustive}`);
    }
  }
}

/** Today plus six Study Days, with descendants and without predicting future ratings or daily limits. */
export function buildDeckMediaWindow(
  snapshot: WindowSnapshot,
  studyDay: StudyDay,
): ReadonlyMap<string, DeckMediaWindow> {
  const lastDay = addStudyDays(studyDay, 6);
  const decks = new Map(
    snapshot.decks.filter(({ trashedAt }) => trashedAt === null).map((deck) => [deck.id, deck]),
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
    snapshot.notes.filter(({ trashedAt }) => trashedAt === null).map((note) => [note.id, note]),
  );
  const types = new Map(snapshot.noteTypes.map((type) => [type.id, type]));
  const deckPaths = new Map<
    string,
    { deckPath: string; subdeckName: string; containingDeckIds: string[] }
  >();

  for (const card of snapshot.cards) {
    if (card.trashedAt !== null || !withinWindow(card.scheduling, lastDay, snapshot.collection))
      continue;
    const home = decks.get(card.deckId);
    const note = notes.get(card.noteId);
    const noteType = note && types.get(note.noteTypeId);
    if (!home || !note || !noteType) continue;
    let context = deckPaths.get(home.id);
    if (!context) {
      context = {
        deckPath: resolveDeckPath(home.id, decks),
        subdeckName: home.name,
        containingDeckIds: [home.id, ...getDeckAncestorIds(home.id, decks)],
      };
      deckPaths.set(home.id, context);
    }
    let cardAssets: readonly string[];
    try {
      cardAssets = resolveCardMediaAssetIds({
        note,
        noteType,
        generationKey: card.generationKey,
        deckContext: context,
      });
    } catch {
      // A Card with an unsupported or broken template is not renderable for study.
      continue;
    }
    for (const id of context.containingDeckIds) {
      const window = windows.get(id);
      if (!window) continue;
      window.assetsByCard.set(card.id, cardAssets);
      for (const assetId of cardAssets) window.assetIds.add(assetId);
    }
  }
  return windows;
}
