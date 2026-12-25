import {
  canonicalizeTagKey,
  DEFAULT_TIMEZONE_AUTOMATIC,
  type OfflineNoteChange,
  type OfflineTrashChange,
} from "@openstudy/domain";
import {
  buildScheduleContextForCard,
  decideAutomaticTimezoneChange,
  offlineCardPrecondition,
  offlineStudyRules,
  planOfflineRating,
} from "@openstudy/scheduler";
import { createOperationId } from "../lib/operation-id";
import { type OfflineDeckInput, planOfflineDeckChange } from "./deck-hierarchy";
import { type LocalMediaAsset, noteMediaAssetIds, planMediaUploads } from "./local-media-assets";
import {
  type OfflineAuthorInput,
  type OfflineConversionInput,
  prepareOfflineNoteAuthoring,
  prepareOfflineNoteConversion,
} from "./note-authoring";
import { applyOfflineTrashChange } from "./offline-trash";
import {
  automaticTimezoneReads,
  deckPlacementReads,
  deckReads,
  entriesRead,
  mediaAssetReads,
  namedRead,
  noteChangeReads,
  noteEditorRead,
  ratingReads,
  studySettingsReads,
  trashReads,
} from "./pending-dependencies";
import { buildDeckChange } from "./pending-kinds/deck-change";
import { editableNoteField } from "./pending-kinds/note";
import { buildNoteAuthoring } from "./pending-kinds/note-author";
import { buildNoteChange } from "./pending-kinds/note-change";
import { buildRating } from "./pending-kinds/rating";
import { buildStudySettingsChange } from "./pending-kinds/settings";
import { buildTrashChange } from "./pending-kinds/trash";
import { buildReviewUndo } from "./pending-kinds/undo";
import { projectPendingReplica, projectPendingSnapshot } from "./pending-overlay";
import type { PendingPlan, PendingPlanner, PlanningView } from "./pending-queue";
import type { OfflineReplicaCheckpoint } from "./replica-access";
import { latestOfflineReview } from "./review-undo";
import { type OfflineStudySettingsIntent, planOfflineStudySettings } from "./study-settings";
import {
  type OfflineRatingInput,
  ratingContext,
  readOfflineStudy,
  studyCardCheckpoint,
} from "./study-state";
import {
  dependencyReceipts,
  type OfflineSyncLedger,
  type PlannedChange,
  projectableChanges,
} from "./sync-ledger";

// Each planner is one User intent's rules, moved unchanged from its former save function. The
// queue (`pending-queue.ts`) owns the gates, records, storage, notification and sync.

const stale = { status: "stale" } as const;
const unavailable = { status: "unavailable" } as const;

function planned<R>(changes: readonly PlannedChange[], result: R): PendingPlan<R> {
  return { status: "planned", changes, result };
}

const local = ({ snapshot, sync }: PlanningView) => projectPendingSnapshot(snapshot, sync);

/** A V2 Note field, Tag, or move-to-Trash change, checked against what the editor showed. */
export function planNoteChange(noteId: string, change: OfflineNoteChange): PendingPlanner<void> {
  return {
    plan(view) {
      const { snapshot } = view;
      const note = local(view).notes.find(({ id }) => id === noteId);
      if (!note || note.trashedAt !== null) return stale;
      if (
        change.kind === "field" &&
        editableNoteField(snapshot, note, change.fieldName) !== change.before
      )
        return stale;
      if (change.kind === "tags") {
        const current = new Set(note.tags.map(canonicalizeTagKey));
        if (
          change.remove.some((tag) => !current.has(canonicalizeTagKey(tag))) ||
          change.add.some((tag) => current.has(canonicalizeTagKey(tag)))
        )
          return stale;
      }
      const edit = buildNoteChange(snapshot.cursor, noteId, change, false);
      if (!edit) return unavailable;
      const deps = view.dependencies(noteChangeReads(noteId, change));
      if (deps.status !== "ok") return deps;
      return planned([{ edit, requires: deps.requires }], undefined);
    },
  };
}

