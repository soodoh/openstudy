import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { constants, zstdCompressSync } from "node:zlib";

import { buildAnkiArchiveFixture } from "./archive-fixtures";
import { AnkiArchiveError, type AnkiReaderLimits, readAnkiArchive } from "./index";
import { DEFAULT_ANKI_READER_LIMITS } from "./types";
import { extractZipEntry, parseZipArchive } from "./zip";

test.each([1, 2, 3] as const)("decodes Anki package V%i and numbered media", (version) => {
  using staged = readAnkiArchive(buildAnkiArchiveFixture({ version }));
  const decoded = staged.decoded;
  expect(decoded.packageVersion).toBe(version);
  expect(decoded.databaseSchemaVersion).toBe(version === 3 ? 18 : 11);
  expect(decoded.databaseEntryName).toBe(
    ({ 1: "collection.anki2", 2: "collection.anki21", 3: "collection.anki21b" } as const)[version],
  );
  expect(decoded.collection).toMatchObject({
    creationTimestampSecs: 1700000000,
    rolloverHour: 4,
    creationOffsetMinutes: 300,
    sourceSchedulerVersion: 2,
  });
  expect(decoded.notetypes[0]).toMatchObject({
    name: "Basic",
    fields: [{ name: "Front" }, { name: "Back" }],
    templates: [{ questionFormat: "{{Front}}", answerFormat: "{{Back}}" }],
  });
  expect(decoded.decks[0]).toMatchObject({ kind: "normal", name: "Default::Child", configId: 1 });
  expect(decoded.deckConfigs[0]).toMatchObject({
    learnSteps: [1, 10],
    relearnSteps: [10],
    reviewsPerDay: 200,
  });
  expect(decoded.notes[0]).toMatchObject({
    guid: "fixture-guid",
    fields: [`Front V${version}`, "Back"],
    tags: ["one", "two"],
  });
  expect(decoded.cards[0]).toMatchObject({ id: 20, due: 1700000600, cardType: 2, queue: 1 });
  expect(decoded.revlogs[0]).toMatchObject({ cardId: 20, interval: -600, ease: 2 });
  expect(decoded.mediaManifest[0]).toMatchObject({
    filename: "café.png",
    zipEntryName: "0",
    compressed: version === 3,
  });
  expect(staged.readMediaPayload("0")).toEqual(Uint8Array.of(1, 3, 5, 7));
  expect(decoded.diagnostics).toEqual([]);
});

test("reads a standalone WAL-mode V3 database exported by Anki Desktop", () => {
  const bytes = readFileSync(new URL("../fixtures/desktop-26.09.5.apkg", import.meta.url));
  withStagingRoot((stagingRootDir) => {
    {
      using staged = readAnkiArchive(bytes, { stagingRootDir });
      expect(staged.decoded.packageVersion).toBe(3);
      expect(staged.decoded.collection.sourceSchedulerVersion).toBe(2);
      expect(staged.decoded.notes.map(({ fields }) => fields)).toEqual([
        ["Anki Desktop WAL fixture", "Created in a disposable collection"],
      ]);
      expect(staged.decoded.cards).toHaveLength(1);
      expect(staged.decoded.diagnostics).toEqual([]);
      expect(readdirSync(staged.stagingDir)).toEqual(["collection.sqlite"]);
    }
    expect(readdirSync(stagingRootDir)).toEqual([]);
  }, "Anki # acceptance % ? ");
});

function legacyArchiveWithSqliteVersions(writeVersion: number, readVersion: number): Buffer {
  const original = buildAnkiArchiveFixture({ version: 1 });
  const zip = parseZipArchive(original, DEFAULT_ANKI_READER_LIMITS);
  const payload = extractZipEntry(zip, "collection.anki2", {
    maxOutputLength: DEFAULT_ANKI_READER_LIMITS.maxDatabaseExpandedBytes,
  });
  payload.set([writeVersion, readVersion], 18);
  return Buffer.from(buildAnkiArchiveFixture({ version: 1, collectionPayload: payload }));
}

test("normalizing a stored WAL image does not mutate the input archive Buffer", () => {
  const bytes = legacyArchiveWithSqliteVersions(2, 2);
  const before = Buffer.from(bytes);
  using staged = readAnkiArchive(bytes);
  expect(staged.decoded.notes[0]?.fields).toEqual(["Front V1", "Back"]);
  expect(bytes.equals(before)).toBe(true);
});

test.each([
  [1, 2],
  [2, 1],
] as const)(
  "rejects mixed SQLite format versions %i/%i before opening the collection",
  (writeVersion, readVersion) => {
    expectReadFailure(
      legacyArchiveWithSqliteVersions(writeVersion, readVersion),
      "CORRUPT_COLLECTION_DATABASE",
    );
  },
);

