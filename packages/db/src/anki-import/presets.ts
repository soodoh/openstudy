import { randomUUID } from "node:crypto";
import {
  type AnkiCollectionInfo,
  type AnkiDeckConfig,
  mapAnkiDeckPreset,
} from "@openstudy/anki-interop";
import {
  DEFAULT_DECK_PRESET_CONFIG,
  type DeckPresetConfig,
  type DomainCommand,
} from "@openstudy/domain";
import { asc, eq } from "drizzle-orm";
import type { OpenStudyDatabase } from "../client";
import { mapDeckPresetRow } from "../row-mappers";
import { ankiPresetProvenance, deckPresets } from "../schema";
import type { ImportReportBuilder } from "./report";

function presetSemantics(config: DeckPresetConfig): string {
  const { sun, mon, tue, wed, thu, fri, sat } = config.easyDays;
  return JSON.stringify({
    ...DEFAULT_DECK_PRESET_CONFIG,
    ...config,
    easyDays: [sun, mon, tue, wed, thu, fri, sat],
  });
}

const nameKey = (name: string) => name.normalize("NFC").toLowerCase();

export function planImportPresets(
  connection: OpenStudyDatabase,
  collectionId: string,
  sourcePresets: readonly AnkiDeckConfig[],
  collection: AnkiCollectionInfo,
  report: ImportReportBuilder,
  replacing: boolean,
) {
  const projections = new Map(
    sourcePresets.map((source) => {
      const { config, issues } = mapAnkiDeckPreset(source, collection);
      for (const issue of issues)
        report.add("degradation", "Deck Preset", issue, String(source.id), source.name);
      return [source.id, { name: source.name.trim().normalize("NFC"), config }];
    }),
  );
  const local = replacing
    ? []
    : connection.db
        .select()
        .from(deckPresets)
        .where(eq(deckPresets.collectionId, collectionId))
        .orderBy(asc(deckPresets.createdAt), asc(deckPresets.id))
        .all()
        .map(mapDeckPresetRow);
  const prior = new Map(
    replacing
      ? []
      : connection.db
          .select()
          .from(ankiPresetProvenance)
          .where(eq(ankiPresetProvenance.collectionId, collectionId))
          .all()
          .map(({ sourceKey, presetId }) => [sourceKey, presetId]),
  );
  const configsById = new Map(local.map(({ id, config }) => [id, config]));
  const semanticsById = new Map<string, string>();
  const equivalentIds = new Map<string, string>();
  const names = new Set<string>();
  for (const preset of local) {
    const semantics = presetSemantics(preset.config);
    semanticsById.set(preset.id, semantics);
    if (preset.isDefault || !equivalentIds.has(semantics)) equivalentIds.set(semantics, preset.id);
    names.add(nameKey(preset.name));
  }
  const commands: Extract<DomainCommand, { type: "deck_preset.create" }>[] = [];
  const bindings: { sourceKey: string; presetId: string }[] = [];
  const planned = new Map<string, string>();
  function bind(configId?: number): string {
    const projection = configId === undefined ? undefined : projections.get(configId);
    const { name, config } = projection ?? {
      name: "OpenStudy defaults",
      config: DEFAULT_DECK_PRESET_CONFIG,
    };
    const semantics = presetSemantics(config);
    const sourceKey = JSON.stringify([configId ?? null, name, semantics]);
    const staged = planned.get(sourceKey);
    if (staged) return staged;
    const previous = prior.get(sourceKey);
    const reused =
      replacing && projection
        ? undefined
        : previous && semanticsById.get(previous) === semantics
          ? previous
          : equivalentIds.get(semantics);
    const presetId = reused ?? randomUUID();
    if (reused) {
      report.add(
        "preserve",
        "Deck Preset",
        "Compatible Deck Preset reused without changes",
        presetId,
        name,
      );
    } else {
      let availableName = name;
      if (names.has(nameKey(availableName))) {
        availableName = `${name} (Anki import)`;
        for (let index = 2; names.has(nameKey(availableName)); index++)
          availableName = `${name} (Anki import ${index})`;
      }
      names.add(nameKey(availableName));
      equivalentIds.set(semantics, presetId);
      configsById.set(presetId, config);
      commands.push({
        type: "deck_preset.create",
        payload: { id: presetId, name: availableName, config },
      });
      report.add(
        "create",
        "Deck Preset",
        availableName === name
          ? "New mapped Deck Preset"
          : "Name conflict; created a distinct Deck Preset",
        presetId,
        availableName,
      );
    }
    planned.set(sourceKey, presetId);
    if (projection && previous !== presetId) bindings.push({ sourceKey, presetId });
    return presetId;
  }
  if (replacing) for (const id of projections.keys()) bind(id);
  return { commands, bindings, bind, hasSource: (id: number) => projections.has(id), configsById };
}
