import { expect, setSystemTime } from "bun:test";
import { createTestPngBytes } from "@openstudy/config/test-media-fixtures";
import { type OpenStudyDatabase, openDatabase } from "@openstudy/db";
import type { CollectionSnapshot, DomainCommand, DomainCommandResult } from "@openstudy/domain";
import { openCollectionContext } from "../collection-context";
import { createPublicApiHarnessTracker, type PublicApiHarness } from "../public-api/test-harness";
import type { SessionUserHandle } from "../runtime-registry";

/**
 * The IDs a User's Collection exposes to an attacker who learned them. Every entry is
 * replaced by a fresh UUID in `ghostIds`, so a probe can compare the other User's item
 * with one that does not exist.
 */
export interface CollectionIds {
  /** Text that appears only in this User's Notes, Deck names, Tags, and Media Asset names. */
  readonly searchText: string;
  readonly collectionId: string;
  readonly defaultDeckId: string;
  readonly defaultPresetId: string;
  readonly presetId: string;
  readonly deckId: string;
  readonly childDeckId: string;
  readonly trashedDeckId: string;
  readonly filteredDeckId: string;
  readonly basicNoteTypeId: string;
  readonly customNoteTypeId: string;
  readonly noteId: string;
  readonly cardId: string;
  readonly reviewedCardId: string;
  readonly reviewId: string;
  readonly attemptId: string;
  readonly trashedNoteId: string;
  readonly trashedNoteCardId: string;
  readonly trashedCardId: string;
  readonly mediaAssetId: string;
  /** A command this User ran; its receipt lives in their Collection. */
  readonly operationId: string;
  /** An Anki import this User staged and has not confirmed. */
  readonly ankiImportSessionId: string;
}

export interface SeededLearner {
  readonly userId: string;
  /** The signed-in browser session `handle` signs Media Asset capabilities for. */
  readonly sessionId: string;
  /** Runtime handles bound to this User and session, as admitting their request would. */
  readonly handle: SessionUserHandle;
  readonly ids: CollectionIds;
  readonly mediaBytes: Uint8Array<ArrayBuffer>;
}

export interface IsolationWorld {
  readonly harness: PublicApiHarness;
  readonly alice: SeededLearner;
  readonly bob: SeededLearner;
}

function unwrap<T>(result: { ok: true; data: T } | { ok: false; error: string }, what: string): T {
  if (!result.ok) throw new Error(`${what}: ${result.error}`);
  return result.data;
}