test("prefers an explicit V1 metadata version over a present V2 database", () => {
  using staged = readAnkiArchive(buildAnkiArchiveFixture({ version: 2, metadataVersion: 1 }));
  expect(staged.decoded.packageVersion).toBe(1);
  expect(staged.decoded.notes[0]?.fields[0]).toStartWith("Please update");
});

test.each([
  { metadataVersion: 9, code: "UNSUPPORTED_PACKAGE_VERSION" },
  { metadataVersion: null, media: null, code: "CORRUPT_METADATA" },
  { collectionPayload: null, code: "MISSING_COLLECTION_DATABASE" },
  { collectionPayload: Uint8Array.of(1, 2, 3), code: "CORRUPT_COLLECTION_DATABASE" },
] as const)(
  "rejects modern package $code without reading the legacy stub",
  ({ code, ...options }) => {
    expectReadFailure(buildAnkiArchiveFixture({ version: 3, ...options }), code);
  },
);

test("rejects unsafe and ambiguous archive entry names", () => {
  const data = Uint8Array.of(1);
  for (const [name, code] of [
    ["../fixture", "PATH_TRAVERSAL"],
    ["meta", "DUPLICATE_ENTRY"],
    ["META", "AMBIGUOUS_ENTRY"],
  ] as const) {
    expectReadFailure(
      buildAnkiArchiveFixture({ version: 3, extraEntries: [{ name, data }] }),
      code,
    );
  }
});

test("rejects archive and entry-count limits at the public reader", () => {
  const archive = buildAnkiArchiveFixture({ version: 3 });
  expectReadFailure(archive, "ARCHIVE_SIZE_LIMIT_EXCEEDED", {
    maxArchiveBytes: archive.length - 1,
  });
  expectReadFailure(archive, "ENTRY_COUNT_LIMIT_EXCEEDED", { maxEntryCount: 2 });
});

test("enforces ZIP, zstd and aggregate expansion limits on tiny fixtures", () => {
  const legacy = buildAnkiArchiveFixture({ version: 2 });
  expectReadFailure(legacy, "EXPANSION_LIMIT_EXCEEDED", { maxDatabaseExpandedBytes: 1024 });
  const modern = buildAnkiArchiveFixture({ version: 3, legacyStub: false });
  expectReadFailure(modern, "EXPANSION_LIMIT_EXCEEDED", { maxDatabaseExpandedBytes: 1024 });
  expectReadFailure(modern, "EXPANSION_LIMIT_EXCEEDED", { maxSingleMediaExpandedBytes: 3 });
  expectReadFailure(modern, "EXPANSION_LIMIT_EXCEEDED", { maxTotalExpandedBytes: 1024 });
});

test("rejects non-SQLite bytes and invalid SQLite structures", () => {
  expectReadFailure(
    buildAnkiArchiveFixture({ version: 1, collectionPayload: Uint8Array.of(1, 2, 3) }),
    "CORRUPT_COLLECTION_DATABASE",
  );
  expectReadFailure(
    buildAnkiArchiveFixture({
      version: 1,
      configureDatabase(db) {
        db.exec("DROP TABLE cards");
      },
    }),
    "CORRUPT_COLLECTION_DATABASE",
  );
  expectReadFailure(
    buildAnkiArchiveFixture({
      version: 1,
      configureDatabase(db) {
        db.exec("UPDATE col SET ver=18");
      },
    }),
    "UNSUPPORTED_DATABASE_SCHEMA",
  );
});

test("reads HTML as inert text and leaves V3 collation-like record text unchanged", () => {
  const content = "<script>throw new Error('not executed');</script>COLLATE unicase";
  using staged = readAnkiArchive(
    buildAnkiArchiveFixture({
      version: 3,
      configureDatabase(db) {
        db.run("UPDATE notes SET flds = ?", [`${content}\x1fBack`]);
      },
    }),
  );
  expect(staged.decoded.notes[0]?.fields).toEqual([content, "Back"]);
  expect(staged.decoded.notetypes[0]?.fields).toHaveLength(2);
});

test("disposes a populated stage and does not permit further reads", () => {
  withStagingRoot((stagingRootDir) => {
    const staged = readAnkiArchive(buildAnkiArchiveFixture({ version: 3 }), { stagingRootDir });
    expect(readdirSync(stagingRootDir)).toHaveLength(1);
    staged[Symbol.dispose]();
    staged.cleanup();
    expect(readdirSync(stagingRootDir)).toEqual([]);
    expect(() => staged.readMediaPayload("0")).toThrow(AnkiArchiveError);
  });
});

