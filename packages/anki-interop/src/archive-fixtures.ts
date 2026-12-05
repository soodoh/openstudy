import { Database } from "bun:sqlite";
import { createHash } from "node:crypto";
import { constants, zstdCompressSync } from "node:zlib";
import { encodeMediaEntries, encodePackageMetadata, ProtobufWriter } from "./protobuf";
import type { AnkiPackageVersion } from "./types";
import { createZipArchive, type ZipWriteEntry } from "./zip";

export interface AnkiArchiveFixtureMedia {
  readonly filename: string;
  readonly bytes: Uint8Array;
  readonly zipPayload?: Uint8Array | null;
}

export interface AnkiArchiveFixtureOptions {
  readonly version: AnkiPackageVersion;
  readonly metadataVersion?: number | null;
  readonly legacyStub?: boolean;
  readonly sourceSchedulerVersion?: 1 | 2;
  readonly collectionPayload?: Uint8Array | null;
  readonly front?: string;
  readonly css?: string;
  readonly frontTemplate?: string;
  readonly configureDatabase?: (db: Database) => void;
  readonly media?: readonly AnkiArchiveFixtureMedia[] | null;
  readonly extraEntries?: readonly ZipWriteEntry[];
}

const MEDIA = Uint8Array.of(1, 3, 5, 7);
const FILENAME = "café.png";
const ENTRY_NAMES = {
  1: "collection.anki2",
  2: "collection.anki21",
  3: "collection.anki21b",
} as const;

function blob(write: (writer: ProtobufWriter) => void): Uint8Array {
  const writer = new ProtobufWriter();
  write(writer);
  return writer.finish();
}

