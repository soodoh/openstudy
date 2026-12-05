import { expect, test } from "bun:test";
import { createTestPngBytes } from "@openstudy/config/test-media-fixtures";
import {
  createInitialSchedulingState,
  DEFAULT_DECK_PRESET_CONFIG,
  DEFAULT_FILTERED_DECK_CRAM_DELAYS,
  IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE,
  serializeImageOcclusionPayload,
} from "@openstudy/domain";
import {
  buildImageOcclusionEnhancedFixture,
  buildNativeImageOcclusionFixture,
} from "./image-occlusion-fixtures";
import {
  type AnkiExportCollection,
  createAnkiExport,
  createAnkiMediaMapper,
  mapAnkiCardSchedule,
  mapAnkiDeckOverrides,
  mapAnkiDeckPreset,
  mapAnkiFilteredDeck,
  mapAnkiNoteFields,
  mapAnkiNoteType,
  matchAnkiNoteTypeSchema,
  migrateAnkiMemory,
  prepareAnkiImportNote,
  readAnkiArchive,
  verifyAnkiSourceStudyDay,
} from "./index";

const timestampMs = 1_700_000_000_000;
const png = createTestPngBytes(100, 50);
const entity = { collectionId: "collection", createdAt: timestampMs, updatedAt: timestampMs };
const baseDeck = {
  ...entity,
  parentDeckId: null,
  presetId: "preset",
  isDefault: false,
  overrides: {},
  trashedAt: null,
};
const template = {
  noteTypeId: "basic",
  name: "First",
  id: "first",
  ordinal: 0,
  frontTemplate: '<img src="openstudy-media://static">{{Front}}',
  backTemplate: "{{Back}}",
  deckOverrideId: null,
};
const source: AnkiExportCollection = {
  timestampMs,
  decks: [
    { ...baseDeck, id: "parent", name: "Parent" },
    {
      ...baseDeck,
      id: "child",
      name: "Child",
      parentDeckId: "parent",
      overrides: { dailyLimits: { newPerDay: 3 }, desiredRetention: 0.92 },
    },
    { ...baseDeck, id: "other", name: "Other" },
  ],
  presets: [
    {
      ...entity,
      id: "preset",
      name: "Preset",
      isDefault: true,
      config: { ...DEFAULT_DECK_PRESET_CONFIG, desiredRetention: 0.94, newSortOrder: "random" },
    },
  ],
  filteredDecks: [
    {
      ...entity,
      id: "filter",
      name: "Cram",
      filters: [{ search: "tag:keep", limit: 12, order: "random" }],
      reschedule: false,
      cramDelays: DEFAULT_FILTERED_DECK_CRAM_DELAYS,
      lastBuiltAt: timestampMs,
    },
  ],
  noteTypes: [
    {
      ...entity,
      id: "basic",
      name: "Basic",
      kind: "standard",
      builtInKind: null,
      css: ".card { background-image: url(openstudy-media://static) }",
      fields: ["Front", "Back"].map((name, ordinal) => ({
        name,
        id: name,
        ordinal,
        sticky: false,
        rtl: false,
        kind: "rich_text",
      })),
      cardTemplates: [
        template,
        {
          ...template,
          id: "second",
          name: "Second",
          ordinal: 1,
          frontTemplate: "{{Back}}",
          backTemplate: "{{Front}}",
        },
      ],
    },
  ],
  notes: [
    {
      ...entity,
      id: "note",
      noteTypeId: "basic",
      sortFieldNormalized: "",
      trashedAt: null,
      fields: {
        Front:
          '<img src="openstudy-media://diagram">[sound:openstudy-media://audio]<img src="openstudy-media://missing">',
        Back: '<span style="background:url(openstudy-media://diagram2)">Back</span>',
      },
      tags: ["Marked", "keep"],
    },
    {
      ...entity,
      id: "trash",
      noteTypeId: "basic",
      sortFieldNormalized: "",
      trashedAt: timestampMs,
      fields: { Front: "No" },
      tags: [],
    },
  ],
  cards: [
    ["card1", "first", "child"],
    ["card2", "second", "other"],
    ["orphan", "second", "child"],
  ].map(([id = "", generationKey = "", deckId = ""]) => ({
    ...entity,
    id,
    noteId: "note",
    generationKey,
    deckId,
    scheduling: { ...createInitialSchedulingState(), suspended: true, filteredDeckId: "filter" },
    trashedAt: id === "orphan" ? timestampMs : null,
    trashReason: id === "orphan" ? "orphan" : null,
  })),
  originalNoteGuids: new Map([["note", "AnkiGuid"]]),
  mediaAssets: [
    ["diagram", "cafe\u0301.png"],
    ["diagram2", "café.png"],
    ["static", "art.png"],
    ["audio", "say.wav"],
  ].map(([id = "", originalFilename = ""]) => ({
    ...entity,
    id,
    originalFilename,
    byteSize: png.length,
    mimeType: id === "audio" ? "audio/wav" : "image/png",
    sha256: "",
    isStaticTemplateAsset: false,
  })),
};

