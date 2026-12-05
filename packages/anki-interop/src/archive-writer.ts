import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { zstdCompressSync } from "node:zlib";
import {
  encodeDeckCommon,
  encodeDeckConfig,
  encodeDeckKindContainer,
  encodeFieldConfig,
  encodeMediaEntries,
  encodeNotetypeConfig,
  encodePackageMetadata,
  encodeTemplateConfig,
} from "./protobuf";
import type { AnkiExportCardSchedule } from "./scheduling-export";
import {
  AnkiArchiveError,
  type AnkiCard,
  type AnkiDeck,
  type AnkiDeckConfig,
  type AnkiNote,
  type AnkiNotetype,
  type AnkiRevlogEntry,
  DEFAULT_ANKI_READER_LIMITS,
} from "./types";
import { createZipArchive, type ZipWriteEntry } from "./zip";

export interface AnkiArchiveContent {
  readonly timestampMs: number;
  readonly creationTimestampSecs?: number;
  readonly config: Readonly<Record<string, unknown>>;
  readonly decks: readonly AnkiDeck[];
  readonly deckConfigs: readonly AnkiDeckConfig[];
  readonly notetypes: readonly AnkiNotetype[];
  readonly notes: readonly Omit<AnkiNote, "flags">[];
  readonly cards: readonly (Pick<
    AnkiCard,
    "id" | "noteId" | "deckId" | "ordinal" | "modifiedSecs" | "due"
  > & { readonly schedule?: AnkiExportCardSchedule })[];
  readonly revlogs?: readonly AnkiRevlogEntry[];
  readonly media: readonly { readonly filename: string; readonly bytes: Uint8Array }[];
}

const CORE_SCHEMA = `
  CREATE TABLE col (id integer PRIMARY KEY, crt integer NOT NULL, mod integer NOT NULL,
    scm integer NOT NULL, ver integer NOT NULL, dty integer NOT NULL, usn integer NOT NULL,
    ls integer NOT NULL, conf text NOT NULL, models text NOT NULL, decks text NOT NULL,
    dconf text NOT NULL, tags text NOT NULL);
  CREATE TABLE notes (id integer PRIMARY KEY, guid text NOT NULL, mid integer NOT NULL,
    mod integer NOT NULL, usn integer NOT NULL, tags text NOT NULL, flds text NOT NULL,
    sfld integer NOT NULL, csum integer NOT NULL, flags integer NOT NULL, data text NOT NULL);
  CREATE TABLE cards (id integer PRIMARY KEY, nid integer NOT NULL, did integer NOT NULL,
    ord integer NOT NULL, mod integer NOT NULL, usn integer NOT NULL, type integer NOT NULL,
    queue integer NOT NULL, due integer NOT NULL, ivl integer NOT NULL, factor integer NOT NULL,
    reps integer NOT NULL, lapses integer NOT NULL, left integer NOT NULL, odue integer NOT NULL,
    odid integer NOT NULL, flags integer NOT NULL, data text NOT NULL);
  CREATE TABLE revlog (id integer PRIMARY KEY, cid integer NOT NULL, usn integer NOT NULL,
    ease integer NOT NULL, ivl integer NOT NULL, lastIvl integer NOT NULL, factor integer NOT NULL,
    time integer NOT NULL, type integer NOT NULL);
  CREATE INDEX ix_notes_usn ON notes (usn);
  CREATE INDEX ix_notes_csum ON notes (csum);
  CREATE INDEX ix_cards_usn ON cards (usn);
  CREATE INDEX ix_cards_nid ON cards (nid);
  CREATE INDEX ix_cards_sched ON cards (did, queue, due);
  CREATE INDEX ix_revlog_usn ON revlog (usn);
  CREATE INDEX ix_revlog_cid ON revlog (cid);
`;