function collectionDatabase(
  modern: boolean,
  schedulerVersion: 1 | 2,
  front: string,
  options?: Pick<AnkiArchiveFixtureOptions, "css" | "frontTemplate" | "configureDatabase">,
): Uint8Array {
  const css = options?.css ?? "";
  const frontTemplate = options?.frontTemplate ?? "{{Front}}";
  using db = new Database(":memory:");
  db.exec(`
    PRAGMA page_size=512;
    CREATE TABLE col (id INTEGER PRIMARY KEY, crt INTEGER, mod INTEGER, scm INTEGER, ver INTEGER,
      dty INTEGER, usn INTEGER, ls INTEGER, conf TEXT, models TEXT, decks TEXT, dconf TEXT, tags TEXT);
    CREATE TABLE notes (id INTEGER PRIMARY KEY, guid TEXT, mid INTEGER, mod INTEGER, usn INTEGER,
      tags TEXT, flds TEXT, sfld INTEGER, csum INTEGER, flags INTEGER, data TEXT);
    CREATE TABLE cards (id INTEGER PRIMARY KEY, nid INTEGER, did INTEGER, ord INTEGER, mod INTEGER,
      usn INTEGER, type INTEGER, queue INTEGER, due INTEGER, ivl INTEGER, factor INTEGER, reps INTEGER,
      lapses INTEGER, left INTEGER, odue INTEGER, odid INTEGER, flags INTEGER, data TEXT);
    CREATE TABLE revlog (id INTEGER PRIMARY KEY, cid INTEGER, usn INTEGER, ease INTEGER, ivl INTEGER,
      lastIvl INTEGER, factor INTEGER, time INTEGER, type INTEGER);
    CREATE TABLE graves (usn INTEGER, oid INTEGER, type INTEGER);
    INSERT INTO cards VALUES (20, 10, 1, 0, 1700000001, 0, 2, 1, 1700000600, 3, 2500, 2, 1, 1002, 0, 0, 0, '');
    INSERT INTO revlog VALUES (1700000000123, 20, 0, 2, -600, 3, 2500, 1200, 2);
  `);
  db.run(
    "INSERT INTO notes VALUES (10, 'fixture-guid', 100, 1700000001, 0, ' one two ', ?, ?, 123, 0, '')",
    [`${front}\x1fBack`, front],
  );
  const config = { schedVer: schedulerVersion, rollover: 4, creationOffset: 300 };
  if (modern) {
    db.exec(`
      CREATE TABLE config (key TEXT PRIMARY KEY, usn INTEGER, mtime_secs INTEGER, val BLOB) WITHOUT ROWID;
      CREATE TABLE notetypes (id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE  nocase, mtime_secs INTEGER, usn INTEGER, config BLOB);
      CREATE UNIQUE INDEX notetypes_name ON notetypes (name);
      CREATE TABLE fields (ntid INTEGER, ord INTEGER, name TEXT NOT NULL COLLATE  nocase, config BLOB, PRIMARY KEY(ntid, ord)) WITHOUT ROWID;
      CREATE UNIQUE INDEX idx_fields_name_ntid ON fields (name, ntid);
      CREATE TABLE templates (ntid INTEGER, ord INTEGER, name TEXT NOT NULL COLLATE  nocase, mtime_secs INTEGER, usn INTEGER, config BLOB, PRIMARY KEY(ntid, ord)) WITHOUT ROWID;
      CREATE UNIQUE INDEX idx_templates_name_ntid ON templates (name, ntid);
      CREATE TABLE decks (id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE  nocase, mtime_secs INTEGER, usn INTEGER, common BLOB, kind BLOB);
      CREATE TABLE deck_config (id INTEGER PRIMARY KEY, name TEXT NOT NULL COLLATE  nocase, mtime_secs INTEGER, usn INTEGER, config BLOB);
      CREATE TABLE tags (tag TEXT PRIMARY KEY COLLATE  nocase, usn INTEGER, collapsed INTEGER, config BLOB) WITHOUT ROWID;
      INSERT INTO col VALUES (1, 1700000000, 1700000001000, 1700000000000, 18, 0, 0, 0, '', '', '', '', '');
      INSERT INTO fields VALUES (100, 0, 'Front', x''), (100, 1, 'Back', x'');
    `);
    for (const [key, value] of Object.entries(config)) {
      db.run("INSERT INTO config VALUES (?, 0, 1700000000, ?)", [
        key,
        Buffer.from(JSON.stringify(value)),
      ]);
    }
    db.run("INSERT INTO notetypes VALUES (100, 'Basic', 1700000000, 0, ?)", [
      blob((w) => {
        w.writeString(3, css);
        w.writeUint32(9, 1);
      }),
    ]);
    db.run("INSERT INTO templates VALUES (100, 0, 'Card 1', 1700000000, 0, ?)", [
      blob((w) => {
        w.writeString(1, frontTemplate);
        w.writeString(2, "{{Back}}");
      }),
    ]);
    db.run("INSERT INTO decks VALUES (1, ?, 1700000000, 0, x'', x'0a020801')", [
      "Default\x1fChild",
    ]);
    db.run("INSERT INTO deck_config VALUES (1, 'Default', 1700000000, 0, ?)", [
      blob((w) => {
        w.writePackedFloats(1, [1, 10]);
        w.writePackedFloats(2, [10]);
        w.writeUint32(9, 20);
        w.writeUint32(10, 200);
      }),
    ]);
  } else {
    const model = {
      id: 100,
      name: "Basic",
      type: 0,
      mod: 1700000000,
      sortf: 0,
      css,
      did: null,
      flds: ["Front", "Back"].map((name, ord) => ({
        name,
        ord,
        sticky: false,
        rtl: false,
        font: "Arial",
        size: 20,
      })),
      tmpls: [{ name: "Card 1", ord: 0, qfmt: frontTemplate, afmt: "{{Back}}" }],
    };
    const deck = { id: 1, name: "Default::Child", mod: 1700000000, dyn: 0, conf: 1 };
    const deckConfig = {
      id: 1,
      name: "Default",
      mod: 1700000000,
      maxTaken: 60,
      autoplay: true,
      new: { delays: [1, 10], initialFactor: 2500, ints: [1, 4, 0], order: 1, perDay: 20 },
      rev: { perDay: 200, ease4: 1.3, ivlFct: 1, maxIvl: 36500 },
      lapse: { delays: [10], leechAction: 1, leechFails: 8, minInt: 1, mult: 0 },
    };
    db.run(
      "INSERT INTO col VALUES (1, 1700000000, 1700000001000, 1700000000000, 11, 0, 0, 0, ?, ?, ?, ?, '{}')",
      [
        JSON.stringify(config),
        JSON.stringify({ 100: model }),
        JSON.stringify({ 1: deck }),
        JSON.stringify({ 1: deckConfig }),
      ],
    );
  }
  options?.configureDatabase?.(db);
  const database = db.serialize();
  if (modern) {
    // Bun cannot register Anki's collation; substitute it only in the known fixture DDL.
    for (const { sql } of db
      .query<{ sql: string }, []>(
        "SELECT sql FROM sqlite_schema WHERE type = 'table' AND name IN ('notetypes', 'fields', 'templates', 'decks', 'deck_config', 'tags')",
      )
      .all()) {
      const collation = sql.indexOf("COLLATE  nocase");
      if (collation < 0) continue;
      const ddl = Buffer.from(sql);
      const start = database.indexOf(ddl);
      if (start < 0 || database.indexOf(ddl, start + 1) !== -1)
        throw new Error("Fixture DDL must occupy one SQLite schema record");
      database.write("COLLATE unicase", start + Buffer.byteLength(sql.slice(0, collation)));
    }
  }
  return database;
}

