import { Database } from "bun:sqlite";
import { readFileSync, writeFileSync } from "node:fs";
import { AnkiArchiveError } from "./types";

const SQL_TEXT = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const NORMALIZED_COLLATION = Buffer.from("BINARY ");

function corruptSchema(): never {
  throw new AnkiArchiveError(
    "CORRUPT_COLLECTION_DATABASE",
    "Invalid SQLite schema record for Anki's unicase collation",
  );
}

// Read SQLite's 1–9 byte varints only within the current schema record/page.
function varint(bytes: Uint8Array, at: number, end: number): [bigint, number] {
  let value = 0n;
  for (let i = 0; i < 9 && at < end; i++) {
    const byte = bytes[at++] ?? 0;
    if (i === 8) return [(value << 8n) | BigInt(byte), at];
    value = (value << 7n) | BigInt(byte & 0x7f);
    if ((byte & 0x80) === 0) return [value, at];
  }
  return corruptSchema();
}

function serialSize(serial: number): number {
  if (serial >= 12) return Math.floor((serial - 12) / 2);
  const size = [0, 1, 2, 3, 4, 6, 8, 8, 0, 0][serial];
  return size ?? corruptSchema();
}

function schemaSqlOffset(
  bytes: Uint8Array,
  record: number,
  end: number,
  expectedSql: Buffer,
): number {
  const [headerSize, start] = varint(bytes, record, end);
  const body = record + Number(headerSize);
  if (body < start || body > end) return corruptSchema();
  let cursor = start;
  let value = body;
  for (let column = 0; column < 5; column++) {
    const [serial, next] = varint(bytes, cursor, body);
    cursor = next;
    if (serial > BigInt(bytes.length * 2 + 13)) return corruptSchema();
    const size = serialSize(Number(serial));
    if (value + size > end) return corruptSchema();
    if (column === 4) {
      if (
        cursor !== body ||
        value + size !== end ||
        serial < 13n ||
        serial % 2n !== 1n ||
        !expectedSql.equals(bytes.subarray(value, end))
      ) {
        return corruptSchema();
      }
      return value;
    }
    value += size;
  }
  return corruptSchema();
}

interface SchemaPatch {
  readonly sql: Buffer;
  readonly collationOffset: number;
}

// Tokenize SQL so a matching string, comment, or quoted identifier is never patched.
function collationOffset(sql: string): number | undefined {
  const tokens = [
    ...sql.matchAll(
      /--[^\r\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"(?:[^"]|"")*"|`(?:[^`]|``)*`|\[[^\]]*\]|[A-Za-z_\p{L}][\w\p{L}\p{M}$]*|[^\s]/gu,
    ),
  ].filter(([token]) => !token.startsWith("--") && !token.startsWith("/*"));
  const edits: number[] = [];
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i];
    if (token?.[0].toLowerCase() !== "unicase" || tokens[i - 1]?.[0].toLowerCase() !== "collate")
      continue;
    // Anki declares this only on the `name` column of these two ordinary tables.
    const prefix = tokens.slice(0, i - 1).map(([word]) => word.toLowerCase());
    const column = prefix
      .slice(Math.max(prefix.lastIndexOf(","), prefix.lastIndexOf("(")) + 1)
      .join(" ");
    if (column !== "name text not null" && column !== "name text") return corruptSchema();
    if (tokens[i + 1]?.[0] !== ",") return corruptSchema();
    edits.push(Buffer.byteLength(sql.slice(0, token.index)));
  }
  if (edits.length > 1) return corruptSchema();
  return edits[0];
}

