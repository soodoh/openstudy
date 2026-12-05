import { createHash, randomUUID } from "node:crypto";
import {
  type AnkiCard,
  type AnkiImportMode,
  type AnkiImportReport,
  type AnkiNoteTypeBinding,
  type AnkiNotetype,
  listAnkiImportArchiveFindings,
  mapAnkiNoteFields,
  mapAnkiNoteType,
  matchAnkiCardGenerations,
  matchAnkiNoteTypeSchema,
  prepareAnkiImportNote,
  resolveAnkiCardHomeDeck,
  type StagedAnkiArchive,
  verifyAnkiSourceStudyDay,
} from "@openstudy/anki-interop";
import { listCardsSync } from "@openstudy/card-runtime";
import {
  type CreateCardInput,
  createInitialSchedulingState,
  type DomainCommand,
  type NoteType,
  normalizeTagList,
  type StudyDay,
} from "@openstudy/domain";
import { and, eq, or } from "drizzle-orm";
import type { OpenStudyDatabase } from "../client";
import { getNoteDetailById, getNoteTypeById } from "../collection-queries";
import { nextNewCardPosition } from "../commands/shared";
import { ankiCardProvenance, ankiNoteProvenance, ankiNoteTypeProvenance } from "../schema";
import { planImportDecks } from "./decks";
import { planImportFilteredDecks } from "./filtered-decks";
import { type AnkiImportMediaPlan, planAnkiImportMedia } from "./media";
import { planImportPresets } from "./presets";
import { createImportReport } from "./report";

export interface AnkiImportPlan {
  readonly commands: readonly DomainCommand[];
  readonly report: AnkiImportReport;
  readonly media?: AnkiImportMediaPlan;
  readonly sourceTransientEndsAt?: number;
  readonly deckBindings: ReturnType<typeof planImportDecks>["bindings"];
  readonly presetBindings: ReturnType<typeof planImportPresets>["bindings"];
  readonly typeBindings: readonly {
    noteTypeId: string;
    sourceKey: string;
    schema: AnkiNoteTypeBinding;
  }[];
  readonly noteBindings: readonly {
    guid: string;
    noteId: string;
    hashes: Record<string, string>;
  }[];
  readonly cardBindings: readonly {
    guid: string;
    cardId: string;
    generationKey: string;
    sourceCardId: string;
    isNew: boolean;
  }[];
}

type ProjectedType = Extract<ReturnType<typeof mapAnkiNoteType>, { ok: true }>;