const readMedia = () => png;

test("Anki timestamp IDs are not future-dated and stay stable across scopes and export times", () => {
  using full = readAnkiArchive(
    createAnkiExport(source, { scope: { format: "colpkg" }, includeMedia: false }, readMedia).bytes,
  );
  using subtree = readAnkiArchive(
    createAnkiExport(
      { ...source, timestampMs: timestampMs + 86_400_000 },
      { scope: { format: "apkg", deckIds: ["child"] }, includeMedia: false },
      readMedia,
    ).bytes,
  );
  const { notes, cards } = full.decoded;
  expect(notes).toHaveLength(1);
  expect(cards).toHaveLength(2);
  for (const rows of [notes, cards]) {
    expect(new Set(rows.map(({ id }) => id)).size).toBe(rows.length);
    for (const { id } of rows) {
      expect(id).toBeGreaterThan(0);
      expect(id).toBeLessThanOrEqual(timestampMs);
    }
  }
  expect(subtree.decoded.notes.map(({ id }) => id)).toEqual(notes.map(({ id }) => id));
  expect(subtree.decoded.cards.map(({ id }) => id)).toEqual(
    cards.filter(({ ordinal }) => ordinal === 0).map(({ id }) => id),
  );
});

test("createAnkiExport scopes Cards to Home Deck subtrees and keeps contributing content and dependencies", () => {
  const deck = createAnkiExport(
    source,
    { scope: { format: "apkg", deckIds: ["parent"] }, includeMedia: true },
    readMedia,
  );
  using partial = readAnkiArchive(deck.bytes);
  expect(partial.decoded.diagnostics).toEqual([]);
  expect(partial.decoded.decks.map(({ name }) => name).sort()).toEqual(["Parent", "Parent::Child"]);
  expect(partial.decoded.notes[0]).toMatchObject({ guid: "AnkiGuid", tags: ["keep"] });
  expect(partial.decoded.notetypes[0]?.templates).toHaveLength(2);
  expect(partial.decoded.cards).toEqual([
    expect.objectContaining({ ordinal: 0, queue: 0, cardType: 0, originalDeckId: 0, flags: 0 }),
  ]);
  expect(partial.decoded.revlogs).toEqual([]);
  expect(deck.report.findings).toContainEqual(
    expect.objectContaining({ reason: expect.stringMatching(/regenerate missing Sibling/) }),
  );

  const full = createAnkiExport(
    source,
    { scope: { format: "colpkg" }, includeMedia: false },
    readMedia,
  );
  using collection = readAnkiArchive(full.bytes);
  expect(collection.decoded.notes).toHaveLength(1);
  expect(collection.decoded.cards).toHaveLength(2);
  expect(collection.decoded.cards.find(({ ordinal }) => ordinal === 0)?.id).toBe(
    partial.decoded.cards[0]?.id,
  );
  expect(collection.decoded.notes[0]?.id).toBe(partial.decoded.notes[0]?.id);
  expect(collection.decoded.decks).toContainEqual(
    expect.objectContaining({
      name: "Parent::Child",
      newLimit: 3,
      desiredRetention: expect.closeTo(0.92),
    }),
  );
  const [preset] = collection.decoded.deckConfigs;
  const filtered = collection.decoded.decks.find((item) => item.kind === "filtered");
  if (!preset || !filtered) throw new Error("Missing exported definitions");
  expect(mapAnkiDeckPreset(preset, collection.decoded.collection)).toMatchObject({
    config: { desiredRetention: 0.94, newSortOrder: "random" },
    issues: [],
  });
  expect(mapAnkiFilteredDeck(filtered)).toMatchObject({
    ok: true,
    definition: {
      reschedule: false,
      filters: [{ search: "tag:keep", limit: 12, order: "random" }],
    },
  });
});

