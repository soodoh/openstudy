import { randomUUID } from "node:crypto";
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
  resolveAnkiScheduleClock,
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
import type { StudyDayContext } from "@openstudy/scheduler";
import { and, eq, or } from "drizzle-orm";
import type { OpenStudyDatabase } from "../client";
import { getNoteDetailById, getNoteTypeById } from "../collection-queries";
import { nextNewCardPosition } from "../commands/shared";
import { parseJsonSafe } from "../row-mappers";
import { ankiCardProvenance, ankiNoteProvenance, ankiNoteTypeProvenance } from "../schema";
import { planImportDecks } from "./decks";
import { planImportFilteredDecks } from "./filtered-decks";
import { importHash } from "./hash";
import { type AnkiImportMediaPlan, planAnkiImportMedia } from "./media";
import { planImportPresets } from "./presets";
import { createImportReport } from "./report";
import { createAnkiReviewPlanner, type PlannedAnkiReview } from "./reviews";
import { projectAnkiScheduling, reportAnkiScheduling } from "./scheduling";

export interface AnkiImportOptions {
  readonly overwriteScheduling?: boolean;
  readonly archiveKind?: "apkg" | "colpkg";
}

export interface AnkiImportPlan {
  readonly commands: readonly DomainCommand[];
  readonly report: AnkiImportReport;
  readonly media?: AnkiImportMediaPlan;
  readonly sourceStudyDayEndsAt?: number;
  readonly reviews: readonly PlannedAnkiReview[];
  readonly scheduleBaselineCardIds: readonly string[];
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
  }[];
}

type ProjectedType = Extract<ReturnType<typeof mapAnkiNoteType>, { ok: true }>;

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