/** A Deck Preset or study-settings change; nothing to save when it changes nothing. */
export function planStudySettings(
  intent: OfflineStudySettingsIntent,
): PendingPlanner<{ readonly presetId?: string }> {
  return {
    plan(view) {
      const shown = local(view);
      const change = planOfflineStudySettings(shown, intent, () => createOperationId() ?? "");
      if (!change) return planned([], {});
      const deps = view.dependencies(studySettingsReads(change, shown));
      if (deps.status !== "ok") return deps;
      const edit = buildStudySettingsChange(view.snapshot.cursor, change);
      if (!edit) return unavailable;
      return planned(
        [{ edit, requires: deps.requires }],
        change.kind === "deck_preset_create" ? { presetId: change.presetId } : {},
      );
    },
  };
}

/**
 * Automatic device time zone update, queued through the existing study-settings change only when
 * Automatic is enabled and the Study Day would not move backwards (ADR-0015).
 */
export function planAutomaticTimezone(
  deviceTimezone: string | null | undefined,
): PendingPlanner<{ readonly updatedTimezone?: string }> {
  return {
    plan(view) {
      const shown = local(view);
      const { collection } = shown;
      if ((collection.timezoneAutomatic ?? DEFAULT_TIMEZONE_AUTOMATIC) === false) {
        return planned([], {});
      }
      const decision = decideAutomaticTimezoneChange(view.now, collection, deviceTimezone);
      if (decision.status !== "apply") return planned([], {});
      const change = planOfflineStudySettings(
        shown,
        {
          kind: "collection_preferences",
          after: {
            timezone: decision.timezone,
            timezoneAutomatic: true,
            dayRolloverHour: collection.dayRolloverHour,
          },
          automatic: true,
        },
        () => createOperationId() ?? "",
      );
      if (!change) return planned([], {});
      const deps = view.dependencies(automaticTimezoneReads());
      if (deps.status !== "ok") return deps;
      const edit = buildStudySettingsChange(view.snapshot.cursor, change);
      if (!edit) return unavailable;
      return planned([{ edit, requires: deps.requires }], { updatedTimezone: decision.timezone });
    },
  };
}

/**
 * Related Trash changes (for example a multi-item restore), saved together in order. Each depends
 * on earlier local changes to the rows it affects; one that would do nothing makes all stale.
 */
export function planTrashChanges(changes: readonly OfflineTrashChange[]): PendingPlanner<void> {
  return {
    plan(view) {
      if (!changes.length) return unavailable;
      const { snapshot } = view;
      const saved: PlannedChange[] = [];
      for (const change of changes) {
        const ledger = view.withChanges(saved);
        const shown = projectPendingReplica(snapshot, ledger).snapshot;
        const rows = {
          notes: new Map(shown.notes.map((note) => [note.id, note])),
          cards: new Map(shown.cards.map((card) => [card.id, card])),
          decks: new Map(shown.decks.map((deck) => [deck.id, deck])),
        };
        const impact = applyOfflineTrashChange(rows, change, view.now);
        // The local view no longer matches what the User chose, or the change would do nothing.
        if (!impact || !(impact.deckIds.length || impact.noteIds.length || impact.cardIds.length))
          return stale;
        // Each change also reads the earlier ones saved with it.
        const deps = view.dependencies(trashReads(impact), { after: saved });
        if (deps.status !== "ok") return deps;
        const edit = buildTrashChange(snapshot.cursor, change);
        if (!edit) return unavailable;
        saved.push({ edit, requires: deps.requires, localTrash: impact });
      }
      return planned(saved, undefined);
    },
  };
}

/** A whole Deck create, rename, or move; its upload is also its local overlay. */
export function planDeckChange(input: OfflineDeckInput): PendingPlanner<void> {
  return {
    plan(view) {
      const plan = planOfflineDeckChange(local(view), input);
      if (plan.status !== "planned") return plan;
      const deps = view.dependencies(deckReads(plan.id, plan.change));
      if (deps.status !== "ok") return deps;
      const edit = buildDeckChange(view.snapshot.cursor, plan.id, plan.change);
      if (!edit) return unavailable;
      return planned([{ edit, requires: deps.requires }], undefined);
    },
  };
}