test("createAnkiExport round-trips Home Deck schedules, FSRS memory and same-day flags across DST", () => {
  const now = Date.parse("2025-03-09T08:30:00Z"); // 04:30 EDT, before a 5 AM rollover
  const dueAt = Date.parse("2025-03-09T08:31:00Z");
  const lastReviewAt = Date.parse("2025-03-07T12:00:00Z");
  const receiving = { timezone: "America/New_York", dayRolloverHour: 5 };
  const initial = createInitialSchedulingState(90);
  const [overdueCard, learningCard] = source.cards;
  const [note] = source.notes;
  if (!overdueCard || !learningCard || !note) throw new Error("Incomplete scheduling fixture");
  const scheduledSource: AnkiExportCollection = {
    ...source,
    timestampMs: now,
    timezone: receiving.timezone,
    rolloverHour: receiving.dayRolloverHour,
    decks: source.decks.map((deck) => ({
      ...deck,
      overrides: {
        ...deck.overrides,
        todayDailyLimits: {
          newPerDay: 0,
          studyDay: deck.id === "child" ? "2025-03-08" : "2025-03-07",
        },
      },
    })),
    cards: [
      {
        ...overdueCard,
        scheduling: {
          ...initial,
          state: "review",
          dueDay: "2025-03-06",
          scheduledDays: 10,
          reps: 13,
          lapses: 2,
          stability: 3.125,
          difficulty: 4.5,
          lastReviewAt,
          lastReviewStudyDay: "2025-03-07",
          filteredDeckId: "filter",
          filteredOrder: 1,
          filteredCramDueAt: now + 300_000,
          buriedUntilDay: "2025-03-08",
          buryKind: "manual",
        },
      },
      {
        ...learningCard,
        scheduling: {
          ...initial,
          state: "learning",
          dueAt,
          stepIndex: 1,
          scheduledDays: 0,
          suspended: true,
          reps: 2,
        },
      },
      {
        ...overdueCard,
        id: "day-learn",
        noteId: "day-note",
        scheduling: {
          ...initial,
          state: "relearning",
          dueDay: "2025-03-10",
          scheduledDays: 3,
          stepIndex: 0,
          buriedUntilDay: "2025-03-07",
          buryKind: "sibling",
        },
      },
      {
        ...overdueCard,
        id: "new",
        noteId: "new-note",
        scheduling: {
          ...initial,
          newPosition: 125,
          buriedUntilDay: "2025-03-08",
          buryKind: "sibling",
        },
      },
    ],
    notes: [
      ...source.notes,
      ...["day-note", "new-note"].map((id) => ({ ...note, id, tags: [id] })),
    ],
  };
  using archive = readAnkiArchive(
    createAnkiExport(
      scheduledSource,
      { scope: { format: "colpkg" }, includeMedia: false },
      readMedia,
    ).bytes,
  );
  const { collection, cards, decks, deckConfigs, notes } = archive.decoded;
  const context = { collection, now, receiving };
  const [preset] = deckConfigs;
  if (!preset) throw new Error("Expected exported Deck Preset");
  expect(collection.rawConfig).toMatchObject({
    fsrs: true,
    rollover: 5,
    localOffset: 240,
    nextPos: 126,
  });
  const studyDay = verifyAnkiSourceStudyDay(collection, now);
  expect(studyDay).not.toBeNull();
  const findCard = (tag: string, ordinal = 0) => {
    const result = cards.find(
      (card) =>
        card.ordinal === ordinal &&
        notes.some((note) => note.id === card.noteId && note.tags.includes(tag)),
    );
    if (!result) throw new Error(`Expected exported Card ${tag}/${ordinal}`);
    return result;
  };
  const review = findCard("keep");
  const home = decks.find((deck) => deck.id === review.deckId);
  expect(home?.name).toBe("Parent::Child");
  expect(review).toMatchObject({ queue: -3, cardType: 2, originalDeckId: 0, originalDue: 0 });
  expect(mapAnkiCardSchedule(review, context, preset)).toMatchObject({
    issues: [],
    scheduling: {
      state: "review",
      dueDay: "2025-03-06",
      buriedUntilDay: "2025-03-08",
      buryKind: "manual",
      reps: 13,
      lapses: 2,
      scheduledDays: 10,
      newPosition: 90,
      filteredDeckId: null,
    },
  });
  expect(review.data).toMatchObject({ fsrsDesiredRetention: 0.92 });
  const presetConfig = mapAnkiDeckPreset(preset, collection).config;
  expect(
    migrateAnkiMemory({
      card: review,
      history: [],
      context,
      sourcePreset: preset,
      targetPreset: { ...presetConfig, desiredRetention: 0.92 },
    }),
  ).toMatchObject({
    outcome: "snapshot",
    stability: 3.125,
    difficulty: 4.5,
    lastReviewAt,
  });
  const suspended = findCard("keep", 1);
  expect(suspended).toMatchObject({ queue: -1, cardType: 1, due: 1_741_509_060 });
  expect(mapAnkiCardSchedule(suspended, context, preset).scheduling).toMatchObject({
    state: "learning",
    dueAt,
    suspended: true,
    stepIndex: 1,
  });
  const dayLearn = findCard("day-note");
  expect(dayLearn).toMatchObject({ queue: 3, cardType: 3 });
  expect(mapAnkiCardSchedule(dayLearn, context, preset).scheduling).toMatchObject({
    state: "relearning",
    dueDay: "2025-03-10",
    buriedUntilDay: null,
    stepIndex: 0,
  });
  expect(findCard("new-note")).toMatchObject({ queue: -2, cardType: 0, due: 125 });
  expect(
    home?.kind === "normal" &&
      mapAnkiDeckOverrides(home, collection, studyDay, "2025-03-08").overrides,
  ).toMatchObject({
    dailyLimits: { newPerDay: 3 },
    todayDailyLimits: { newPerDay: 0, studyDay: "2025-03-08" },
  });
  expect(decks.find(({ name }) => name === "Other")).toMatchObject({ newLimitToday: null });

  using contentOnly = readAnkiArchive(
    createAnkiExport(
      scheduledSource,
      {
        scope: { format: "colpkg" },
        includeMedia: false,
        includeScheduling: false,
      },
      readMedia,
    ).bytes,
  );
  for (const card of contentOnly.decoded.cards)
    expect(card).toMatchObject({
      cardType: 0,
      queue: 0,
      reps: 0,
      lapses: 0,
      interval: 0,
      left: 0,
      factor: 0,
      data: {
        fsrsStability: null,
        fsrsDifficulty: null,
        lastReviewTimeSecs: null,
        originalPosition: null,
      },
    });
  expect(contentOnly.decoded.revlogs).toEqual([]);
});