function parseTypeBinding(json: string): AnkiNoteTypeBinding | null {
  const schema = parseJsonSafe<Partial<AnkiNoteTypeBinding> | null>(json, null);
  function isBindingList(value: unknown): boolean {
    return (
      Array.isArray(value) &&
      value.every(
        (member) =>
          member &&
          typeof member === "object" &&
          (member.sourceId === null || typeof member.sourceId === "string") &&
          typeof member.name === "string" &&
          Number.isInteger(member.ordinal) &&
          typeof member.nativeId === "string",
      )
    );
  }
  return schema && isBindingList(schema.fields) && isBindingList(schema.templates)
    ? (schema as AnkiNoteTypeBinding)
    : null;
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
  receiving: StudyDayContext,
  options: AnkiImportOptions,
  derivedPayloads: Map<string, Uint8Array>,
): AnkiImportPlan {
  const archive = stagedArchive.decoded;
  const replacing = mode === "replace";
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
    replacing,
  );
  const context = { collection: archive.collection, now, receiving };
  const sourceDay = verifyAnkiSourceStudyDay(archive.collection, now);
  const scheduleClock = resolveAnkiScheduleClock(context);
  const history = createAnkiReviewPlanner(
    connection,
    collectionId,
    archive,
    context,
    scheduleClock,
    options.archiveKind === "colpkg",
    report,
    replacing,
  );
  const overwriteScheduling = mode === "additive" && options.overwriteScheduling === true;
  const plannedDecks = planImportDecks(
    connection,
    collectionId,
    archive.decks,
    archive.collection,
    sourceDay,
    receivingDay,
    presets,
    report,
    replacing,
  );
  let usesSourceStudyDay = plannedDecks.carriesTransientLimits;
  let nextPosition = replacing ? 0 : nextNewCardPosition({ connection, collectionId });
  const scheduleBaselineCardIds: string[] = [];
  const filteredDeckCommands = planImportFilteredDecks(
    connection,
    collectionId,
    archive.decks,
    report,
    replacing,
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
  const sourcePresets = new Map(archive.deckConfigs.map((preset) => [preset.id, preset]));
  const homeDeckIds = new Map<number, string>();
  const sourceHomeIds = new Map<number, number>();
  function projectSchedule(sourceCard: AnkiCard, deckId: string) {
    const id = sourceHomeIds.get(sourceCard.id);
    const home = id === undefined ? undefined : sourceDecks.get(id);
    const sourcePreset = home?.kind === "normal" ? sourcePresets.get(home.configId) : undefined;
    return projectAnkiScheduling(
      sourceCard,
      context,
      scheduleClock,
      history.history(sourceCard),
      sourcePreset,
      plannedDecks.targetPreset(deckId),
    );
  }
  function keepSourceDay(mapped: ReturnType<typeof projectSchedule>) {
    const { scheduling } = mapped;
    if (
      scheduling &&
      (scheduling.buriedUntilDay !== null ||
        scheduling.dueDay !== null ||
        scheduling.lastReviewStudyDay !== null)
    )
      usesSourceStudyDay = true;
  }
  const guidCounts = new Map<string, number>();
  for (const sourceNote of archive.notes)
    guidCounts.set(sourceNote.guid, (guidCounts.get(sourceNote.guid) ?? 0) + 1);
  for (const card of archive.cards) {
    const home = resolveAnkiCardHomeDeck(card, sourceDecks);
    const target = home === null ? undefined : plannedDecks.ids.get(home);
    if (home !== null) sourceHomeIds.set(card.id, home);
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
    string,
    { ok: false; reason: string } | (ProjectedType & { sourceKey: string })
  >();
  const reusableTypes = new Map<string, { target: NoteType; schema: AnkiNoteTypeBinding }>();
  const localTypeBindings = replacing
    ? []
    : connection.db
        .select()
        .from(ankiNoteTypeProvenance)
        .where(eq(ankiNoteTypeProvenance.collectionId, collectionId))
        .all()
        .map((binding) => ({ ...binding, schema: parseTypeBinding(binding.schemaJson) }));
  const bindingsByTypeId = new Map(
    localTypeBindings.map((binding) => [binding.noteTypeId, binding]),
  );
  const bindingsBySourceKey = new Map(
    localTypeBindings.map((binding) => [binding.sourceKey, binding]),
  );
  const registeredTypes = new Set<string>();
  const updatedNoteTypes = new Map<string, NoteType>();

  const representedSourceTypes = new Set<number>();

  function projectType(source: AnkiNotetype, nativeEnhanced: boolean) {
    const key = `${source.id}:${nativeEnhanced}`;
    const cached = sourceProjections.get(key);
    if (cached) return cached;
    const mapped = mapAnkiNoteType(
      media.rewriteNoteType(source),
      {
        collectionId,
        now,
        newId: randomUUID,
        deckIds: plannedDecks.ids,
      },
      nativeEnhanced,
    );
    const projection = mapped.ok ? { ...mapped, sourceKey: typeSourceKey(source, mapped) } : mapped;
    sourceProjections.set(key, projection);
    if (projection.ok)
      for (const issue of projection.issues)
        report.add("degradation", "Note Type", issue, String(source.id), source.name);
    return projection;
  }

  function registerType(source: AnkiNotetype, projection: ProjectedType & { sourceKey: string }) {
    const { noteType, sourceKey, schema } = projection;
    if (registeredTypes.has(noteType.id)) return;
    registeredTypes.add(noteType.id);
    representedSourceTypes.add(source.id);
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
    typeBindings.push({ noteTypeId: noteType.id, sourceKey, schema });
    report.add("create", "Note Type", "New imported Note Type", noteType.id, noteType.name);
  }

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
      mode === "copies" || replacing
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

    const prepared = prepareAnkiImportNote(
      sourceNote,
      source,
      media,
      existing?.noteType.kind !== "standard" &&
        incomingCards.length === 1 &&
        incomingCards[0]?.ordinal === 0,
    );
    if (!prepared.ok) {
      omitNote(prepared.reason);
      continue;
    }
    const nativeEnhanced = prepared.nativeEnhanced === true;
    const projection = projectType(source, nativeEnhanced);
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
        saved?.schema &&
        savedType &&
        typeShape(savedType) === typeShape(projection.noteType) &&
        matchAnkiNoteTypeSchema(source, saved.schema, savedType, nativeEnhanced)
          ? { target: savedType, schema: saved.schema }
          : { target: projection.noteType, schema: projection.schema };
      reusableTypes.set(sourceKey, candidate);
    }
    const noteType = existing?.noteType ?? candidate.target;
    const savedSchema = existing && bindingsByTypeId.get(noteType.id);
    const mapping = existing
      ? savedSchema?.schema &&
        matchAnkiNoteTypeSchema(source, savedSchema.schema, noteType, nativeEnhanced)
      : matchAnkiNoteTypeSchema(source, candidate.schema, noteType, nativeEnhanced);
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
    const suppliedSpecs = newSpecs.filter(({ generationKey }) => incomingByKey.has(generationKey));
    const missingSiblings = newSpecs.length - suppliedSpecs.length;
    if (
      (!existing && creations.length === 0) ||
      suppliedSpecs.length !== creations.length ||
      (missingSiblings > 0 &&
        (mappedSourceIds.size === 0 || mappedSourceIds.size !== incomingCards.length))
    ) {
      omitNote("Generated Card or Home Deck could not be mapped; Note left unchanged");
      continue;
    }

    if (missingSiblings > 0)
      report.add(
        "omission",
        "Note",
        "Only Sibling Cards present in the source archive were imported",
        String(sourceNote.id),
        guid,
      );

    const verifiedCreations = new Set<string>();
    for (const [index, card] of creations.entries()) {
      const sourceCard = incomingByKey.get(card.generationKey);
      if (!sourceCard || !card.deckId)
        throw new Error("Imported Card is missing its source or Home Deck");
      const mapped = projectSchedule(sourceCard, card.deckId);
      reportAnkiScheduling(report, sourceCard, mapped);
      keepSourceDay(mapped);
      creations[index] = {
        ...card,
        scheduling: mapped.scheduling ?? createInitialSchedulingState(nextPosition++),
      };
      if (mapped.scheduling) verifiedCreations.add(card.id);
      report.add(
        "create",
        "Card",
        mapped.scheduling
          ? "New Card with imported Scheduling State"
          : "New Card with fresh Scheduling State because the source schedule was unrecoverable",
        card.id,
      );
      history.importNew(sourceCard, guid, card.generationKey, card.id);
    }
    if (noteType.id === projection.noteType.id) registerType(source, projection);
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
    if (mode === "copies") continue;
    noteBindings.push({ guid, noteId, hashes: merged.hashes });
    const createdByKey = new Map(creations.map((card) => [card.generationKey, card]));
    for (const [generationKey, sourceCard] of incomingByKey) {
      const current = currentByKey.get(generationKey);
      const created = createdByKey.get(generationKey);
      const cardId = current?.id ?? created?.id;
      if (!cardId || !generatedKeys.has(generationKey)) continue;
      const bindings = replacing
        ? []
        : connection.db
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
        if (current) history.preserve(sourceCard);
        continue;
      }
      if (!bindings.length)
        cardBindings.push({ guid, cardId, generationKey, sourceCardId: String(sourceCard.id) });
      if (created && verifiedCreations.has(cardId)) scheduleBaselineCardIds.push(cardId);
      if (!current) continue;
      if (!overwriteScheduling) {
        report.add(
          "preserve",
          "Card",
          "Local Scheduling State, Home Deck, and Reviews kept",
          cardId,
        );
        history.preserve(sourceCard);
        continue;
      }
      const mapped =
        current.trashedAt === null && sourceHomeIds.has(sourceCard.id)
          ? projectSchedule(sourceCard, current.deckId)
          : null;
      if (
        mapped?.scheduling &&
        bindings.length &&
        history.overwrite(sourceCard, guid, current, mapped.scheduling)
      ) {
        reportAnkiScheduling(report, sourceCard, mapped);
        keepSourceDay(mapped);
        if (importHash(current.scheduling) !== importHash(mapped.scheduling)) {
          commands.push({
            type: "card.update_scheduling",
            payload: { id: cardId, scheduling: mapped.scheduling },
          });
          report.add("update", "Card", "Imported Scheduling State updated; Home Deck kept", cardId);
        } else {
          report.add(
            "preserve",
            "Card",
            "Scheduling State already matches; Home Deck kept",
            cardId,
          );
        }
        scheduleBaselineCardIds.push(cardId);
      } else {
        if (mapped && !mapped.scheduling) reportAnkiScheduling(report, sourceCard, mapped);
        history.preserve(sourceCard);
        report.add(
          "degradation",
          "Card",
          "Scheduling conflict; local Scheduling State and Reviews kept",
          cardId,
        );
      }
    }
  }
  if (replacing) {
    for (const source of archive.notetypes) {
      if (representedSourceTypes.has(source.id)) continue;
      const projection = projectType(source, false);
      if (projection.ok) registerType(source, projection);
      else report.add("omission", "Note Type", projection.reason, String(source.id), source.name);
    }
  }
  const plannedMedia = media.finish(commands, updatedNoteTypes);
  const plannedReviews = history.finish();
  return {
    commands,
    media: plannedMedia,
    sourceStudyDayEndsAt: usesSourceStudyDay ? scheduleClock?.endsAt : undefined,
    reviews: plannedReviews,
    scheduleBaselineCardIds,
    report: {
      packageVersion: archive.packageVersion,
      mode,
      overwriteScheduling,
      entries: report.entries(),
    },
    deckBindings: plannedDecks.bindings,
    presetBindings: presets.bindings,
    typeBindings,
    noteBindings,
    cardBindings,
  };
}