async function seedLearner(harness: PublicApiHarness, name: string): Promise<SeededLearner> {
  const userId = await harness.seedUser({ email: `${name}@example.com` });
  const handle = harness.actAs(userId);
  const marker = `${name}marker`;
  const overview = unwrap(handle.collection.getCollectionOverview(), "overview");
  const basic = overview.noteTypes.find((noteType) => noteType.builtInKind === "basic");
  const typeIn = overview.noteTypes.find((noteType) => noteType.builtInKind === "basic_type_in");
  const defaultPreset = overview.presets.find((preset) => preset.id === overview.defaultPresetId);
  if (!basic || !typeIn || !defaultPreset) throw new Error("Unexpected new Collection");
  const basicNoteTypeId = basic.id;

  const { presetId } = unwrap(
    handle.collection.createDeckPreset({
      id: crypto.randomUUID(),
      name: `${marker} preset`,
      config: defaultPreset.config,
    }),
    "preset",
  );
  const { deckId } = unwrap(
    handle.collection.createDeck({ id: crypto.randomUUID(), name: `${marker} deck`, presetId }),
    "deck",
  );
  const { deckId: childDeckId } = unwrap(
    handle.collection.createDeck({
      id: crypto.randomUUID(),
      name: `${marker} child`,
      parentDeckId: deckId,
    }),
    "child deck",
  );
  const { deckId: trashedDeckId } = unwrap(
    handle.collection.createDeck({ id: crypto.randomUUID(), name: `${marker} trashed` }),
    "trashed deck",
  );
  const operationId = crypto.randomUUID();
  unwrap(handle.collection.trashDeck({ deckId: trashedDeckId, operationId }), "trash deck");

  const { noteTypeId: customNoteTypeId } = unwrap(
    handle.collection.createNoteType({
      id: crypto.randomUUID(),
      name: `${marker} vocabulary`,
      kind: "standard",
      css: ".card { color: black; }",
      fields: [
        {
          id: crypto.randomUUID(),
          name: "Term",
          kind: "rich_text",
          ordinal: 0,
          sticky: false,
          rtl: false,
          isSortField: true,
        },
        {
          id: crypto.randomUUID(),
          name: "Definition",
          kind: "rich_text",
          ordinal: 1,
          sticky: false,
          rtl: false,
        },
      ],
      cardTemplates: [
        {
          id: crypto.randomUUID(),
          name: "Recognize",
          ordinal: 0,
          frontTemplate: "{{Term}}",
          backTemplate: "{{FrontSide}}<hr id=answer>{{Definition}}",
          deckOverrideId: null,
        },
      ],
    }),
    "note type",
  );

  const mediaBytes = new Uint8Array(createTestPngBytes());
  const upload = await handle.collection.uploadMediaAsset({
    id: crypto.randomUUID(),
    originalFilename: `${marker}.png`,
    mimeType: "image/png",
    bytes: mediaBytes,
  });
  const mediaAssetId = unwrap(upload, "media").mediaAsset.id;

  async function note(
    front: string,
    deck: string,
    tags: readonly string[],
    noteTypeId = basicNoteTypeId,
  ) {
    const created = await handle.collection.createStandardNote({
      id: crypto.randomUUID(),
      noteTypeId,
      deckId: deck,
      fields: { Front: front, Back: `${marker} back` },
      tags,
    });
    const data = unwrap(created, "note");
    const cardId = data.generatedCards[0]?.id;
    if (!cardId) throw new Error("No Card generated");
    return { noteId: data.noteId, cardId };
  }

  const main = await note(`${marker} front <img src="openstudy-media://${mediaAssetId}">`, deckId, [
    `${marker}-tag`,
  ]);
  const reviewed = await note(`${marker} reviewed`, deckId, [], typeIn.id);
  const reveal = await handle.collection.revealStudyCard({
    deckId,
    cardId: reviewed.cardId,
    seed: "seed",
    submittedAnswer: `${marker} back`,
  });
  const attemptId = unwrap(reveal, "reveal").attemptId;
  if (!attemptId) throw new Error("No Attempt recorded");
  const rated = await handle.collection.rateStudyCard({
    deckId,
    cardId: reviewed.cardId,
    attemptId,
    rating: 3,
    durationMs: 1_000,
  });
  const reviewId = unwrap(rated, "rate").reviewId;

  const trashedNote = await note(`${marker} trashed note`, deckId, []);
  unwrap(handle.collection.trashNote({ noteId: trashedNote.noteId }), "trash note");
  const trashedCard = await note(`${marker} trashed card`, deckId, []);
  unwrap(handle.collection.trashCard({ cardId: trashedCard.cardId }), "trash card");

  await note(`${marker} filtered`, childDeckId, ["filtered"]);
  const { filteredDeckId } = unwrap(
    handle.collection.createFilteredDeck({
      id: crypto.randomUUID(),
      name: `${marker} cram`,
      filters: [{ search: "tag:filtered", limit: 10, order: "order_added" }],
      reschedule: false,
    }),
    "filtered deck",
  );

  const exported = unwrap(
    handle.collection.prepareAnkiExport({
      scope: { format: "apkg", deckIds: [deckId] },
      includeMedia: false,
    }),
    "export",
  );
  const staged = await handle.collection.stageAnkiImport({
    filename: `${marker}.apkg`,
    mode: "copies",
    body: new Blob([new Uint8Array(exported.bytes)]).stream(),
  });
  const ankiImportSessionId = unwrap(staged, "stage import").sessionId;

  const collection = handle.collection.getUserCollection();
  if (!collection) throw new Error("No Collection");
  return {
    userId,
    sessionId: harness.sessionOf(userId),
    handle,
    mediaBytes,
    ids: {
      searchText: marker,
      collectionId: collection.id,
      defaultDeckId: overview.defaultDeckId,
      defaultPresetId: overview.defaultPresetId,
      presetId,
      deckId,
      childDeckId,
      trashedDeckId,
      filteredDeckId,
      basicNoteTypeId: basic.id,
      customNoteTypeId,
      noteId: main.noteId,
      cardId: main.cardId,
      reviewedCardId: reviewed.cardId,
      reviewId,
      attemptId,
      trashedNoteId: trashedNote.noteId,
      trashedNoteCardId: trashedNote.cardId,
      trashedCardId: trashedCard.cardId,
      mediaAssetId,
      operationId,
      ankiImportSessionId,
    },
  };
}

/** Boots an Instance with two Users who each own Decks, Notes, Cards, Reviews, and Media Assets. */
export function createIsolationWorlds() {
  const harnesses = createPublicApiHarnessTracker("openstudy-isolation-");
  return {
    async start(): Promise<IsolationWorld> {
      const harness = await harnesses.start();
      const alice = await seedLearner(harness, "alice");
      const bob = await seedLearner(harness, "bob");
      return { harness, alice, bob };
    },
    cleanup() {
      for (const database of commandDatabases.splice(0)) database.close();
      harnesses.cleanup();
    },
  };
}

const commandDatabases: OpenStudyDatabase[] = [];
const commandDatabaseOf = new WeakMap<IsolationWorld, OpenStudyDatabase>();

/**
 * Runs domain commands in the learner's Collection through a Collection context, the path every
 * service takes (`ctx.run`, actor-checked). No ingress accepts a raw command, so this is how a
 * test reaches a handler with a payload no service would build. Closed by `cleanup`.
 */