test("createAnkiExport assigns flat NFC media names and rewrites references independently of the media switch", () => {
  const scope = { format: "apkg", deckIds: ["child"] } as const;
  const included = createAnkiExport(source, { scope, includeMedia: true }, readMedia);
  const omitted = createAnkiExport(source, { scope, includeMedia: false }, readMedia);
  using withMedia = readAnkiArchive(included.bytes);
  using withoutMedia = readAnkiArchive(omitted.bytes);
  expect(withMedia.decoded.mediaManifest.map(({ filename }) => filename).sort()).toEqual([
    "_art.png",
    "café-2.png",
    "café.png",
    "say.wav",
  ]);
  expect(withoutMedia.decoded.mediaManifest).toEqual([]);
  expect(withMedia.decoded.notes).toEqual(withoutMedia.decoded.notes);
  expect(withMedia.decoded.notes[0]?.fields).toEqual([
    '<img src="café.png">[sound:say.wav]<img src="about:blank">',
    '<span style="background:url(&quot;café-2.png&quot;)">Back</span>',
  ]);
  expect(withMedia.decoded.notetypes[0]).toMatchObject({
    css: '.card { background-image: url("_art.png") }',
    templates: [
      expect.objectContaining({ questionFormat: '<img src="_art.png">{{Front}}' }),
      expect.anything(),
    ],
  });
  for (const result of [included, omitted])
    expect(result.report.findings).toContainEqual(
      expect.objectContaining({ reason: expect.stringMatching(/Missing Media Asset/), count: 1 }),
    );
  expect(omitted.report.findings).toContainEqual(
    expect.objectContaining({ reason: expect.stringMatching(/intentionally omitted/), count: 4 }),
  );
});