function withStagingRoot(run: (root: string) => void, prefix = "openstudy-anki-test-"): void {
  const root = mkdtempSync(join(tmpdir(), prefix));
  try {
    run(root);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

function expectReadFailure(
  bytes: Uint8Array,
  code: AnkiArchiveError["code"],
  limits?: Partial<AnkiReaderLimits>,
): void {
  withStagingRoot((stagingRootDir) => {
    let thrown: unknown;
    try {
      using _staged = readAnkiArchive(bytes, { stagingRootDir, limits });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(AnkiArchiveError);
    expect(thrown).toHaveProperty("code", code);
    expect(readdirSync(stagingRootDir)).toEqual([]);
  });
}

test.each([1, 3] as const)(
  "upgrades the source V1 scheduler independently of package V%i",
  (version) => {
    using staged = readAnkiArchive(buildAnkiArchiveFixture({ version, sourceSchedulerVersion: 1 }));
    expect(staged.decoded.collection).toMatchObject({
      sourceSchedulerVersion: 1,
      schedulerV1Upgraded: true,
    });
    expect(staged.decoded.cards[0]).toMatchObject({
      cardType: 3,
      queue: 1,
      due: 1700000600,
      left: 1002,
    });
    expect(staged.decoded.revlogs[0]).toMatchObject({ ease: 3, reviewKind: 2 });
  },
);

test("upgrades V1 filtered preview, rescheduling, and custom step counts", () => {
  using staged = readAnkiArchive(
    buildAnkiArchiveFixture({
      version: 2,
      sourceSchedulerVersion: 1,
      configureDatabase(db) {
        db.exec(`
      UPDATE col SET decks = json_insert(decks,
        '$.2', json('{"id":2,"name":"Preview","mod":1700000000,"dyn":1,"resched":false,"terms":[["is:new",10,0]],"delays":[1,2,3]}'),
        '$.3', json('{"id":3,"name":"Reschedule","mod":1700000000,"dyn":1,"resched":true,"terms":[["is:review",10,0]]}'));
      INSERT INTO cards VALUES
        (21, 10, 2, 0, 1700000001, 0, 1, 1, 1700000600, 0, 0, 0, 0, 2003, 1, 1, 0, ''),
        (22, 10, 3, 0, 1700000001, 0, 2, 0, -100000, 8, 2500, 3, 0, 0, 15, 1, 0, ''),
        (23, 10, 2, 0, 1700000001, 0, 0, 0, -100001, 0, 0, 0, 0, 0, 16, 1, 0, '');
      INSERT INTO revlog VALUES
        (1700000000124, 20, 0, 3, -60, -600, 2500, 600, 0),
        (1700000000125, 20, 0, 2, 3, 2, 2500, 600, 1);
    `);
      },
    }),
  );
  const card = (id: number) => staged.decoded.cards.find((card) => card.id === id);
  expect(card(21)).toMatchObject({ cardType: 0, queue: 4, left: 2, originalDeckId: 1 });
  expect(card(22)).toMatchObject({ cardType: 2, queue: 2, due: -100000, originalDue: 15 });
  expect(card(23)).toMatchObject({ cardType: 0, queue: 2, originalDue: 16 });
  expect(staged.decoded.revlogs.map((row) => row.ease)).toEqual([3, 4, 2]);
});

test("rejects a truncated modern media frame after staging valid siblings", () => {
  const bytes = Uint8Array.of(1, 2, 3);
  const frame = zstdCompressSync(bytes, { params: { [constants.ZSTD_c_checksumFlag]: 1 } });
  expectReadFailure(
    buildAnkiArchiveFixture({
      version: 3,
      media: [
        { filename: "valid.png", bytes },
        { filename: "truncated.png", bytes, zipPayload: frame.subarray(0, frame.length - 1) },
      ],
    }),
    "MEDIA_INTEGRITY_MISMATCH",
  );
});

test("diagnoses missing numbered media while preserving the next manifest ordinal", () => {
  const bytes = Uint8Array.of(1, 2, 3);
  using staged = readAnkiArchive(
    buildAnkiArchiveFixture({
      version: 3,
      media: [
        { filename: "missing.png", bytes, zipPayload: null },
        { filename: "valid.png", bytes },
      ],
    }),
  );
  expect(staged.decoded.diagnostics).toContainEqual(
    expect.objectContaining({ code: "MISSING_MEDIA_PAYLOAD", entityId: "0" }),
  );
  expect(staged.readMediaPayload("1")).toEqual(bytes);
});

test("keeps valid siblings and diagnoses missing or malformed legacy records", () => {
  using staged = readAnkiArchive(
    buildAnkiArchiveFixture({
      version: 1,
      configureDatabase(db) {
        db.exec(`
      UPDATE col SET decks = json_insert(decks, '$.2', json('{"id":2,"dyn":0,"conf":1}'));
      INSERT INTO notes VALUES
        (11, NULL, 100, 1700000001, 0, '', 'No GUID', 'No GUID', 123, 0, ''),
        (12, 'unknown-type', 999, 1700000001, 0, '', 'Has no Note Type', 'Has no Note Type', 123, 0, '');
      INSERT INTO cards VALUES (22, 10, 1, 0, 1700000001, 0, 0, 0, NULL, 0, 0, 0, 0, 0, 0, 0, 0, '');
      UPDATE cards SET data = '{"s":"bad"}' WHERE id = 20;
      INSERT INTO revlog VALUES (1700000000124, 20, 0, 123, 1, 1, 2500, 400, 1);
    `);
      },
    }),
  );
  const { notes, cards, decks, revlogs, diagnostics } = staged.decoded;
  expect(notes.map(({ id }) => id)).toEqual([10, 12]);
  expect(cards.map(({ id, data }) => ({ id, data }))).toEqual([{ id: 20, data: null }]);
  expect(decks.map(({ id }) => id)).toEqual([1]);
  expect(revlogs.map(({ id }) => id)).toEqual([1700000000123]);
  expect(diagnostics).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ code: "MALFORMED_NOTE", entityId: "11" }),
      expect.objectContaining({ code: "MISSING_NOTETYPE", entityId: "12" }),
      expect.objectContaining({ code: "MALFORMED_CARD", entityId: "22" }),
      expect.objectContaining({ code: "MALFORMED_CARD_DATA", entityId: "20" }),
      expect.objectContaining({ code: "MALFORMED_DECK", entityId: "2" }),
      expect.objectContaining({ code: "MALFORMED_REVLOG", entityId: "1700000000124" }),
    ]),
  );
});