export function commandsAs(
  world: IsolationWorld,
  learner: SeededLearner,
): (command: DomainCommand) => DomainCommandResult {
  let database = commandDatabaseOf.get(world);
  if (!database) {
    database = openDatabase({ dataDir: world.harness.dataDir });
    commandDatabases.push(database);
    commandDatabaseOf.set(world, database);
  }
  const connection = database;
  // A context is per call, as per request in a service: its `now` is the command's time.
  return (command) => {
    const opened = openCollectionContext(connection, learner.userId);
    if (!opened.ok) throw new Error(opened.message);
    return opened.context.run(command);
  };
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** A value of the same shape and length that names nothing. */
function ghostOf(value: string): string {
  if (UUID_PATTERN.test(value)) return crypto.randomUUID();
  const letters = "abcdefghijklmnopqrstuvwxyz";
  return Array.from(value, () => letters[Math.floor(Math.random() * letters.length)]).join("");
}

/** The same keys as `ids`, each naming an item that exists in no Collection. */
export function ghostIds(ids: CollectionIds): CollectionIds {
  return Object.fromEntries(
    Object.entries(ids).map(([key, value]) => [key, ghostOf(value)]),
  ) as unknown as CollectionIds;
}

/** Everything a User can observe about their Collection, including its revision. */
export function collectionState(learner: SeededLearner): unknown {
  const snapshot = learner.handle.collection.getCollectionSnapshot();
  if (!snapshot.ok) throw new Error(snapshot.error);
  const info = learner.handle.collection.getStudyCardInfo(learner.ids.reviewedCardId);
  if (!info.ok) throw new Error(info.error);
  const { instanceOrigin: _origin, ...rest } = snapshot.data as CollectionSnapshot;
  return { ...rest, reviewedCard: info.data };
}

/** Replaces each ID with `<key>` so results for different targets can be compared. */
export function redactIds(value: unknown, ids: CollectionIds): unknown {
  let text = JSON.stringify(value ?? null);
  const entries = Object.entries(ids).sort(([, a], [, b]) => b.length - a.length);
  for (const [key, id] of entries) text = text.split(id).join(`<${key}>`);
  return JSON.parse(text);
}

/** Prefixes a failed assertion with the probe that made it. */
export function labelled(label: string, assertions: () => void): void {
  try {
    assertions();
  } catch (error) {
    if (error instanceof Error) error.message = `[${label}] ${error.message}`;
    throw error;
  }
}

/** Runs each call with the clock stopped at the same instant, so timestamps match. */
async function atOneInstant<T>(calls: readonly (() => Promise<T>)[]): Promise<T[]> {
  const instant = new Date();
  const results: T[] = [];
  try {
    for (const call of calls) {
      setSystemTime(instant);
      results.push(await call());
    }
  } finally {
    setSystemTime();
  }
  return results;
}

export type IsolationProbe = (target: CollectionIds) => unknown | Promise<unknown>;

/**
 * Runs `probe` as Alice against Bob's IDs and against IDs that exist nowhere. The two
 * outcomes must be identical once IDs are redacted, and neither Collection may change.
 */
export async function expectIndistinguishableFromMissing(
  world: IsolationWorld,
  probe: IsolationProbe,
  label = "probe",
): Promise<unknown> {
  const aliceBefore = collectionState(world.alice);
  const bobBefore = collectionState(world.bob);
  const ghosts = ghostIds(world.bob.ids);
  const [foreign, missing] = await atOneInstant([
    async () => redactIds(await probe(world.bob.ids), world.bob.ids),
    async () => redactIds(await probe(ghosts), ghosts),
  ]);
  labelled(label, () => {
    expect(foreign).toEqual(missing);
    expect(collectionState(world.bob)).toEqual(bobBefore);
    expect(collectionState(world.alice)).toEqual(aliceBefore);
  });
  return foreign;
}

/**
 * For caller-chosen IDs that must be unique across the Instance: reusing another User's ID
 * must answer exactly as reusing one of Alice's own, so it reveals nothing about whose it is
 * and changes neither Collection.
 */
export async function expectIndistinguishableFromOwn(
  world: IsolationWorld,
  probe: IsolationProbe,
  label = "probe",
): Promise<unknown> {
  const aliceBefore = collectionState(world.alice);
  const bobBefore = collectionState(world.bob);
  const [foreign, own] = await atOneInstant([
    async () => redactIds(await probe(world.bob.ids), world.bob.ids),
    async () => redactIds(await probe(world.alice.ids), world.alice.ids),
  ]);
  labelled(label, () => {
    expect(foreign).toEqual(own);
    expect(collectionState(world.bob)).toEqual(bobBefore);
    expect(collectionState(world.alice)).toEqual(aliceBefore);
  });
  return foreign;
}
