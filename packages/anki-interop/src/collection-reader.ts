import { type Database, SQLiteError } from "bun:sqlite";
import {
  finite,
  integer,
  json,
  MalformedRecord,
  nonemptyText,
  object,
  oneOf,
  parseRecord,
  readRows,
  text,
} from "./read-records";
import { upgradeSchedulerV1 } from "./scheduler-v1";
import { readSchema11 } from "./schema11";
import { readSchema18 } from "./schema18";
import { normalizeSchema18Collation } from "./schema18-collation";
import { openStagedSqlite } from "./staged-sqlite";
import {
  AnkiArchiveError,
  type AnkiCard,
  type AnkiCardData,
  type AnkiDatabaseSchemaVersion,
  type AnkiNote,
  type AnkiReadDiagnostic,
  type AnkiRevlogEntry,
} from "./types";

const SQLITE_MAGIC = Buffer.from("SQLite format 3\0");
const CORE_TABLES = ["col", "notes", "cards", "revlog"] as const;
const SCHEMA_18_TABLES = [
  "config",
  "notetypes",
  "fields",
  "templates",
  "decks",
  "deck_config",
] as const;
type AnkiTable = (typeof CORE_TABLES)[number] | (typeof SCHEMA_18_TABLES)[number];

export function validateCollectionHeader(bytes: Uint8Array): void {
  if (bytes.length < 100 || !SQLITE_MAGIC.equals(bytes.subarray(0, SQLITE_MAGIC.length))) {
    throw new AnkiArchiveError(
      "CORRUPT_COLLECTION_DATABASE",
      "Expected a SQLite collection database",
    );
  }
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const writeVersion = header.getUint8(18);
  const readVersion = header.getUint8(19);
  if (readVersion !== writeVersion || (readVersion !== 1 && readVersion !== 2)) {
    throw new AnkiArchiveError(
      "CORRUPT_COLLECTION_DATABASE",
      "Expected matching SQLite read and write format versions (rollback or WAL)",
    );
  }
  const encodedPageSize = header.getUint16(16);
  const pageSize = encodedPageSize === 1 ? 65_536 : encodedPageSize;
  if (pageSize < 512 || (pageSize & (pageSize - 1)) !== 0 || bytes.length % pageSize !== 0) {
    throw new AnkiArchiveError(
      "CORRUPT_COLLECTION_DATABASE",
      "Invalid SQLite collection page size or alignment",
    );
  }
  const pages = header.getUint32(28);
  if (
    pages !== 0 &&
    header.getUint32(24) === header.getUint32(92) &&
    pages !== bytes.length / pageSize
  ) {
    throw new AnkiArchiveError(
      "CORRUPT_COLLECTION_DATABASE",
      "SQLite collection page count does not match its file size",
    );
  }
}

function requireTables(db: Database, names: readonly AnkiTable[]): void {
  const tables = new Set(
    db
      .query<{ name: string }, []>(
        "SELECT name FROM main.sqlite_schema WHERE type = 'table' AND rootpage > 0",
      )
      .all()
      .map(({ name }) => name),
  );
  for (const name of names) {
    if (!tables.has(name)) throw new MalformedRecord(`Missing ordinary SQLite table ${name}`);
    // Do not evaluate input database expressions, even in otherwise ordinary tables.
    const columns = db.query<{ hidden: bigint }, []>(`PRAGMA main.table_xinfo(${name})`).all();
    if (columns.some(({ hidden }) => hidden !== 0n))
      throw new MalformedRecord(`Unexpected hidden column in ${name}`);
  }
}

function decodeCardData(value: unknown): AnkiCardData {
  const raw = text(value, "data");
  const data = raw === "" ? {} : object(json(raw), "card data");
  const num = (key: string) => (data[key] == null ? null : finite(data[key], key));
  const int = (key: string) => (data[key] == null ? null : integer(data[key], key));
  return {
    originalPosition: int("pos"),
    fsrsStability: num("s"),
    fsrsDifficulty: num("d"),
    fsrsDesiredRetention: num("dr"),
    decay: num("decay"),
    lastReviewTimeSecs: int("lrt"),
    customData: data.cd == null ? null : text(data.cd, "cd"),
  };
}

