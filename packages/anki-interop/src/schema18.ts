import type { Database } from "bun:sqlite";
import {
  decodeDeckCommon,
  decodeDeckConfig,
  decodeDeckKindContainer,
  decodeFieldConfig,
  decodeNotetypeConfig,
  decodeTemplateConfig,
} from "./protobuf";
import { bytes, integer, json, MalformedRecord, nonemptyText, readRows } from "./read-records";
import type { AnkiReadDiagnostic } from "./types";

const UTF8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export function readSchema18(db: Database, diagnostics: AnkiReadDiagnostic[]) {
  const config = Object.fromEntries(
    readRows(
      db,
      // SQLite otherwise returns the declared spelling (KEY in some Anki archives).
      "SELECT key AS key, val AS val FROM main.config",
      diagnostics,
      { entityKind: "collection", code: "MALFORMED_CONFIG" },
      (row) => {
        const key = nonemptyText(row.key, "key");
        const data = bytes(row.val, "val");
        let value: string;
        try {
          value = UTF8.decode(data);
        } catch {
          throw new MalformedRecord("Config value is not valid UTF-8");
        }
        return [key, json(value)] as const;
      },
      "key",
    ),
  );
  const fields = readRows(
    db,
    "SELECT ntid || ':' || ord AS id, ntid, ord, name, config FROM main.fields INDEXED BY sqlite_autoindex_fields_1 ORDER BY ntid, ord",
    diagnostics,
    { entityKind: "field", code: "MALFORMED_FIELD" },
    (row) => ({
      parent: integer(row.ntid, "ntid"),
      record: {
        ordinal: ordinal(row.ord),
        name: nonemptyText(row.name, "name"),
        ...decodeFieldConfig(bytes(row.config, "config")),
      },
    }),
  );
  const templates = readRows(
    db,
    "SELECT ntid || ':' || ord AS id, ntid, ord, name, mtime_secs, config FROM main.templates INDEXED BY sqlite_autoindex_templates_1 ORDER BY ntid, ord",
    diagnostics,
    { entityKind: "template", code: "MALFORMED_TEMPLATE" },
    (row) => ({
      parent: integer(row.ntid, "ntid"),
      record: {
        ordinal: ordinal(row.ord),
        name: nonemptyText(row.name, "name"),
        modifiedSecs: integer(row.mtime_secs, "mtime_secs"),
        ...decodeTemplateConfig(bytes(row.config, "config")),
      },
    }),
  );
  const fieldsByParent = groupByParent(fields);
  const templatesByParent = groupByParent(templates);
  const notetypes = readRows(
    db,
    "SELECT id, name, mtime_secs, config FROM main.notetypes NOT INDEXED",
    diagnostics,
    { entityKind: "notetype", code: "MALFORMED_NOTETYPE" },
    (row) => {
      const id = integer(row.id, "id");
      return {
        id,
        name: nonemptyText(row.name, "name"),
        modifiedSecs: integer(row.mtime_secs, "mtime_secs"),
        ...decodeNotetypeConfig(bytes(row.config, "config")),
        fields: fieldsByParent.get(id) ?? [],
        templates: templatesByParent.get(id) ?? [],
      };
    },
  );
  const decks = readRows(
    db,
    "SELECT id, name, mtime_secs, common, kind FROM main.decks NOT INDEXED",
    diagnostics,
    { entityKind: "deck", code: "MALFORMED_DECK" },
    (row) => ({
      id: integer(row.id, "id"),
      name: nonemptyText(row.name, "name").replaceAll("\x1f", "::"),
      modifiedSecs: integer(row.mtime_secs, "mtime_secs"),
      common: decodeDeckCommon(bytes(row.common, "common")),
      ...decodeDeckKindContainer(bytes(row.kind, "kind")),
    }),
  );
  const deckConfigs = readRows(
    db,
    "SELECT id, name, mtime_secs, config FROM main.deck_config NOT INDEXED",
    diagnostics,
    { entityKind: "deck_config", code: "MALFORMED_DECK_CONFIG" },
    (row) => ({
      id: integer(row.id, "id"),
      name: nonemptyText(row.name, "name"),
      modifiedSecs: integer(row.mtime_secs, "mtime_secs"),
      ...decodeDeckConfig(bytes(row.config, "config")),
    }),
  );
  return { config, notetypes, decks, deckConfigs };
}

function ordinal(value: unknown): number {
  const index = integer(value, "ord");
  if (index < 0) throw new MalformedRecord("ord must not be negative");
  return index;
}

function groupByParent<T extends { ordinal: number }>(
  children: readonly { parent: number; record: T }[],
): Map<number, T[]> {
  const map = new Map<number, T[]>();
  for (const { parent, record } of children) {
    const group = map.get(parent);
    if (group) group.push(record);
    else map.set(parent, [record]);
  }
  for (const group of map.values()) group.sort((a, b) => a.ordinal - b.ordinal);
  return map;
}