export function buildAnkiArchiveFixture(options: AnkiArchiveFixtureOptions): Uint8Array {
  const {
    version,
    metadataVersion = version === 3 ? 3 : null,
    legacyStub = version !== 1,
  } = options;
  const modern = version === 3;
  const entries: ZipWriteEntry[] = [];
  if (metadataVersion !== null) {
    entries.push({ name: "meta", data: encodePackageMetadata({ version: metadataVersion }) });
  }
  if (options.collectionPayload !== null) {
    const database =
      options.collectionPayload ??
      collectionDatabase(
        modern,
        options.sourceSchedulerVersion ?? 2,
        options.front ?? `Front V${version}`,
        options,
      );
    entries.push({
      name: ENTRY_NAMES[version],
      data:
        modern && options.collectionPayload === undefined
          ? zstdCompressSync(database, { params: { [constants.ZSTD_c_contentSizeFlag]: 0 } })
          : database,
      compression: version === 2 ? "deflate" : "stored",
    });
  }
  if (legacyStub && version !== 1) {
    entries.push({
      name: "collection.anki2",
      data: collectionDatabase(
        false,
        2,
        "Please update to the latest Anki version, then import the .colpkg/.apkg file again.",
      ),
    });
  }
  if (options.media === null)
    return createZipArchive([...entries, ...(options.extraEntries ?? [])]);
  const media = options.media ?? [{ filename: FILENAME, bytes: MEDIA }];
  const manifest = modern
    ? zstdCompressSync(
        encodeMediaEntries({
          entries: media.map(({ filename, bytes }) => ({
            name: filename,
            size: bytes.length,
            sha1: createHash("sha1").update(bytes).digest(),
            legacyZipFilename: null,
          })),
        }),
      )
    : Buffer.from(
        JSON.stringify(
          Object.fromEntries(media.map(({ filename }, index) => [String(index), filename])),
        ),
      );
  entries.push({ name: "media", data: manifest });
  media.forEach(({ bytes, zipPayload }, index) => {
    if (zipPayload === null) return;
    entries.push({
      name: String(index),
      data: zipPayload ?? (modern ? zstdCompressSync(bytes) : bytes),
    });
  });
  return createZipArchive([...entries, ...(options.extraEntries ?? [])]);
}
