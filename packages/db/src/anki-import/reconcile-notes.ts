import { randomUUID } from "node:crypto";
import {
  type AnkiCard,
  type AnkiImportMode,
  type AnkiNote,
  type AnkiNotetype,
  mapAnkiNoteFields,
  matchAnkiCardGenerations,
  prepareAnkiImportNote,
} from "@openstudy/anki-interop";
import { listCardsSync } from "@openstudy/card-runtime";
import {
  type CreateCardInput,
  createInitialSchedulingState,
  type DomainCommand,
  type NoteType,
  normalizeTagList,
} from "@openstudy/domain";
import { and, eq, or } from "drizzle-orm";
import type { OpenStudyDatabase } from "../client";
import { getNoteDetailById } from "../collection-queries";
import { nextNewCardPosition } from "../commands/shared";
import { parseJsonSafe } from "../row-mappers";
import { ankiCardProvenance, ankiNoteProvenance } from "../schema";
import { importHash } from "./hash";
import type { planAnkiImportMedia } from "./media";
import { createAnkiNoteTypePlanner } from "./note-types";
import type { ImportReportBuilder } from "./report";
import type { createAnkiReviewPlanner } from "./reviews";
import { type projectAnkiScheduling, reportAnkiScheduling } from "./scheduling";

export interface PlannedAnkiNoteBinding {
  readonly guid: string;
  readonly noteId: string;
  readonly hashes: Record<string, string>;
}

export interface PlannedAnkiCardBinding {
  readonly guid: string;
  readonly cardId: string;
  readonly generationKey: string;
  readonly sourceCardId: string;
}

function parseFieldHashes(json: string): Record<string, string> {
  const value = parseJsonSafe<unknown>(json, null);
  if (value === null || typeof value !== "object" || Array.isArray(value)) return {};
  const entries = Object.entries(value);
  if (entries.some(([, hash]) => typeof hash !== "string" || !/^[a-f0-9]{64}$/.test(hash)))
    return {};
  return Object.fromEntries(entries);
}

export function parseObservedCardGenerationKeys(json: string | null): Set<string> {
  const value = parseJsonSafe<unknown>(json, null);
  return new Set(Array.isArray(value) ? value.filter((key) => typeof key === "string") : []);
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

export function createAnkiNoteReconciler({
  connection,
  collectionId,
  mode,
  now,
  overwriteScheduling,
  media,
  report,
  history,
  deckIds,
  homeDeckIds,
  hasSourceHome,
  projectSchedule,
}: {
  connection: OpenStudyDatabase;
  collectionId: string;
  mode: AnkiImportMode;
  now: number;
  overwriteScheduling: boolean;
  media: ReturnType<typeof planAnkiImportMedia>;
  report: ImportReportBuilder;
  history: ReturnType<typeof createAnkiReviewPlanner>;
  deckIds: ReadonlyMap<number, string>;
  homeDeckIds: ReadonlyMap<number, string>;
  hasSourceHome: (cardId: number) => boolean;
  projectSchedule: (
    sourceCard: AnkiCard,
    deckId: string,
  ) => ReturnType<typeof projectAnkiScheduling>;
}) {
  const replacing = mode === "replace";
  const commands: DomainCommand[] = [];
  const noteBindings: PlannedAnkiNoteBinding[] = [];
  const cardBindings: PlannedAnkiCardBinding[] = [];
  const scheduleBaselineCardIds: string[] = [];
  const updatedNoteTypes = new Map<string, NoteType>();
  let nextPosition = replacing ? 0 : nextNewCardPosition({ connection, collectionId });
  let usesSourceStudyDay = false;
  const noteTypes = createAnkiNoteTypePlanner({
    connection,
    collectionId,
    now,
    replacing,
    deckIds,
    media,
    report,
    commands,
  });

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
  function reconcile(
    sourceNote: AnkiNote,
    source: AnkiNotetype | undefined,
    incomingCards: readonly AnkiCard[],
    duplicateGuid: boolean,
  ) {
    const { guid } = sourceNote;
    const omitNote = (reason: string) => {
      report.add("skip", "Note", reason, String(sourceNote.id), guid);
      for (const card of incomingCards)
        report.add("omission", "Card", "Source Note was not imported", String(card.id));
    };
    if (!guid || duplicateGuid || !source) {
      omitNote("Duplicate or missing Note GUID, or missing source Note Type");
      return;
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
      return;
    }
    const existing = provenance
      ? getNoteDetailById(connection, collectionId, provenance.noteId)
      : null;
    if (provenance && (!existing || existing.note.trashedAt !== null)) {
      omitNote("Matched Note is unavailable or in Trash");
      return;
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
      return;
    }
    const matched = noteTypes.matchType(
      source,
      prepared.nativeEnhanced === true,
      existing?.noteType,
    );
    if (!matched.ok) {
      omitNote(matched.reason);
      return;
    }
    const { noteType, mapping } = matched;
    const content = mapAnkiNoteFields(prepared.note, noteType, mapping);
    if (!content) {
      omitNote("Note Type schema conflicts with the matched Note");
      return;
    }
    for (const issue of [...prepared.issues, ...content.issues])
      report.add("degradation", "Note", issue, String(sourceNote.id), guid);
    if (matched.sourceChanged)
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
      provenance ? parseFieldHashes(provenance.fieldHashesJson) : {},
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
    const observed =
      !merged.changed && provenance
        ? parseObservedCardGenerationKeys(provenance.observedCardGenerationKeysJson)
        : undefined;
    const creations: CreateCardInput[] = [];
    const newSpecs = generated.filter(
      ({ generationKey }) =>
        !currentByKey.has(generationKey) &&
        (!existing ||
          merged.changed ||
          (incomingByKey.has(generationKey) && !observed?.has(generationKey))),
    );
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
      return;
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
    matched.register();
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
    } else if (merged.changed || creations.length || tags.length !== existing.note.tags.length) {
      commands.push({
        type: "note.update",
        payload: {
          id: noteId,
          ...(merged.changed ? { fields: merged.fields, confirmOrphanCards: true } : {}),
          createCards: creations,
          tags,
        },
      });
      report.add(
        "update",
        "Note",
        merged.changed || tags.length !== existing.note.tags.length
          ? "Matched Note fields or Tags updated"
          : "Missing Sibling Cards imported",
        noteId,
        guid,
      );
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
    if (mode === "copies") return;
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
        current.trashedAt === null && hasSourceHome(sourceCard.id)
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

  return {
    reconcile,
    finish(sourceTypes: readonly AnkiNotetype[]) {
      if (replacing) noteTypes.registerUnusedTypes(sourceTypes);
      return {
        commands,
        typeBindings: noteTypes.typeBindings,
        noteBindings,
        cardBindings,
        scheduleBaselineCardIds,
        updatedNoteTypes,
        usesSourceStudyDay,
      };
    },
  };
}
