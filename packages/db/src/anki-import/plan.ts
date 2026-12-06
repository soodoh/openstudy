import {
  type AnkiCard,
  type AnkiImportMode,
  type AnkiImportReport,
  listAnkiImportArchiveFindings,
  resolveAnkiCardHomeDeck,
  resolveAnkiScheduleClock,
  type StagedAnkiArchive,
  verifyAnkiSourceStudyDay,
} from "@openstudy/anki-interop";
import type { DomainCommand, StudyDay } from "@openstudy/domain";
import type { StudyDayContext } from "@openstudy/scheduler";
import type { OpenStudyDatabase } from "../client";
import { planImportDecks } from "./decks";
import { planImportFilteredDecks } from "./filtered-decks";
import { type AnkiImportMediaPlan, planAnkiImportMedia } from "./media";
import type { PlannedAnkiNoteTypeBinding } from "./note-types";
import { planImportPresets } from "./presets";
import {
  createAnkiNoteReconciler,
  type PlannedAnkiCardBinding,
  type PlannedAnkiNoteBinding,
} from "./reconcile-notes";
import { createImportReport } from "./report";
import {
  createAnkiReviewPlanner,
  type PlannedAnkiReview,
  type PlannedAnkiReviewAlias,
  type PlannedDetachedImportCardIdentity,
} from "./reviews";
import { projectAnkiScheduling } from "./scheduling";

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
  readonly reviewAliases: readonly PlannedAnkiReviewAlias[];
  readonly detachedImportCardIdentities?: readonly PlannedDetachedImportCardIdentity[];
  readonly scheduleBaselineCardIds: readonly string[];
  readonly deckBindings: ReturnType<typeof planImportDecks>["bindings"];
  readonly presetBindings: ReturnType<typeof planImportPresets>["bindings"];
  readonly typeBindings: readonly PlannedAnkiNoteTypeBinding[];
  readonly noteBindings: readonly PlannedAnkiNoteBinding[];
  readonly cardBindings: readonly PlannedAnkiCardBinding[];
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
    stagedArchive,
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
  const filteredDeckCommands = planImportFilteredDecks(
    connection,
    collectionId,
    archive.decks,
    report,
    replacing,
  );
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
  const reconciler = createAnkiNoteReconciler({
    connection,
    collectionId,
    now,
    mode,
    overwriteScheduling,
    media,
    report,
    history,
    deckIds: plannedDecks.ids,
    homeDeckIds,
    hasSourceHome: (id) => sourceHomeIds.has(id),
    projectSchedule,
  });
  for (const note of archive.notes) {
    reconciler.reconcile(
      note,
      sourceTypes.get(note.notetypeId),
      sourceCards.get(note.id) ?? [],
      guidCounts.get(note.guid) !== 1,
    );
  }
  const reconciled = reconciler.finish(archive.notetypes);
  const commands = [
    ...presets.commands,
    ...plannedDecks.commands,
    ...filteredDeckCommands,
    ...reconciled.commands,
  ];
  const plannedMedia = media.finish(commands, reconciled.updatedNoteTypes);
  return {
    ...history.finish(),
    commands,
    media: plannedMedia,
    sourceStudyDayEndsAt:
      plannedDecks.carriesTransientLimits || reconciled.usesSourceStudyDay
        ? scheduleClock?.endsAt
        : undefined,
    scheduleBaselineCardIds: reconciled.scheduleBaselineCardIds,
    report: {
      packageVersion: archive.packageVersion,
      mode,
      overwriteScheduling,
      entries: report.entries(),
    },
    deckBindings: plannedDecks.bindings,
    presetBindings: presets.bindings,
    typeBindings: reconciled.typeBindings,
    noteBindings: reconciled.noteBindings,
    cardBindings: reconciled.cardBindings,
  };
}