function patchSchema(
  bytes: Uint8Array,
  patches: ReadonlyMap<bigint, SchemaPatch>,
  otherRoots: ReadonlySet<number>,
): void {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const pageSize = view.getUint16(16) === 1 ? 65_536 : view.getUint16(16);
  const usableSize = pageSize - view.getUint8(20);
  if (usableSize < 480 || view.getUint32(56) !== 1) corruptSchema();
  const stack = [1];
  const seen = new Set<number>();
  const updated = new Set<bigint>();
  while (stack.length > 0) {
    const page = stack.pop();
    if (!page || page > bytes.length / pageSize || seen.has(page) || otherRoots.has(page))
      corruptSchema();
    seen.add(page);
    const start = (page - 1) * pageSize;
    const header = start + (page === 1 ? 100 : 0);
    const limit = start + usableSize;
    const type = view.getUint8(header);
    if (type !== 5 && type !== 13) corruptSchema();
    const cells = view.getUint16(header + 3);
    const pointers = header + (type === 5 ? 12 : 8);
    const pointerEnd = pointers + 2 * cells;
    if (pointerEnd > limit) corruptSchema();
    if (type === 5) stack.push(view.getUint32(header + 8));
    for (let i = 0; i < cells; i++) {
      const cell = start + view.getUint16(pointers + i * 2);
      if (cell < pointerEnd || cell >= limit) corruptSchema();
      if (type === 5) {
        if (cell + 4 >= limit) corruptSchema();
        stack.push(view.getUint32(cell));
        continue;
      }
      const [size, afterSize] = varint(bytes, cell, limit);
      const [rowId, record] = varint(bytes, afterSize, limit);
      const patch = patches.get(rowId);
      if (!patch) continue;
      const end = record + Number(size);
      // The known fields/templates DDL fits in a local table-leaf payload, even on 512-byte pages.
      if (updated.has(rowId) || size > BigInt(usableSize - 35) || end > limit) corruptSchema();
      const offset = schemaSqlOffset(bytes, record, end, patch.sql) + patch.collationOffset;
      bytes.set(NORMALIZED_COLLATION, offset);
      updated.add(rowId);
    }
  }
  if (updated.size !== patches.size) corruptSchema();
}

interface SchemaMetadata {
  readonly rowId: bigint;
  readonly name: string;
  readonly type: string;
  readonly tbl_name: string;
  readonly rootpage: bigint;
  readonly sql: string | null;
}

function requireNumericPrimaryKey(db: Database, table: "fields" | "templates"): void {
  const tableInfo = db.query<{ wr: bigint }, []>(`PRAGMA main.table_list(${table})`).get();
  const columns = db
    .query<{ type: string; name: string; pk: bigint }, []>(`PRAGMA main.table_xinfo(${table})`)
    .all();
  const keys = db
    .query<{ name: string; coll: string; key: bigint }, []>(
      `PRAGMA main.index_xinfo(sqlite_autoindex_${table}_1)`,
    )
    .all()
    .filter(({ key }) => key === 1n);
  if (tableInfo?.wr !== 1n || keys.length !== 2) corruptSchema();
  for (const [i, name] of ["ntid", "ord"].entries()) {
    if (
      keys[i]?.name !== name ||
      keys[i]?.coll !== "BINARY" ||
      !columns.some(
        (column) =>
          column.name === name &&
          column.type.toUpperCase() === "INTEGER" &&
          column.pk === BigInt(i + 1),
      )
    )
      corruptSchema();
  }
}

/** Work around Bun SQLite's lack of custom collations on WITHOUT ROWID tables. */
export function normalizeSchema18Collation(path: string): void {
  const { patches, rootPages } = (() => {
    using db = new Database(path, { readonly: true, create: false, safeIntegers: true });
    db.exec("PRAGMA trusted_schema=OFF; PRAGMA cell_size_check=ON");
    const patches = new Map<bigint, SchemaPatch>();
    const rootPages = new Set<number>();
    for (const row of db
      .query<SchemaMetadata, []>(
        "SELECT rowid AS rowId, name, type, tbl_name, rootpage, sql FROM main.sqlite_schema",
      )
      .iterate()) {
      if (row.rootpage > 1n) rootPages.add(Number(row.rootpage));
      if (
        (row.name !== "fields" && row.name !== "templates") ||
        row.name !== row.tbl_name ||
        row.type !== "table" ||
        row.rootpage <= 0n ||
        !row.sql
      )
        continue;
      const offset = collationOffset(row.sql);
      if (offset === undefined) continue;
      requireNumericPrimaryKey(db, row.name);
      const sql = Buffer.from(row.sql);
      if (SQL_TEXT.decode(sql.subarray(offset, offset + 7)).toLowerCase() !== "unicase")
        corruptSchema();
      patches.set(row.rowId, { sql, collationOffset: offset });
    }
    return { patches, rootPages };
  })();
  if (patches.size === 0) return;
  const database = readFileSync(path);
  patchSchema(database, patches, rootPages);
  writeFileSync(path, database, { mode: 0o600 });
}
