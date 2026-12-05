import { randomUUID } from "node:crypto";
import {
  type AnkiCollectionInfo,
  type AnkiDeck,
  type AnkiSourceStudyDay,
  mapAnkiDeckOverrides,
} from "@openstudy/anki-interop";
import {
  type DomainCommand,
  formatDeckPath,
  HIERARCHY_DELIMITER,
  normalizeDeckSegment,
  type StudyDay,
} from "@openstudy/domain";
import { and, eq, isNull } from "drizzle-orm";
import type { OpenStudyDatabase } from "../client";
import { mapDeckRow } from "../row-mappers";
import { decks } from "../schema";
import type { planImportPresets } from "./presets";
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
  collection: AnkiCollectionInfo,
  sourceDay: AnkiSourceStudyDay | null,
  receivingDay: StudyDay,
  presets: ReturnType<typeof planImportPresets>,
  report: ImportReportBuilder,
  replacing: boolean,
) {
  const activeDecks = replacing
    ? []
    : connection.db
        .select()
        .from(decks)
        .where(and(eq(decks.collectionId, collectionId), isNull(decks.trashedAt)))
        .all()
        .map(mapDeckRow);
  const activeIds = new Set(activeDecks.map((deck) => deck.id));
  const children = new Map<string, string | null>();
  const childKey = (parent: string | null, name: string) =>
    JSON.stringify([parent, segmentKey(name)]);
  for (const deck of activeDecks) {
    const key = childKey(deck.parentDeckId, deck.name);
    children.set(key, children.has(key) ? null : deck.id);
  }
  const paths = sourceDecks
    .map((source) => ({ source, segments: pathSegments(source.name) }))
    .sort((a, b) => (a.segments?.length ?? 0) - (b.segments?.length ?? 0));
  const pathCounts = new Map<string, number>();
  for (const { source, segments } of paths) {
    if (source.kind !== "normal" || !segments) continue;
    const key = formatDeckPath(segments.map(segmentKey));
    pathCounts.set(key, (pathCounts.get(key) ?? 0) + 1);
  }

  const commands: Extract<DomainCommand, { type: "deck.create" }>[] = [];
  const bindings: { deckId: string; sourceKey: string }[] = [];
  const ids = new Map<number, string>();
  let carriesTransientLimits = false;
  for (const { source, segments } of paths) {
    const sourceId = String(source.id);
    if (source.kind === "filtered") continue;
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
      if (existing === null) {
        parentDeckId = null;
        break;
      }
      if (existing !== undefined) {
        parentDeckId = existing;
        continue;
      }
      const id = randomUUID();
      const sourceAtPath = index === segments.length - 1 ? source : undefined;
      const presetId = presets.bind(sourceAtPath?.configId);
      if (sourceAtPath && !presets.hasSource(sourceAtPath.configId))
        report.add(
          "degradation",
          "Deck",
          "Source Deck Preset unavailable; using OpenStudy defaults",
          sourceId,
          source.name,
        );
      const mapped =
        sourceAtPath && mapAnkiDeckOverrides(sourceAtPath, collection, sourceDay, receivingDay);
      if (mapped) {
        for (const issue of mapped.issues)
          report.add("omission", "Deck", issue, sourceId, source.name);
        if (mapped.overrides.todayDailyLimits) carriesTransientLimits = true;
      }
      commands.push({
        type: "deck.create",
        payload: {
          id,
          parentDeckId,
          name,
          presetId,
          overrides: mapped ? mapped.overrides : undefined,
        },
      });
      children.set(key, id);
      parentDeckId = id;
      report.add(
        "create",
        "Deck",
        mapped?.overrides.todayDailyLimits
          ? "New Deck with an explicit Deck Preset and verified today-only daily limits"
          : "New Deck path with an explicit Deck Preset",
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
  const targetSettings = new Map(activeDecks.map((deck) => [deck.id, deck]));
  const plannedSettings = new Map(commands.map(({ payload }) => [payload.id, payload]));
  function targetPreset(deckId: string) {
    const target = targetSettings.get(deckId) ?? plannedSettings.get(deckId);
    if (!target) return undefined;
    const preset = presets.configsById.get(target.presetId);
    if (!preset) return undefined;
    const desiredRetention = target.overrides?.desiredRetention;
    return desiredRetention == null ? preset : { ...preset, desiredRetention };
  }
  return { commands, ids, bindings, carriesTransientLimits, targetPreset };
}