// Bun SQLite cannot register Anki's Unicode collation. Keep indexes built with the
// built-in collation they declare rather than relabeling them with a different ordering.
const SCHEMA18 = `
  CREATE TABLE graves (oid integer NOT NULL, type integer NOT NULL, usn integer NOT NULL,
    PRIMARY KEY (oid, type)) WITHOUT ROWID;
  CREATE TABLE config (key text NOT NULL PRIMARY KEY, usn integer NOT NULL,
    mtime_secs integer NOT NULL, val blob NOT NULL) WITHOUT ROWID;
  CREATE TABLE deck_config (id integer PRIMARY KEY NOT NULL, name text NOT NULL COLLATE NOCASE,
    mtime_secs integer NOT NULL, usn integer NOT NULL, config blob NOT NULL);
  CREATE TABLE notetypes (id integer PRIMARY KEY NOT NULL, name text NOT NULL COLLATE NOCASE,
    mtime_secs integer NOT NULL, usn integer NOT NULL, config blob NOT NULL);
  CREATE TABLE fields (ntid integer NOT NULL, ord integer NOT NULL, name text NOT NULL COLLATE NOCASE,
    config blob NOT NULL, PRIMARY KEY (ntid, ord)) WITHOUT ROWID;
  CREATE TABLE templates (ntid integer NOT NULL, ord integer NOT NULL, name text NOT NULL COLLATE NOCASE,
    mtime_secs integer NOT NULL, usn integer NOT NULL, config blob NOT NULL,
    PRIMARY KEY (ntid, ord)) WITHOUT ROWID;
  CREATE TABLE decks (id integer PRIMARY KEY NOT NULL, name text NOT NULL COLLATE NOCASE,
    mtime_secs integer NOT NULL, usn integer NOT NULL, common blob NOT NULL, kind blob NOT NULL);
  CREATE TABLE tags (tag text NOT NULL COLLATE NOCASE PRIMARY KEY, usn integer NOT NULL,
    collapsed boolean NOT NULL, config blob) WITHOUT ROWID;
  CREATE INDEX idx_graves_pending ON graves (usn);
  CREATE INDEX idx_notes_mid ON notes (mid);
  CREATE INDEX idx_cards_odid ON cards (odid) WHERE odid != 0;
  CREATE UNIQUE INDEX idx_notetypes_name ON notetypes (name);
  CREATE INDEX idx_notetypes_usn ON notetypes (usn);
  CREATE UNIQUE INDEX idx_fields_name_ntid ON fields (name, ntid);
  CREATE UNIQUE INDEX idx_templates_name_ntid ON templates (name, ntid);
  CREATE INDEX idx_templates_usn ON templates (usn);
  CREATE UNIQUE INDEX idx_decks_name ON decks (name);
`;

function insertNote(db: Database, note: AnkiArchiveContent["notes"][number]): void {
  db.run("INSERT INTO notes VALUES (?, ?, ?, ?, -1, ?, ?, ?, ?, 0, '')", [
    note.id,
    note.guid,
    note.notetypeId,
    note.modifiedSecs,
    note.tags.length ? ` ${note.tags.join(" ")} ` : "",
    note.fields.join("\x1f"),
    note.sortField,
    note.checksum,
  ]);
}

function insertCard(db: Database, card: AnkiArchiveContent["cards"][number]): void {
  const { schedule } = card;
  const data = schedule?.data;
  const wireData = data && {
    pos: data.originalPosition ?? undefined,
    s: data.fsrsStability ?? undefined,
    d: data.fsrsDifficulty ?? undefined,
    dr: data.fsrsDesiredRetention ?? undefined,
    decay: data.decay ?? undefined,
    lrt: data.lastReviewTimeSecs ?? undefined,
  };
  db.run("INSERT INTO cards VALUES (?, ?, ?, ?, ?, -1, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0, 0, ?)", [
    card.id,
    card.noteId,
    card.deckId,
    card.ordinal,
    card.modifiedSecs,
    schedule?.cardType ?? 0,
    schedule?.queue ?? 0,
    card.due,
    schedule?.interval ?? 0,
    schedule?.factor ?? 0,
    schedule?.reps ?? 0,
    schedule?.lapses ?? 0,
    schedule?.left ?? 0,
    wireData ? JSON.stringify(wireData) : "",
  ]);
}