export function importHash(value: unknown): string {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function typeSourceKey(source: AnkiNotetype, mapped: ProjectedType): string {
  return importHash([
    source.id,
    source.originalId?.toString(),
    typeShape(mapped.noteType),
    mapped.schema.fields.map(({ sourceId }) => sourceId),
    mapped.schema.templates.map(({ sourceId }) => sourceId),
  ]);
}

function typeShape(type: NoteType): string {
  return importHash([
    type.name,
    type.kind,
    type.css,
    type.fields.map(({ id: _id, ...field }) => field),
    type.cardTemplates.map(({ id: _id, noteTypeId: _noteTypeId, ...template }) => template),
  ]);
}

function mergeFields(
  noteType: NoteType,
  incoming: Record<string, string>,
  local: Readonly<Record<string, string>>,
  baseline: Record<string, string>,
) {
  const fields = { ...local };
  const hashes = { ...baseline };
  let conflict = false;
  let changed = false;
  for (const { id, name } of noteType.fields) {
    if (!Object.hasOwn(incoming, name)) continue;
    const value = incoming[name] ?? "";
    const localValue = Object.hasOwn(local, name) ? (local[name] ?? "") : "";
    const hash = importHash(value);
    if (localValue === value || baseline[id] === importHash(localValue)) {
      fields[name] = value;
      hashes[id] = hash;
      changed ||= localValue !== value;
    } else if (baseline[id] !== hash) {
      conflict = true;
    }
  }
  return { fields, hashes, changed, conflict };
}

export function planAnkiImport(
  connection: OpenStudyDatabase,
  collectionId: string,
  stagedArchive: StagedAnkiArchive,
  mode: AnkiImportMode,
  now: number,
  receivingDay: StudyDay,
  derivedPayloads: Map<string, Uint8Array>,
): AnkiImportPlan {
  const archive = stagedArchive.decoded;
  const report = createImportReport();
  const media = planAnkiImportMedia(
    connection,
    collectionId,
    stagedArchive,
    report,
    derivedPayloads,
  );
  for (const finding of listAnkiImportArchiveFindings(archive)) {
    report.add(finding.category, finding.entity, finding.reason, finding.id, finding.label);
  }

  const presets = planImportPresets(
    connection,
    collectionId,
    archive.deckConfigs,
    archive.collection,
    report,
  );
  const sourceDay = verifyAnkiSourceStudyDay(archive.collection, now);
  const canCarryBurial =
    sourceDay !== null && archive.collection.rawConfig.lastUnburied === sourceDay.index;
  const plannedDecks = planImportDecks(
    connection,
    collectionId,
    archive.decks,
    archive.collection,
    sourceDay,
    receivingDay,
    presets,
    report,
  );
  let carriesTransientState = plannedDecks.carriesTransientLimits;
  let nextPosition = canCarryBurial ? nextNewCardPosition({ connection, collectionId }) : 0;
  const filteredDeckCommands = planImportFilteredDecks(
    connection,
    collectionId,
    archive.decks,
    report,
  );
  const commands: DomainCommand[] = [
    ...presets.commands,
    ...plannedDecks.commands,
    ...filteredDeckCommands,
  ];
  const typeBindings: AnkiImportPlan["typeBindings"][number][] = [];
  const noteBindings: AnkiImportPlan["noteBindings"][number][] = [];
  const cardBindings: AnkiImportPlan["cardBindings"][number][] = [];
  const sourceTypes = new Map(archive.notetypes.map((source) => [source.id, source]));
  const sourceCards = new Map<number, AnkiCard[]>();
  const sourceDecks = new Map(archive.decks.map((deck) => [deck.id, deck]));
  const homeDeckIds = new Map<number, string>();
  const guidCounts = new Map<string, number>();
  for (const sourceNote of archive.notes)
    guidCounts.set(sourceNote.guid, (guidCounts.get(sourceNote.guid) ?? 0) + 1);
  for (const card of archive.cards) {
    const home = resolveAnkiCardHomeDeck(card, sourceDecks);
    const target = home === null ? undefined : plannedDecks.ids.get(home);
    if (target) homeDeckIds.set(card.id, target);
    else
      report.add(
        "omission",
        "Card",
        "Source Card Home Deck could not be recovered unambiguously",
        String(card.id),
      );
    if (sourceDecks.get(card.deckId)?.kind === "filtered")
      report.add(
        "omission",
        "Card",
        "Active source Filtered Deck membership was not imported",
        String(card.id),
      );
    const siblings = sourceCards.get(card.noteId) ?? [];
    siblings.push(card);
    sourceCards.set(card.noteId, siblings);
  }
  const sourceProjections = new Map<
    number,
    { ok: false; reason: string } | (ProjectedType & { sourceKey: string })
  >();
  const reusableTypes = new Map<string, { target: NoteType; schema: AnkiNoteTypeBinding }>();
  const localTypeBindings = connection.db
    .select()
    .from(ankiNoteTypeProvenance)
    .where(eq(ankiNoteTypeProvenance.collectionId, collectionId))
    .all();
  const bindingsByTypeId = new Map(
    localTypeBindings.map((binding) => [binding.noteTypeId, binding]),
  );
  const bindingsBySourceKey = new Map(
    localTypeBindings.map((binding) => [binding.sourceKey, binding]),
  );
  const registeredTypes = new Set<string>();
  const updatedNoteTypes = new Map<string, NoteType>();

  for (const sourceNote of archive.notes) {
    const { guid } = sourceNote;
    const source = sourceTypes.get(sourceNote.notetypeId);
    const incomingCards = sourceCards.get(sourceNote.id) ?? [];
    const omitNote = (reason: string) => {
      report.add("skip", "Note", reason, String(sourceNote.id), guid);
      for (const card of incomingCards)
        report.add("omission", "Card", "Source Note was not imported", String(card.id));
    };
    if (!guid || guidCounts.get(guid) !== 1 || !source) {
      omitNote("Duplicate or missing Note GUID, or missing source Note Type");
      continue;
    }
    const provenance =
      mode === "copies"
        ? undefined
        : connection.db
            .select()
            .from(ankiNoteProvenance)
            .where(
              and(
                eq(ankiNoteProvenance.collectionId, collectionId),
                eq(ankiNoteProvenance.guid, guid),
              ),
            )
            .get();
    if (provenance && mode === "skip_existing") {
      report.add("skip", "Note", "Existing Note left untouched", provenance.noteId, guid);
      for (const card of incomingCards)
        report.add("skip", "Card", "Existing Note left untouched", String(card.id));
      continue;
    }
    const existing = provenance
      ? getNoteDetailById(connection, collectionId, provenance.noteId)
      : null;
    if (provenance && (!existing || existing.note.trashedAt !== null)) {
      omitNote("Matched Note is unavailable or in Trash");
      continue;
    }

    let projection = sourceProjections.get(source.id);
    if (!projection) {
      const mapped = mapAnkiNoteType(media.rewriteNoteType(source), {
        collectionId,
        now,
        newId: randomUUID,
        deckIds: plannedDecks.ids,
      });
      projection = mapped.ok ? { ...mapped, sourceKey: typeSourceKey(source, mapped) } : mapped;
      sourceProjections.set(source.id, projection);
      if (projection.ok)
        for (const issue of projection.issues)
          report.add("degradation", "Note Type", issue, String(source.id), source.name);
    }
    if (!projection.ok) {
      omitNote(projection.reason);
      continue;
    }
    const { sourceKey } = projection;
    let candidate = reusableTypes.get(sourceKey);
    if (!candidate) {
      const saved = bindingsBySourceKey.get(sourceKey);
      const savedType = saved && getNoteTypeById(connection, collectionId, saved.noteTypeId);
      candidate =
        saved &&
        savedType &&
        typeShape(savedType) === typeShape(projection.noteType) &&
        matchAnkiNoteTypeSchema(source, JSON.parse(saved.schemaJson), savedType)
          ? { target: savedType, schema: JSON.parse(saved.schemaJson) }
          : { target: projection.noteType, schema: projection.schema };
      reusableTypes.set(sourceKey, candidate);
    }
    const noteType = existing?.noteType ?? candidate.target;
    const savedSchema = existing && bindingsByTypeId.get(noteType.id);
    const mapping = existing
      ? savedSchema && matchAnkiNoteTypeSchema(source, JSON.parse(savedSchema.schemaJson), noteType)
      : matchAnkiNoteTypeSchema(source, candidate.schema, noteType);
    const prepared = prepareAnkiImportNote(sourceNote, source, media);
    if (!prepared.ok) {
      omitNote(prepared.reason);
      continue;
    }
    const content = mapping && mapAnkiNoteFields(prepared.note, noteType, mapping);
    if (!mapping || !content) {
      omitNote("Note Type schema conflicts with the matched Note");
      continue;
    }
    for (const issue of [...prepared.issues, ...content.issues])
      report.add("degradation", "Note", issue, String(sourceNote.id), guid);
    if (existing && savedSchema?.sourceKey !== sourceKey)
      report.add(
        "preserve",
        "Note Type",
        "Existing Note Type kept; source definition differs",
        noteType.id,
        noteType.name,
      );
    const noteId = existing?.note.id ?? randomUUID();
    const merged = mergeFields(
      noteType,
      content.fields,
      existing?.note.fields ?? content.fields,
      provenance ? JSON.parse(provenance.fieldHashesJson) : {},
    );
    const tags = normalizeTagList([...(existing?.note.tags ?? []), ...content.tags]);
    const generated = listCardsSync(noteType, { fields: merged.fields });
    const generatedKeys = new Set(generated.map((card) => card.generationKey));
    const incomingByKey = matchAnkiCardGenerations(
      noteType,
      content.fields,
      mapping,
      incomingCards,
    );
    const mappedSourceIds = new Set([...incomingByKey.values()].map((card) => card.id));
    for (const card of incomingCards) {
      if (!mappedSourceIds.has(card.id))
        report.add(
          "omission",
          "Card",
          "Source Card generation could not be mapped unambiguously",
          String(card.id),
        );
    }
    const currentByKey = new Map(existing?.cards.map((card) => [card.generationKey, card]));
    const needReconciliation = !existing || merged.changed;
    const creations: CreateCardInput[] = [];
    const newSpecs = needReconciliation
      ? generated.filter((spec) => !currentByKey.has(spec.generationKey))
      : [];
    for (const spec of newSpecs) {
      const sourceCard = incomingByKey.get(spec.generationKey);
      const deckId = sourceCard && homeDeckIds.get(sourceCard.id);
      if (sourceCard && deckId)
        creations.push({ id: randomUUID(), generationKey: spec.generationKey, deckId });
    }
    if ((!existing && generated.length === 0) || newSpecs.length !== creations.length) {
      omitNote("Generated Card or Home Deck could not be mapped; Note left unchanged");
      continue;
    }

    const positions = nextPosition;
    nextPosition += creations.length;
    const sourceBurials = creations.map(
      ({ generationKey }) => incomingByKey.get(generationKey)?.queue,
    );
    const carriesBurial =
      canCarryBurial && sourceBurials.some((queue) => queue === -2 || queue === -3);
    if (carriesBurial) {
      carriesTransientState = true;
      for (const [index, card] of creations.entries()) {
        const queue = sourceBurials[index];
        creations[index] = {
          ...card,
          scheduling: {
            ...createInitialSchedulingState(positions + index),
            ...(queue === -2 || queue === -3
              ? {
                  buriedUntilDay: receivingDay,
                  buryKind: queue === -2 ? "sibling" : "manual",
                }
              : {}),
          },
        };
      }
    }
    if (noteType.id === projection.noteType.id && !registeredTypes.has(noteType.id)) {
      registeredTypes.add(noteType.id);
      commands.push({
        type: "note_type.create",
        payload: {
          id: noteType.id,
          name: noteType.name,
          kind: noteType.kind,
          css: noteType.css,
          fields: noteType.fields,
          cardTemplates: noteType.cardTemplates,
        },
      });
      typeBindings.push({ noteTypeId: noteType.id, sourceKey, schema: projection.schema });
      report.add("create", "Note Type", "New imported Note Type", noteType.id, noteType.name);
    }
    if (!existing || merged.changed) updatedNoteTypes.set(noteId, noteType);
    if (!existing) {
      commands.push({
        type: "note.create",
        payload: {
          id: noteId,
          noteTypeId: noteType.id,
          fields: merged.fields,
          tags,
          cards: creations,
        },
      });
      report.add(
        "create",
        "Note",
        mode === "copies" ? "Independent Note copy" : "New Note GUID",
        noteId,
        guid,
      );
    } else if (merged.changed || tags.length !== existing.note.tags.length) {
      commands.push({
        type: "note.update",
        payload: {
          id: noteId,
          ...(merged.changed
            ? { fields: merged.fields, createCards: creations, confirmOrphanCards: true }
            : {}),
          tags,
        },
      });
      report.add("update", "Note", "Matched Note fields or Tags updated", noteId, guid);
    } else {
      report.add("preserve", "Note", "No incoming changes to apply", noteId, guid);
    }
    if (merged.conflict)
      report.add("degradation", "Note", "Conflicting fields kept their local values", noteId, guid);

    if (merged.changed) {
      for (const card of existing?.cards ?? []) {
        if (card.trashedAt === null && !generatedKeys.has(card.generationKey))
          report.add("update", "Card", "Orphaned Card moved to Trash", card.id);
        if (card.trashReason === "orphan" && generatedKeys.has(card.generationKey))
          report.add("update", "Card", "Orphaned Card restored", card.id);
      }
    }
    for (const card of creations) {
      report.add(
        "create",
        "Card",
        card.scheduling?.buryKind
          ? "New Card with verified burial mapped to the receiving Study Day"
          : "New Card with fresh Scheduling State",
        card.id,
      );
      const sourceCard = incomingByKey.get(card.generationKey);
      if (!canCarryBurial && (sourceCard?.queue === -2 || sourceCard?.queue === -3))
        report.add(
          "omission",
          "Card",
          "Expired or unverifiable source burial was not imported",
          String(sourceCard.id),
        );
      if (sourceCard)
        report.add(
          "omission",
          "Card",
          "Other source Scheduling State is not imported",
          String(sourceCard.id),
        );
    }
    if (mode !== "copies") noteBindings.push({ guid, noteId, hashes: merged.hashes });
    const createdByKey = new Map(creations.map((card) => [card.generationKey, card]));
    for (const [generationKey, sourceCard] of incomingByKey) {
      const current = currentByKey.get(generationKey);
      const created = createdByKey.get(generationKey);
      if (current && generatedKeys.has(generationKey))
        report.add(
          "preserve",
          "Card",
          "Local Scheduling State, Home Deck, and Reviews kept",
          current.id,
        );
      const cardId = current?.id ?? created?.id;
      if (!cardId || mode === "copies" || !generatedKeys.has(generationKey)) continue;
      const bindings = connection.db
        .select()
        .from(ankiCardProvenance)
        .where(
          and(
            eq(ankiCardProvenance.collectionId, collectionId),
            or(
              eq(ankiCardProvenance.cardId, cardId),
              and(
                eq(ankiCardProvenance.guid, guid),
                eq(ankiCardProvenance.generationKey, generationKey),
              ),
            ),
          ),
        )
        .all();
      if (
        bindings.some(
          (binding) =>
            binding.cardId !== cardId ||
            binding.guid !== guid ||
            binding.generationKey !== generationKey,
        )
      ) {
        report.add(
          "degradation",
          "Card",
          "Existing Card provenance conflicts; binding left unchanged",
          cardId,
        );
        continue;
      }
      if (!bindings.length)
        cardBindings.push({
          guid,
          cardId,
          generationKey,
          sourceCardId: String(sourceCard.id),
          isNew: Boolean(created),
        });
    }
  }
  const plannedMedia = media.finish(commands, updatedNoteTypes);
  return {
    commands,
    media: plannedMedia,
    sourceTransientEndsAt: carriesTransientState ? sourceDay?.endsAt : undefined,
    report: { packageVersion: archive.packageVersion, mode, entries: report.entries() },
    deckBindings: plannedDecks.bindings,
    presetBindings: presets.bindings,
    typeBindings,
    noteBindings,
    cardBindings,
  };
}
