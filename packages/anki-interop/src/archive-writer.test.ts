import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { zstdDecompressSync } from "node:zlib";
import { readAnkiArchive, writeAnkiArchive } from "./index";
import { decodeMediaEntries } from "./protobuf";
import { DEFAULT_ANKI_READER_LIMITS } from "./types";
import { createZipArchive, extractZipEntry, parseZipArchive } from "./zip";

test("writeAnkiArchive emits the Anki V3 wire format with a readable V11 upgrade notice", () => {
  const bytes = writeAnkiArchive({
    timestampMs: 1_700_000_000_000,
    config: { schedVer: 2 },
    decks: [],
    deckConfigs: [],
    notetypes: [],
    notes: [],
    cards: [],
    media: [{ filename: "café.png", bytes: Uint8Array.of(1, 2, 3) }],
  });
  const zip = parseZipArchive(bytes, DEFAULT_ANKI_READER_LIMITS);
  expect([...zip.entries.keys()]).toEqual([
    "meta",
    "collection.anki21b",
    "collection.anki2",
    "0",
    "media",
  ]);
  function entry(name: string) {
    const record = zip.entries.get(name);
    if (!record) throw new Error(`Missing ${name}`);
    return extractZipEntry(zip, name, { maxOutputLength: 1_000_000 });
  }
  expect(entry("meta")).toEqual(Uint8Array.of(8, 3));
  using modern = Database.deserialize(zstdDecompressSync(entry("collection.anki21b")));
  expect(
    modern
      .query<{ name: string }, []>(
        "SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name",
      )
      .values()
      .flat(),
  ).toEqual([
    "cards",
    "col",
    "config",
    "deck_config",
    "decks",
    "fields",
    "graves",
    "notes",
    "notetypes",
    "revlog",
    "tags",
    "templates",
  ]);
  const manifest = decodeMediaEntries(zstdDecompressSync(entry("media")));
  expect(manifest.entries[0]).toMatchObject({ name: "café.png", size: 3, legacyZipFilename: null });
  expect(Buffer.from(manifest.entries[0]?.sha1 ?? []).toString("hex")).toBe(
    "7037807198c22a7d2b0807371d763779a84fdfcf",
  );
  using staged = readAnkiArchive(bytes);
  expect(staged.decoded.databaseSchemaVersion).toBe(18);
  expect(staged.decoded.diagnostics).toEqual([]);
  expect(staged.readMediaPayload("0")).toEqual(Uint8Array.of(1, 2, 3));
  using legacy = readAnkiArchive(
    createZipArchive([{ name: "collection.anki2", data: entry("collection.anki2") }]),
  );
  expect(legacy.decoded.databaseSchemaVersion).toBe(11);
  expect(legacy.decoded.notes[0]?.fields[0]).toBe(
    "Please update to the latest Anki version, then import the .colpkg/.apkg file again.",
  );
  expect(legacy.decoded.cards).toHaveLength(1);
  expect(legacy.decoded.diagnostics).toEqual([]);
});