/** A rating of the Card Offline Study showed, with its local scheduling, burial and leech effects. */
export function planRating(input: OfflineRatingInput): PendingPlanner<void> {
  return {
    plan(view) {
      const { snapshot, sync } = view;
      if (!snapshot.studyUsage?.byCardId) return unavailable;
      const study = readOfflineStudy(
        view,
        input.deckId,
        input.reviewedAt,
        input.studyEarly,
        input.sessionSkippedCardIds,
      );
      if (!study?.studyCard || studyCardCheckpoint(study.studyCard) !== input.studyCardCheckpoint)
        return stale;
      const { card, note } = study.studyCard;
      const source = ratingContext(study);
      const context = buildScheduleContextForCard(source, card, input.reviewedAt);
      const siblings = source.cards.filter((sibling) => sibling.noteId === note.id);
      const { scheduled: localRating, dayLoad } = planOfflineRating({
        card,
        rating: input.rating,
        durationMs: input.durationMs,
        context,
        siblings,
        noteTags: note.tags,
      });
      const deps = view.dependencies(
        ratingReads({
          ledger: sync,
          card,
          siblings,
          canonical: snapshot,
          scheduled: localRating,
          context,
          decks: source.decks,
          targetDeckId: input.deckId,
        }),
        { skipped: study.skipped },
      );
      if (deps.status !== "ok") return deps;
      const reviewId = createOperationId();
      const edit =
        reviewId &&
        buildRating(snapshot.cursor, {
          id: reviewId,
          cardId: card.id,
          targetDeckId: input.deckId,
          reviewedAt: input.reviewedAt,
          studyDay: localRating.studyDay,
          rating: input.rating,
          durationMs: localRating.durationMs,
          studyEarly: input.studyEarly,
          before: offlineCardPrecondition(card),
          rules: offlineStudyRules(source, card, input.deckId, context),
          buriedSiblingIds: localRating.buriedSiblingIds,
          dayLoad,
          dependsOn: [],
        });
      if (!edit) return unavailable;
      const localRatingWithNote = { ...localRating, noteId: note.id };
      return planned(
        [{ edit, requires: deps.requires, localRating: localRatingWithNote }],
        undefined,
      );
    },
  };
}

/**
 * Undo of the last offline rating in a Deck. When the rating no longer shows locally, the Undo is
 * saved with a conflict for Sync Hub instead (`"conflict"`). Writable during receipt recovery.
 */
export function planReviewUndo(
  deckId: string,
  reviewId: string,
): PendingPlanner<"queued" | "conflict"> {
  return {
    duringReceiptRecovery: true,
    plan(view) {
      const { snapshot, sync } = view;
      const target = latestOfflineReview(snapshot, sync, deckId);
      if (!target || target.reviewId !== reviewId) return unavailable;
      const edit = buildReviewUndo(snapshot.cursor, {
        reviewId,
        ratingOperationId: target.operationId,
      });
      if (!edit) return unavailable;
      const { operationId } = edit;
      const deps = view.dependencies([namedRead([target.id])]);
      if (deps.status !== "ok") return deps;
      const change: PlannedChange = { edit, requires: deps.requires, localUndo: target.impact };
      const next = view.withChanges([change]);
      // With an unverified rating, the Instance may already have applied it. Keep
      // Undo queued rather than mistaking a missing receipt for incompatible work.
      if (
        dependencyReceipts(sync, { ...change, id: operationId, releasesDependents: true }) !==
          null &&
        (!projectableChanges(next, true).some(({ id }) => id === operationId) ||
          projectPendingReplica(snapshot, next).skipped.has(operationId))
      ) {
        const problem = {
          kind: "conflict",
          revision: snapshot.cursor.revision,
          message: "This Review or its coupled effects no longer match the saved state for Undo.",
        } as const;
        return planned([{ ...change, problem }], "conflict");
      }
      // The inverse and its upload are one durable overlay, including across a reload.
      return planned([change], "queued");
    },
  };
}