function schema18Database(content: AnkiArchiveContent): Uint8Array {
  using db = new Database(":memory:");
  db.exec(CORE_SCHEMA + SCHEMA18);
  const secs = Math.floor(content.timestampMs / 1000);
  db.transaction(() => {
    db.run("INSERT INTO col VALUES (1, ?, ?, ?, 18, 0, 0, 0, '', '', '', '', '')", [
      content.creationTimestampSecs ?? secs,
      content.timestampMs,
      content.timestampMs,
    ]);
    for (const [key, value] of Object.entries(content.config)) {
      db.run("INSERT INTO config VALUES (?, -1, ?, ?)", [
        key,
        secs,
        Buffer.from(JSON.stringify(value)),
      ]);
    }
    for (const deck of content.decks) {
      db.run("INSERT INTO decks VALUES (?, ?, ?, -1, ?, ?)", [
        deck.id,
        deck.name.replaceAll("::", "\x1f"),
        deck.modifiedSecs,
        encodeDeckCommon(deck.common),
        encodeDeckKindContainer(deck),
      ]);
    }
    for (const preset of content.deckConfigs) {
      db.run("INSERT INTO deck_config VALUES (?, ?, ?, -1, ?)", [
        preset.id,
        preset.name,
        preset.modifiedSecs,
        encodeDeckConfig(preset),
      ]);
    }
    for (const type of content.notetypes) {
      db.run("INSERT INTO notetypes VALUES (?, ?, ?, -1, ?)", [
        type.id,
        type.name,
        type.modifiedSecs,
        encodeNotetypeConfig(type),
      ]);
      for (const field of type.fields) {
        db.run("INSERT INTO fields VALUES (?, ?, ?, ?)", [
          type.id,
          field.ordinal,
          field.name,
          encodeFieldConfig(field),
        ]);
      }
      for (const template of type.templates) {
        db.run("INSERT INTO templates VALUES (?, ?, ?, ?, -1, ?)", [
          type.id,
          template.ordinal,
          template.name,
          template.modifiedSecs,
          encodeTemplateConfig(template),
        ]);
      }
    }
    for (const note of content.notes) {
      insertNote(db, note);
      for (const tag of note.tags)
        db.run("INSERT OR IGNORE INTO tags VALUES (?, -1, 0, NULL)", [tag]);
    }
    for (const card of content.cards) insertCard(db, card);
    for (const review of content.revlogs ?? []) {
      db.run("INSERT INTO revlog VALUES (?, ?, -1, ?, ?, ?, ?, ?, ?)", [
        review.id,
        review.cardId,
        review.ease,
        review.interval,
        review.lastInterval,
        review.factor,
        review.durationMs,
        review.reviewKind,
      ]);
    }
  })();
  return db.serialize();
}

export function ankiFieldChecksum(text: string): number {
  return createHash("sha1").update(text).digest().readUInt32BE();
}

