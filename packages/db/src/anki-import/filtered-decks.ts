import { randomUUID } from "node:crypto";
import { type AnkiDeck, mapAnkiFilteredDeck } from "@openstudy/anki-interop";
import type { DomainCommand, FilteredDeck } from "@openstudy/domain";
import { eq } from "drizzle-orm";
import type { OpenStudyDatabase } from "../client";
import { mapFilteredDeckRow } from "../row-mappers";
import { filteredDecks } from "../schema";
import type { ImportReportBuilder } from "./report";

const nameKey = (name: string) => name.normalize("NFC").toLowerCase();
function semantics({
  filters,
  reschedule,
  cramDelays,
}: Pick<FilteredDeck, "filters" | "reschedule" | "cramDelays">) {
  return JSON.stringify([
    filters.map(({ search, limit, order }) => [search, limit, order]),
    reschedule,
    ...(reschedule
      ? []
      : [cramDelays.againMinutes, cramDelays.hardMinutes, cramDelays.goodMinutes]),
  ]);
}

export function planImportFilteredDecks(
  connection: OpenStudyDatabase,
  collectionId: string,
  sourceDecks: readonly AnkiDeck[],
  report: ImportReportBuilder,
  replacing: boolean,
): Extract<DomainCommand, { type: "filtered_deck.create" }>[] {
  const definitions = new Map<string, Set<string>>();
  const local = replacing
    ? []
    : connection.db
        .select()
        .from(filteredDecks)
        .where(eq(filteredDecks.collectionId, collectionId))
        .all();
  for (const row of local) {
    const deck = mapFilteredDeckRow(row);
    const key = nameKey(deck.name);
    const values = definitions.get(key) ?? new Set<string>();
    values.add(semantics(deck));
    definitions.set(key, values);
  }
  const commands: Extract<DomainCommand, { type: "filtered_deck.create" }>[] = [];
  for (const source of sourceDecks) {
    if (source.kind !== "filtered") continue;
    const mapped = mapAnkiFilteredDeck(source);
    if (!mapped.ok) {
      report.add("omission", "Filtered Deck", mapped.reason, String(source.id), source.name);
      continue;
    }
    for (const issue of mapped.issues)
      report.add("degradation", "Filtered Deck", issue, String(source.id), source.name);
    const original = mapped.definition.name;
    const shape = semantics(mapped.definition);
    let name = original;
    for (
      let index = 1;
      definitions.has(nameKey(name)) && !definitions.get(nameKey(name))?.has(shape);
      index++
    ) {
      const suffix = index === 1 ? " (Anki import)" : ` (Anki import ${index})`;
      name = `${original.slice(0, 160 - suffix.length)}${suffix}`;
    }
    if (definitions.get(nameKey(name))?.has(shape)) {
      report.add(
        "preserve",
        "Filtered Deck",
        "Compatible definition kept without changes",
        String(source.id),
        name,
      );
      continue;
    }
    const id = randomUUID();
    commands.push({
      type: "filtered_deck.create",
      payload: { ...mapped.definition, id, name, buildNow: false },
    });
    definitions.set(nameKey(name), new Set([shape]));
    report.add("create", "Filtered Deck", "New definition without an active session", id, name);
  }
  return commands;
}
