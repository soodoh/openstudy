import { afterEach, expect, test } from "bun:test";
import {
  ensureUserCollectionSeeded,
  executeCollectionCommand,
  migrateDatabase,
  openDatabase,
  user,
} from "@openstudy/db";
import {
  type CollectionSnapshot,
  DOMAIN_COMMAND_SCHEMA_VERSION,
  type DomainCommand,
  type PendingNoteAuthoring,
} from "@openstudy/domain";
import {
  type OfflineAuthorInput,
  type OfflineConversionInput,
  prepareOfflineNoteAuthoring,
  prepareOfflineNoteConversion,
} from "../offline/note-authoring";
import { projectPendingReplica } from "../offline/pending-overlay";
import { createCollectionDeck, createCollectionNote } from "./collection-service";
import { getUserCollectionSnapshot } from "./collection-snapshot-service";
import { applyUserOfflineChange } from "./collection-sync-service";
import { collectionOf, createTempDirTracker } from "./test-helpers";
import { trashCollectionDeck } from "./trash-service";

const origin = "https://openstudy.test";
const dirs = createTempDirTracker("openstudy-offline-note-authoring-");
const connections: ReturnType<typeof openDatabase>[] = [];

afterEach(() => {
  for (const connection of connections.splice(0)) connection.close();
  dirs.cleanup();
});

function data<T>(result: { ok: true; data: T } | { ok: false; error: string }): T {
  if (!result.ok) throw new Error(result.error);
  return result.data;
}