test("createAnkiExport emits native grouped Image Occlusion with preserved ordinals and keeps IO Enhanced Standard", () => {
  const builtin = IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE;
  const io = {
    ...entity,
    id: "io",
    name: builtin.name,
    kind: builtin.kind,
    builtInKind: builtin.builtInKind,
    css: builtin.css,
    fields: builtin.fields.map((field, ordinal) => ({ ...field, ordinal, id: field.name })),
    cardTemplates: [
      {
        ...template,
        noteTypeId: "io",
        frontTemplate: "{{Occlusion}}",
        backTemplate: "{{Occlusion}}",
      },
    ],
  };
  const payload = serializeImageOcclusionPayload({
    imageAssetId: "diagram",
    naturalWidth: 100,
    naturalHeight: 50,
    revealMode: "hide-all-guess-one",
    shapes: [
      { id: "one", groupId: "c3", kind: "rect", x: 0.1, y: 0.1, width: 0.2, height: 0.2 },
      {
        id: "two",
        groupId: "c3",
        kind: "ellipse",
        cx: 0.4,
        cy: 0.4,
        rx: 0.05,
        ry: 0.1,
        rotation: 30,
      },
      {
        id: "three",
        groupId: "native-group",
        kind: "polygon",
        points: [
          { x: 0.5, y: 0.5 },
          { x: 0.7, y: 0.5 },
          { x: 0.6, y: 0.7 },
        ],
      },
    ],
  });
  const note = source.notes[0];
  const card = source.cards[0];
  if (!note || !card) throw new Error("Incomplete fixture");
  using legacyArchive = readAnkiArchive(buildImageOcclusionEnhancedFixture());
  const legacyType = legacyArchive.decoded.notetypes[0];
  if (!legacyType) throw new Error("Incomplete legacy fixture");
  const context = {
    collectionId: entity.collectionId,
    now: timestampMs,
    newId: () => crypto.randomUUID(),
    deckIds: new Map(),
  };
  const mappedLegacy = mapAnkiNoteType(legacyType, context);
  if (!mappedLegacy.ok) throw new Error(mappedLegacy.reason);
  const legacyKey = mappedLegacy.noteType.cardTemplates[0]?.id ?? "";
  const result = createAnkiExport(
    {
      ...source,
      noteTypes: [io, mappedLegacy.noteType],
      notes: [
        {
          ...note,
          noteTypeId: "io",
          fields: {
            Occlusion: payload,
            Header: "Header",
            "Back Extra": "Extra",
            Comments: "Comment",
          },
        },
        {
          ...note,
          id: "copy",
          noteTypeId: mappedLegacy.noteType.id,
          fields: { Image: '<img src="openstudy-media://diagram">' },
        },
      ],
      cards: [
        { ...card, generationKey: "c3" },
        { ...card, id: "card-new", generationKey: "native-group" },
        { ...card, id: "legacy-card", noteId: "copy", generationKey: legacyKey },
      ],
    },
    { scope: { format: "colpkg" }, includeMedia: true },
    readMedia,
  );
  using staged = readAnkiArchive(result.bytes);
  const native = staged.decoded.notetypes.find(
    ({ originalStockKind }) => originalStockKind === "image_occlusion",
  );
  const nativeNote = staged.decoded.notes.find(({ guid }) => guid === "AnkiGuid");
  if (!native || !nativeNote) throw new Error("Missing exported native IO");
  expect(native.kind).toBe("cloze");
  expect(nativeNote.fields[0]?.match(/\{\{c3::/g)).toHaveLength(2);
  expect(
    staged.decoded.cards
      .filter(({ noteId }) => noteId === nativeNote.id)
      .map(({ ordinal }) => ordinal)
      .sort(),
  ).toEqual([0, 2]);
  const mapped = mapAnkiNoteType(native, context);
  if (!mapped.ok) throw new Error(mapped.reason);
  const schema = matchAnkiNoteTypeSchema(native, mapped.schema, mapped.noteType);
  if (!schema) throw new Error("Missing native IO mapping");
  const media = createAnkiMediaMapper(
    staged,
    () => "diagram",
    () => {},
  );
  const prepared = prepareAnkiImportNote(nativeNote, native, media);
  if (!prepared.ok) throw new Error(prepared.reason);
  const restored = mapAnkiNoteFields(prepared.note, mapped.noteType, schema);
  expect(restored).toMatchObject({
    fields: { Header: "Header", "Back Extra": "Extra", Comments: "Comment" },
  });
  expect(JSON.parse(restored?.fields.Occlusion ?? "{}")).toMatchObject({
    revealMode: "hide-all-guess-one",
    shapes: [
      expect.objectContaining({ groupId: "c3" }),
      expect.objectContaining({ groupId: "c3" }),
      expect.objectContaining({ groupId: "c1" }),
    ],
  });
  expect(staged.decoded.notetypes.find(({ name }) => name.endsWith("(Legacy IO)"))).toMatchObject({
    kind: "normal",
    originalStockKind: "unknown",
  });
});

test("createAnkiExport keeps colliding Deck paths distinct without pretending ambiguous searches are portable", () => {
  const [parent, child, other] = source.decks;
  const [filter] = source.filteredDecks;
  if (!parent || !child || !other || !filter) throw new Error("Incomplete fixture");
  const result = createAnkiExport(
    {
      ...source,
      decks: [
        parent,
        child,
        { ...other, name: parent.name },
        { ...child, id: "another", parentDeckId: other.id },
      ],
      filteredDecks: [
        { ...filter, filters: [{ search: "deck:Parent", limit: 12, order: "random" }] },
      ],
    },
    { scope: { format: "colpkg" }, includeMedia: false },
    readMedia,
  );
  using archive = readAnkiArchive(result.bytes);
  expect(archive.decoded.diagnostics).toEqual([]);
  expect(archive.decoded.decks.map(({ name }) => name).sort()).toEqual([
    "Parent",
    "Parent (2)",
    "Parent (2)::Child",
    "Parent::Child",
  ]);
  expect(result.report.findings).toContainEqual(
    expect.objectContaining({ reason: expect.stringMatching(/Duplicate Deck paths/), count: 2 }),
  );
  expect(result.report.findings).toContainEqual(
    expect.objectContaining({
      reason: expect.stringMatching(/Filtered Deck definitions.*omitted/),
      count: 1,
    }),
  );
});

test("createAnkiExport keeps a retained GUID assignable to verified Anki field and Card Template identities", () => {
  using input = readAnkiArchive(buildNativeImageOcclusionFixture());
  const original = input.decoded.notetypes[0];
  const originalNote = input.decoded.notes[0];
  if (!original || !originalNote) throw new Error("Incomplete fixture");
  const localized = {
    ...original,
    fields: original.fields.map((field) => ({
      ...field,
      id: field.ordinal < 2 ? BigInt(field.ordinal + 50) : null,
    })),
    templates: original.templates.map((face) => ({ ...face, id: 211n })),
  };
  const mapped = mapAnkiNoteType(localized, {
    collectionId: "collection",
    now: timestampMs,
    newId: () => crypto.randomUUID(),
    deckIds: new Map(),
  });
  if (!mapped.ok) throw new Error(mapped.reason);
  const schema = matchAnkiNoteTypeSchema(localized, mapped.schema, mapped.noteType);
  if (!schema) throw new Error("Missing source schema");
  const prepared = prepareAnkiImportNote(
    originalNote,
    localized,
    createAnkiMediaMapper(
      input,
      () => "diagram",
      () => {},
    ),
  );
  if (!prepared.ok) throw new Error(prepared.reason);
  const content = mapAnkiNoteFields(prepared.note, mapped.noteType, schema);
  const note = source.notes[0];
  const card = source.cards[0];
  if (!content || !note || !card) throw new Error("Incomplete native Note");
  const result = createAnkiExport(
    {
      ...source,
      noteTypes: [mapped.noteType],
      noteTypeBindings: new Map([[mapped.noteType.id, mapped.schema]]),
      notes: [{ ...note, noteTypeId: mapped.noteType.id, fields: content.fields }],
      cards: [{ ...card, generationKey: "c1" }],
    },
    { scope: { format: "apkg", deckIds: ["child"] }, includeMedia: true },
    readMedia,
  );
  using output = readAnkiArchive(result.bytes);
  const exported = output.decoded.notetypes[0];
  expect(output.decoded.notes[0]?.guid).toBe("AnkiGuid");
  expect(exported?.fields[0]?.id).toBe(50n);
  expect(exported?.fields[2]?.name).toBe("Title");
  expect(exported?.templates[0]?.id).toBe(211n);
  if (!exported) throw new Error("Missing exported Note Type");
  expect(matchAnkiNoteTypeSchema(exported, mapped.schema, mapped.noteType)).not.toBeNull();
});