test("diagnoses malformed modern protobuf and scheduler config without guessing", () => {
  using staged = readAnkiArchive(
    buildAnkiArchiveFixture({
      version: 3,
      configureDatabase(db) {
        db.exec(`UPDATE fields SET config = x'80' WHERE ord = 1;
      UPDATE config SET val = x'7b' WHERE key = 'schedVer';
      INSERT INTO decks VALUES (2, 'Bad deck', 1700000000, 0, x'', x'80');`);
      },
    }),
  );
  expect(staged.decoded.notetypes[0]?.fields.map((field) => field.name)).toEqual(["Front"]);
  expect(staged.decoded.decks.map(({ id }) => id)).toEqual([1]);
  expect(staged.decoded.collection.sourceSchedulerVersion).toBeNull();
  expect(staged.decoded.cards[0]?.cardType).toBe(2);
  expect(staged.decoded.diagnostics).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ code: "MALFORMED_FIELD", entityId: "100:1" }),
      expect.objectContaining({ code: "MALFORMED_DECK", entityId: "2" }),
      expect.objectContaining({ code: "MALFORMED_CONFIG", entityId: "schedVer" }),
    ]),
  );
});

test("does not guess a legacy package version when meta is malformed", () => {
  expectReadFailure(
    buildAnkiArchiveFixture({
      version: 2,
      extraEntries: [{ name: "meta", data: Uint8Array.of(8) }],
    }),
    "CORRUPT_METADATA",
  );
});

test("uses Anki's scheduler V1 default only when the source key is absent", () => {
  using staged = readAnkiArchive(
    buildAnkiArchiveFixture({
      version: 2,
      configureDatabase(db) {
        db.exec("UPDATE col SET conf = json_remove(conf, '$.schedVer')");
      },
    }),
  );
  expect(staged.decoded.collection).toMatchObject({
    sourceSchedulerVersion: 1,
    schedulerV1Upgraded: true,
  });
  expect(staged.decoded.cards[0]?.cardType).toBe(3);
});

test("builds byte-identical modern archive fixtures", () => {
  expect(buildAnkiArchiveFixture({ version: 3 })).toEqual(buildAnkiArchiveFixture({ version: 3 }));
});

test.each([1, 2, 3] as const)(
  "normalizes V%i manifest filenames while accepting identical byte aliases",
  (version) => {
    const image = Uint8Array.of(1, 2, 3);
    using staged = readAnkiArchive(
      buildAnkiArchiveFixture({
        version,
        media: [
          { filename: "cafe\u0301.png", bytes: image },
          { filename: "café.png", bytes: image },
        ],
      }),
    );
    expect(staged.decoded.mediaManifest.map(({ filename }) => filename)).toEqual([
      "café.png",
      "café.png",
    ]);
    expect(staged.readMediaPayload("0")).toEqual(staged.readMediaPayload("1"));
  },
);

test.each([1, 2, 3] as const)(
  "rejects V%i NFC-equivalent filenames with different payloads",
  (version) => {
    expectReadFailure(
      buildAnkiArchiveFixture({
        version,
        media: [
          { filename: "cafe\u0301.png", bytes: Uint8Array.of(1, 2, 3) },
          { filename: "café.png", bytes: Uint8Array.of(1, 2, 4) },
        ],
      }),
      "MEDIA_FILENAME_COLLISION",
    );
  },
);