function upgradeStub(timestampMs: number): Uint8Array {
  using db = new Database(":memory:");
  db.exec(`PRAGMA page_size=512; ${CORE_SCHEMA}
    CREATE TABLE graves (usn integer NOT NULL, oid integer NOT NULL, type integer NOT NULL);`);
  const secs = Math.floor(timestampMs / 1000);
  const model = {
    id: 1,
    name: "Basic",
    type: 0,
    mod: secs,
    usn: -1,
    sortf: 0,
    did: 1,
    flds: ["Front", "Back"].map((name, ord) => ({
      name,
      ord,
      font: "Arial",
      size: 20,
      sticky: false,
      rtl: false,
    })),
    tmpls: [
      { name: "Card 1", ord: 0, qfmt: "{{Front}}", afmt: '{{FrontSide}}<hr id="answer">{{Back}}' },
    ],
    css: ".card { font-family: Arial; font-size: 20px; text-align: center; }",
    req: [[0, "any", [0]]],
  };
  db.run("INSERT INTO col VALUES (1, ?, ?, ?, 11, 0, 0, 0, ?, ?, ?, ?, '{}')", [
    secs,
    timestampMs,
    timestampMs,
    JSON.stringify({ schedVer: 2, nextPos: 2, curDeck: 1, curModel: 1 }),
    JSON.stringify({ 1: model }),
    JSON.stringify({ 1: { id: 1, name: "Default", mod: secs, dyn: 0, conf: 1 } }),
    JSON.stringify({
      1: {
        id: 1,
        name: "Default",
        mod: secs,
        autoplay: true,
        maxTaken: 60,
        new: { delays: [1, 10], ints: [1, 4, 0], initialFactor: 2500, perDay: 20, order: 1 },
        rev: { perDay: 200, maxIvl: 36500, ease4: 1.3, ivlFct: 1 },
        lapse: { delays: [10], minInt: 1, mult: 0, leechAction: 0, leechFails: 8 },
      },
    }),
  ]);
  const message =
    "Please update to the latest Anki version, then import the .colpkg/.apkg file again.";
  insertNote(db, {
    id: timestampMs,
    guid: "Upgrade",
    notetypeId: 1,
    modifiedSecs: secs,
    tags: [],
    fields: [message, ""],
    sortField: message,
    checksum: ankiFieldChecksum(message),
  });
  insertCard(db, {
    id: timestampMs,
    noteId: timestampMs,
    deckId: 1,
    ordinal: 0,
    modifiedSecs: secs,
    due: 1,
  });
  return db.serialize();
}

function archiveTooLarge(): never {
  throw new AnkiArchiveError(
    "ARCHIVE_SIZE_LIMIT_EXCEEDED",
    "Anki archive exceeds the supported size or entry count.",
  );
}

/** Both .apkg and .colpkg use the same V3 ZIP layout. */
export function writeAnkiArchive(content: AnkiArchiveContent): Uint8Array {
  const limits = DEFAULT_ANKI_READER_LIMITS;
  if (content.media.length + 4 > limits.maxEntryCount) archiveTooLarge();
  const db = schema18Database(content);
  if (db.length > limits.maxDatabaseExpandedBytes) archiveTooLarge();
  const stub = upgradeStub(content.timestampMs);
  let expandedBytes = db.length + stub.length + 2;
  const entries: ZipWriteEntry[] = [
    { name: "meta", data: encodePackageMetadata({ version: 3 }) },
    { name: "collection.anki21b", data: zstdCompressSync(db) },
    { name: "collection.anki2", data: stub },
  ];
  const media = content.media.map(({ filename, bytes }, index) => {
    expandedBytes += bytes.length;
    if (
      bytes.length > limits.maxSingleMediaExpandedBytes ||
      expandedBytes > limits.maxTotalExpandedBytes
    )
      archiveTooLarge();
    entries.push({ name: String(index), data: zstdCompressSync(bytes) });
    return {
      name: filename,
      size: bytes.length,
      sha1: createHash("sha1").update(bytes).digest(),
      legacyZipFilename: null,
    };
  });
  const manifest = encodeMediaEntries({ entries: media });
  if (
    manifest.length > limits.maxMediaManifestExpandedBytes ||
    expandedBytes + manifest.length > limits.maxTotalExpandedBytes
  )
    archiveTooLarge();
  entries.push({ name: "media", data: zstdCompressSync(manifest) });
  const archive = createZipArchive(entries);
  if (archive.length > limits.maxArchiveBytes) archiveTooLarge();
  return archive;
}
