import { randomUUID } from "node:crypto";
import type { AnkiDeck } from "@openstudy/anki-interop";
import {
  type DomainCommand,
  formatDeckPath,
  HIERARCHY_DELIMITER,
  normalizeDeckSegment,
} from "@openstudy/domain";
import { and, eq, isNull } from "drizzle-orm";
import type { OpenStudyDatabase } from "../client";
import { deckPresets, decks } from "../schema";
import type { ImportReportBuilder } from "./report";

function pathSegments(path: string): string[] | null {
  const segments = path.split(HIERARCHY_DELIMITER).map(normalizeDeckSegment);
  return segments.length <= 64 && segments.every((segment) => segment !== null) ? segments : null;
}

function segmentKey(name: string): string {
  return name.normalize("NFC").toLowerCase();
}

export function planImportDecks(
  connection: OpenStudyDatabase,
  collectionId: string,
  sourceDecks: readonly AnkiDeck[],
  report: ImportReportBuilder,
) {
  const activeDecks = connection.db
    .select({ id: decks.id, parentDeckId: decks.parentDeckId, name: decks.name })
    .from(decks)
    .where(and(eq(decks.collectionId, collectionId), isNull(decks.trashedAt)))
    .all();
  const preset = connection.db
    .select({ id: deckPresets.id })
    .from(deckPresets)
    .where(and(eq(deckPresets.collectionId, collectionId), eq(deckPresets.isDefault, true)))
    .get();
  const activeIds = new Set(activeDecks.map((deck) => deck.id));
  const children = new Map<string, string | null>();
  const childKey = (parent: string | null, name: string) =>
    JSON.stringify([parent, segmentKey(name)]);
  for (const deck of activeDecks) {
    const key = childKey(deck.parentDeckId, deck.name);
    children.set(key, children.has(key) ? null : deck.id);
  }
  const paths = sourceDecks.map((source) => ({ source, segments: pathSegments(source.name) }));
  const pathCounts = new Map<string, number>();
  for (const { source, segments } of paths) {
    if (source.kind !== "normal" || !segments) continue;
    const key = formatDeckPath(segments.map(segmentKey));
    pathCounts.set(key, (pathCounts.get(key) ?? 0) + 1);
  }

  const commands: Extract<DomainCommand, { type: "deck.create" }>[] = [];
  const bindings: { deckId: string; sourceKey: string }[] = [];
  const ids = new Map<number, string>();
  for (const { source, segments } of paths) {
    const sourceId = String(source.id);
    if (source.kind === "filtered") {
      report.add(
        "omission",
        "Deck",
        "Filtered Deck definitions are not imported",
        sourceId,
        source.name,
      );
      continue;
    }
    if (!segments || pathCounts.get(formatDeckPath(segments.map(segmentKey))) !== 1) {
      report.add(
        "omission",
        "Deck",
        "Invalid or ambiguous source Deck path",
        sourceId,
        source.name,
      );
      continue;
    }
    let parentDeckId: string | null = null;
    for (const [index, name] of segments.entries()) {
      const key = childKey(parentDeckId, name);
      const existing = children.get(key);
      if (existing === null || (existing === undefined && !preset)) {
        parentDeckId = null;
        break;
      }
      if (existing !== undefined) {
        parentDeckId = existing;
        continue;
      }
      const id = randomUUID();
      if (!preset) throw new Error("Collection must have a default Deck Preset");
      commands.push({
        type: "deck.create",
        payload: { id, parentDeckId, name, presetId: preset.id },
      });
      children.set(key, id);
      parentDeckId = id;
      report.add(
        "create",
        "Deck",
        "New Deck path with the default Deck Preset",
        id,
        formatDeckPath(segments.slice(0, index + 1)),
      );
    }
    if (parentDeckId === null) {
      report.add(
        "omission",
        "Deck",
        "Deck path could not be resolved unambiguously",
        sourceId,
        source.name,
      );
      continue;
    }
    ids.set(source.id, parentDeckId);
    bindings.push({
      deckId: parentDeckId,
      sourceKey: JSON.stringify([sourceId, formatDeckPath(segments)]),
    });
    if (activeIds.has(parentDeckId))
      report.add(
        "preserve",
        "Deck",
        "Existing Deck path; settings unchanged",
        parentDeckId,
        source.name,
      );
  }
  return { commands, ids, bindings };
}