export type NotePendingKeys = ReturnType<typeof noteEditorPendingKeys>;

/** Detect changes in another tab even when the canonical cursor hasn't moved. */
export function noteEditorPendingKeys(sync: OfflineSyncLedger, noteId: string) {
  const key = (mode: "convert" | "edit") =>
    JSON.stringify(
      entriesRead(sync, noteEditorRead(noteId, mode, "pending")).map(({ edit, problem }) => [
        edit.operationId,
        problem?.kind,
      ]),
    );
  return { edit: key("edit"), convert: key("convert") };
}

export interface OfflineNoteEditorCheckpoint extends OfflineReplicaCheckpoint {
  readonly notePendingKeys?: NotePendingKeys;
}

type PreparedAuthoring = NonNullable<
  ReturnType<typeof prepareOfflineNoteAuthoring> | ReturnType<typeof prepareOfflineNoteConversion>
>;

export type NoteAuthoringResult =
  | { readonly status: "saved"; readonly noteId: string; readonly cardCount: number }
  | Extract<PreparedAuthoring, { status: "orphan_confirmation_required" }>;

/**
 * A Note created, edited with its Cards, or converted to another Note Type, with an upload per
 * Media Asset attached in the editor. Orphan confirmation saves nothing.
 */
export function planNoteAuthoring(
  input: OfflineAuthorInput | OfflineConversionInput,
  localAssets: ReadonlyMap<string, LocalMediaAsset> = new Map(),
  notePendingKeys?: NotePendingKeys,
): PendingPlanner<NoteAuthoringResult> {
  return {
    plan(view) {
      const { snapshot, sync } = view;
      const mode = "targetNoteTypeId" in input ? "convert" : "edit";
      if (
        input.noteId &&
        noteEditorPendingKeys(sync, input.noteId)[mode] !== notePendingKeys?.[mode]
      )
        return stale;
      // A Note whose earlier local change is not clean is refused before anything is planned.
      const base = view.dependencies([noteEditorRead(input.noteId, mode)]);
      if (base.status !== "ok") return base;
      const shown = local(view);
      const prepared =
        "targetNoteTypeId" in input
          ? prepareOfflineNoteConversion(shown, input)
          : prepareOfflineNoteAuthoring(shown, input);
      if (!prepared) return unavailable;
      if (prepared.status === "invalid") return prepared;
      if (prepared.status === "orphan_confirmation_required") return planned([], prepared);
      const { payload, cardCount } = prepared;
      const edit = buildNoteAuthoring(snapshot.cursor, payload);
      const media = planMediaUploads(
        snapshot,
        sync,
        payload,
        localAssets,
        noteMediaAssetIds(shown, input.noteId),
      );
      if (!edit || !media) return unavailable;
      const { cards, transitions, intent } = edit.command.payload;
      const placedIn = [...cards, ...transitions].map(({ deckId }) => deckId);
      if (intent.kind !== "convert") placedIn.push(intent.deckId);
      // What the editor showed, the Decks it places Cards in, and the uploads its fields show.
      const deps = view.dependencies(
        [
          noteEditorRead(input.noteId, mode),
          ...deckPlacementReads(placedIn),
          ...mediaAssetReads(media.assetIds),
        ],
        { after: media.changes },
      );
      if (deps.status !== "ok") return deps;
      // The attached bytes, their uploads, and the Note change that references them commit
      // together. If storage refuses any part, nothing is queued and the editor stays unsaved.
      return {
        status: "planned",
        changes: [...media.changes, { edit, requires: deps.requires }],
        bytes: media.bytes,
        result: { status: "saved", noteId: edit.command.payload.id, cardCount },
      };
    },
  };
}