function setup() {
  const db = openDatabase({ dataDir: dirs.create() });
  connections.push(db);
  migrateDatabase(db);
  db.db
    .insert(user)
    .values({
      id: "learner",
      name: "Learner",
      email: "learner@example.test",
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    .run();
  const { defaultDeckId } = ensureUserCollectionSeeded(db, "learner", {
    timezone: "UTC",
    dayRolloverHour: 4,
  });
  const snapshot = () => data(getUserCollectionSnapshot(collectionOf(db, "learner"), origin));
  const noteType = (kind: string) => {
    const type = snapshot().noteTypes.find(({ builtInKind }) => builtInKind === kind);
    if (!type) throw new Error(`No ${kind} Note Type`);
    return type;
  };
  const { deckId } = data(createCollectionDeck(collectionOf(db, "learner"), { name: "Biology" }));
  let operation = 0;
  const command = (body: DomainCommand) => {
    operation += 1;
    const result = executeCollectionCommand(db, {
      schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
      operationId: `arrange-${operation}`,
      collectionId: snapshot().collection.id,
      command: body,
    });
    if (!result.ok) throw new Error(result.message);
  };
  const createCloze = async (homeDeckId: string) =>
    data(
      await createCollectionNote(collectionOf(db, "learner"), {
        deckId: homeDeckId,
        noteTypeId: noteType("cloze").id,
        fields: { Text: "{{c1::Mitosis}} splits {{c2::one cell}}", "Back Extra": "" },
        tags: [],
      }),
    ).noteId;
  return { db, defaultDeckId, deckId, snapshot, noteType, command, createCloze };
}

type Env = ReturnType<typeof setup>;

function noteRows(snapshot: CollectionSnapshot, noteId: string) {
  const note = snapshot.notes.find(({ id }) => id === noteId);
  return {
    note: note && {
      noteTypeId: note.noteTypeId,
      fields: note.fields,
      sortFieldNormalized: note.sortFieldNormalized,
      trashedAt: note.trashedAt,
    },
    cards: snapshot.cards
      .filter((card) => card.noteId === noteId)
      .map(({ id, generationKey, deckId, trashedAt, trashReason }) => ({
        id,
        generationKey,
        deckId,
        trashedAt,
        trashReason,
      }))
      .sort((a, b) => a.id.localeCompare(b.id)),
  };
}

const parityCases: readonly {
  readonly name: string;
  readonly arrange: (
    env: Env,
  ) => Promise<OfflineAuthorInput | (OfflineConversionInput & { readonly convert: true })>;
  readonly check?: (rows: ReturnType<typeof noteRows>, env: Env) => void;
}[] = [
  {
    name: "create a Note",
    arrange: async ({ deckId, noteType }) => ({
      noteTypeId: noteType("basic_reversed").id,
      deckId,
      fields: { Front: "<b>Cell</b>", Back: "Unit of life" },
      tags: ["biology"],
      confirmOrphanCards: false,
    }),
  },
  {
    name: "remove a cloze, orphaning its Card",
    arrange: async ({ deckId, noteType, createCloze }) => ({
      noteId: await createCloze(deckId),
      noteTypeId: noteType("cloze").id,
      deckId,
      fields: { Text: "{{c1::Mitosis}} splits one cell", "Back Extra": "" },
      tags: [],
      confirmOrphanCards: true,
    }),
  },
  {
    name: "bring a cloze back while its Home Deck is in Trash",
    arrange: async ({ db, defaultDeckId, deckId, snapshot, noteType, command, createCloze }) => {
      const { deckId: chemistry } = data(
        createCollectionDeck(collectionOf(db, "learner"), { name: "Chem" }),
      );
      const noteId = await createCloze(chemistry);
      const first = snapshot().cards.find(
        (card) => card.noteId === noteId && card.generationKey === "c1",
      );
      if (!first) throw new Error("No c1 Card");
      command({
        type: "card.bulk_change_home_deck",
        payload: { cardIds: [first.id], targetDeckId: defaultDeckId },
      });
      command({
        type: "note.update",
        payload: {
          id: noteId,
          fields: { Text: "{{c1::Mitosis}} splits one cell", "Back Extra": "" },
          confirmOrphanCards: true,
        },
      });
      data(trashCollectionDeck(collectionOf(db, "learner"), { deckId: chemistry }));
      return {
        noteId,
        noteTypeId: noteType("cloze").id,
        deckId,
        fields: { Text: "{{c1::Mitosis}} splits {{c2::two cells}}", "Back Extra": "" },
        tags: [],
        confirmOrphanCards: false,
      };
    },
    // The restored Card lands in the editor's Deck.
    check: ({ cards }, { deckId }) =>
      expect(cards.find(({ generationKey }) => generationKey === "c2")).toMatchObject({
        deckId,
        trashedAt: null,
        trashReason: null,
      }),
  },
  {
    name: "change the Note Type, orphaning a Card",
    arrange: async ({ db, deckId, noteType }) => {
      const reversed = noteType("basic_reversed");
      const basic = noteType("basic");
      const { noteId } = data(
        await createCollectionNote(collectionOf(db, "learner"), {
          deckId,
          noteTypeId: reversed.id,
          fields: { Front: "Cell", Back: "Unit of life" },
          tags: ["biology"],
        }),
      );
      const [forward, backward] = [...reversed.cardTemplates].sort((a, b) => a.ordinal - b.ordinal);
      const [primary] = basic.cardTemplates;
      if (!forward || !backward || !primary) throw new Error("Missing Card Templates");
      return {
        convert: true,
        noteId,
        targetNoteTypeId: basic.id,
        fieldMapping: { Front: "Front", Back: "Back" },
        templateMapping: { [forward.id]: primary.id, [backward.id]: null },
        confirmOrphanCards: true,
      };
    },
    check: ({ cards }) =>
      expect(cards.map(({ trashReason }) => trashReason ?? "active").sort()).toEqual([
        "active",
        "orphan",
      ]),
  },
];

test.each(parityCases)(
  "the local overlay writes the Instance's Note and Cards when you $name",
  async ({ arrange, check }) => {
    const env = setup();
    const { db, snapshot } = env;
    const input = await arrange(env);
    const seeded = snapshot();
    const prepared =
      "convert" in input
        ? prepareOfflineNoteConversion(seeded, input)
        : prepareOfflineNoteAuthoring(seeded, input);
    if (prepared?.status !== "planned") throw new Error(`Not planned: ${prepared?.status}`);
    const { cursor } = seeded;
    if (!cursor.syncEpoch) throw new Error("No sync epoch");
    const edit: PendingNoteAuthoring = {
      version: 3,
      operationId: "authoring-op",
      collectionId: cursor.collectionId,
      syncEpoch: cursor.syncEpoch,
      baseRevision: cursor.revision,
      command: {
        type: "note.offline_author",
        payload: {
          ...prepared.payload,
          cards: prepared.payload.cards.map(({ id, generationKey, deckId }) => {
            if (!id || !deckId) throw new Error("No Card ID or Home Deck");
            return { id, generationKey, deckId };
          }),
        },
      },
    };
    const NOW = seeded.collection.updatedAt + 60_000;
    const local = projectPendingReplica(seeded, {
      pending: [
        { id: edit.operationId, edit, requires: [], releasesDependents: true, authoredAt: NOW },
      ],
      verified: [],
    });
    expect(local.skipped.size).toBe(0);
    const result = applyUserOfflineChange(collectionOf(db, "learner"), edit, NOW);
    if (!result.ok) throw new Error(result.error);
    const noteId = edit.command.payload.id;
    expect(noteRows(local.snapshot, noteId)).toEqual(noteRows(snapshot(), noteId));
    expect(noteRows(local.snapshot, noteId)).not.toEqual(noteRows(seeded, noteId));
    check?.(noteRows(local.snapshot, noteId), env);
  },
);