export function readCollectionDatabase(path: string, expectedSchema: AnkiDatabaseSchemaVersion) {
  try {
    if (expectedSchema === 18) normalizeSchema18Collation(path);
    // A fresh private, read-only connection has SQL load_extension disabled by default.
    using db = openStagedSqlite(path);
    requireTables(db, CORE_TABLES);
    const header = db
      .query<Record<string, unknown>, []>(
        "SELECT id, crt, mod, scm, ver FROM main.col NOT INDEXED LIMIT 2",
      )
      .all();
    const col = header[0];
    if (header.length !== 1 || !col)
      throw new MalformedRecord("Expected exactly one collection row");
    const schemaVersion = integer(col.ver, "ver");
    if (schemaVersion !== expectedSchema) {
      throw new AnkiArchiveError(
        "UNSUPPORTED_DATABASE_SCHEMA",
        `Expected Anki SQLite schema ${expectedSchema}, got ${schemaVersion}`,
      );
    }
    if (expectedSchema === 18) requireTables(db, SCHEMA_18_TABLES);
    const diagnostics: AnkiReadDiagnostic[] = [];
    const { config, notetypes, decks, deckConfigs } =
      expectedSchema === 18
        ? readSchema18(db, diagnostics)
        : readSchema11(
            db
              .query<Record<string, unknown>, []>(
                "SELECT conf, models, decks, dconf FROM main.col NOT INDEXED",
              )
              .get() ?? {},
            diagnostics,
          );
    const collectionConfig = { code: "MALFORMED_CONFIG", entityKind: "collection" } as const;
    const configInt = (key: string, min: number, max: number) => {
      if (!Object.hasOwn(config, key)) return null;
      return (
        parseRecord(diagnostics, collectionConfig, key, () => {
          const value = integer(config[key], key);
          if (value < min || value > max) throw new MalformedRecord(`${key} is out of range`);
          return value;
        }) ?? null
      );
    };
    const sourceSchedulerVersion = Object.hasOwn(config, "schedVer")
      ? (parseRecord(diagnostics, collectionConfig, "schedVer", () =>
          oneOf(config.schedVer, [1, 2], "scheduler version"),
        ) ?? null)
      : diagnostics.some(
            ({ code, entityId }) =>
              code === "MALFORMED_CONFIG" && (entityId === undefined || entityId === "schedVer"),
          )
        ? null
        : 1;
    const collection = {
      id: integer(col.id, "id"),
      creationTimestampSecs: integer(col.crt, "crt"),
      modifiedTimestampMs: integer(col.mod, "mod"),
      schemaModifiedMs: integer(col.scm, "scm"),
      schemaVersion,
      rolloverHour: configInt("rollover", 0, 23),
      creationOffsetMinutes: configInt("creationOffset", -1439, 1439),
      sourceSchedulerVersion,
      schedulerV1Upgraded: sourceSchedulerVersion === 1,
      rawConfig: config,
    };
    const notes = readRows<AnkiNote>(
      db,
      "SELECT id, guid, mid, mod, tags, flds, sfld, csum, flags FROM main.notes NOT INDEXED",
      diagnostics,
      { entityKind: "note", code: "MALFORMED_NOTE" },
      (row) => ({
        id: integer(row.id, "id"),
        guid: nonemptyText(row.guid, "guid"),
        notetypeId: integer(row.mid, "mid"),
        modifiedSecs: integer(row.mod, "mod"),
        tags: text(row.tags, "tags").split(" ").filter(Boolean),
        fields: text(row.flds, "flds").split("\x1f"),
        sortField:
          typeof row.sfld === "bigint" || typeof row.sfld === "number"
            ? String(row.sfld)
            : text(row.sfld, "sfld"),
        checksum: integer(row.csum, "csum"),
        flags: integer(row.flags, "flags"),
      }),
    );
    const cards = readRows<AnkiCard>(
      db,
      'SELECT id, nid, did, ord, mod, type, queue, due, ivl, factor, reps, lapses, "left", odue, odid, flags, data FROM main.cards NOT INDEXED',
      diagnostics,
      { entityKind: "card", code: "MALFORMED_CARD" },
      (row) => ({
        id: integer(row.id, "id"),
        noteId: integer(row.nid, "nid"),
        deckId: integer(row.did, "did"),
        ordinal: integer(row.ord, "ord"),
        modifiedSecs: integer(row.mod, "mod"),
        cardType: oneOf(integer(row.type, "type"), [0, 1, 2, 3], "card type"),
        queue: oneOf(integer(row.queue, "queue"), [-3, -2, -1, 0, 1, 2, 3, 4], "card queue"),
        due: integer(row.due, "due"),
        interval: integer(row.ivl, "ivl"),
        factor: integer(row.factor, "factor"),
        reps: integer(row.reps, "reps"),
        lapses: integer(row.lapses, "lapses"),
        left: integer(row.left, "left"),
        originalDue: integer(row.odue, "odue"),
        originalDeckId: integer(row.odid, "odid"),
        flags: integer(row.flags, "flags"),
        data:
          parseRecord(
            diagnostics,
            { entityKind: "card", code: "MALFORMED_CARD_DATA" },
            row.id,
            () => decodeCardData(row.data),
          ) ?? null,
      }),
    );
    const revlogs = readRows<AnkiRevlogEntry>(
      db,
      "SELECT id, cid, ease, ivl, lastIvl, factor, time, type FROM main.revlog NOT INDEXED",
      diagnostics,
      { entityKind: "revlog", code: "MALFORMED_REVLOG" },
      (row) => ({
        id: integer(row.id, "id"),
        cardId: integer(row.cid, "cid"),
        ease: oneOf(integer(row.ease, "ease"), [0, 1, 2, 3, 4], "review button"),
        interval: integer(row.ivl, "ivl"),
        lastInterval: integer(row.lastIvl, "lastIvl"),
        factor: integer(row.factor, "factor"),
        durationMs: integer(row.time, "time"),
        reviewKind: oneOf(integer(row.type, "type"), [0, 1, 2, 3, 4, 5], "review kind"),
      }),
    );
    const noteTypesById = new Map(notetypes.map((type) => [type.id, type]));
    for (const note of notes) {
      const type = noteTypesById.get(note.notetypeId);
      if (!type) {
        diagnostics.push({
          code: "MISSING_NOTETYPE",
          severity: "error",
          entityKind: "note",
          entityId: String(note.id),
          message: `Missing Anki note type ${note.notetypeId}`,
        });
      } else if (note.fields.length !== type.fields.length) {
        diagnostics.push({
          code: "MALFORMED_NOTE",
          severity: "error",
          entityKind: "note",
          entityId: String(note.id),
          message: "Note fields do not match the decoded note type",
        });
      }
    }
    const noteIds = new Set(notes.map(({ id }) => id));
    const deckIds = new Set(decks.map(({ id }) => id));
    const configIds = new Set(deckConfigs.map(({ id }) => id));
    for (const card of cards) {
      if (!noteIds.has(card.noteId)) {
        diagnostics.push({
          code: "MISSING_NOTE",
          severity: "error",
          entityKind: "card",
          entityId: String(card.id),
          message: `Missing Anki note ${card.noteId}`,
        });
      }
      for (const id of card.originalDeckId && card.originalDeckId !== card.deckId
        ? [card.deckId, card.originalDeckId]
        : [card.deckId]) {
        if (!deckIds.has(id))
          diagnostics.push({
            code: "MISSING_DECK",
            severity: "error",
            entityKind: "card",
            entityId: String(card.id),
            message: `Missing Anki deck ${id}`,
          });
      }
    }
    for (const deck of decks) {
      if (deck.kind === "normal" && !configIds.has(deck.configId)) {
        diagnostics.push({
          code: "MISSING_DECK_CONFIG",
          severity: "error",
          entityKind: "deck",
          entityId: String(deck.id),
          message: `Missing Anki deck config ${deck.configId}`,
        });
      }
    }
    const scheduling = collection.schedulerV1Upgraded
      ? upgradeSchedulerV1(cards, revlogs, decks, deckConfigs, diagnostics)
      : { cards, revlogs };
    return { collection, notetypes, decks, deckConfigs, notes, ...scheduling, diagnostics };
  } catch (error) {
    if (error instanceof SQLiteError || error instanceof MalformedRecord) {
      throw new AnkiArchiveError(
        "CORRUPT_COLLECTION_DATABASE",
        `Invalid Anki SQLite collection: ${error.message}`,
      );
    }
    throw error;
  }
}
