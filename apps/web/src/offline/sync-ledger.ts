import {
  type Card,
  type Collection,
  type CollectionReseed,
  type CollectionSnapshot,
  canonicalizeTagKey,
  createInitialSchedulingState,
  type DomainCommandReceipt,
  isOfflineEditableField,
  isSupportedPendingChange,
  isSupportedPendingNoteChange,
  type LocalTodayActivity,
  mergeOfflineNoteTags,
  type Note,
  normalizeSortField,
  OFFLINE_DECK_CHANGE_VERSION,
  OFFLINE_MEDIA_UPLOAD_VERSION,
  OFFLINE_NOTE_AUTHOR_VERSION,
  OFFLINE_NOTE_CHANGE_VERSION,
  OFFLINE_NOTE_EDIT_VERSION,
  OFFLINE_RATING_VERSION,
  OFFLINE_REVIEW_UNDO_VERSION,
  OFFLINE_STUDY_SETTINGS_VERSION,
  OFFLINE_TRASH_VERSION,
  type OfflineNoteChange,
  type OfflineTrashChange,
  type PendingMediaUpload,
  type PendingNoteChange,
  type PendingNoteEdit,
  RATING_LABELS,
  type StudyDay,
  type SupportedPendingChange,
  type SupportedPendingNoteChange,
  type TodayReviewActivity,
} from "@openstudy/domain";
import {
  buryCard,
  LEECH_TAG,
  matchOfflineCardState,
  type ScheduleReviewResult,
  summarizeDailyUsageByCard,
} from "@openstudy/scheduler";
import { projectDeckChange } from "./deck-hierarchy";
import { applyOfflineTrashChange, type OfflineTrashImpact } from "./offline-trash";
import { pendingVersionTraits } from "./pending-versions";
import {
  affectsLeechTag,
  captureUndoCard,
  type LocalUndoImpact,
  type ProjectedReviewEffect,
  restoreReviewEffect,
} from "./review-undo";
import { projectStudySettingsChange, studySettingsLabel } from "./study-settings";

export interface PendingChangeProblem {
  readonly kind: "conflict" | "held";
  readonly message: string;
  readonly revision?: number;
  readonly rejectedResolution?: boolean;
}

export interface OfflinePendingChange {
  /** Stable device-local dependency key, even if resolution issues a new operation ID. */
  readonly id: string;
  readonly edit: SupportedPendingChange;
  readonly localRating?: ScheduleReviewResult & { readonly noteId: string };
  readonly localUndo?: LocalUndoImpact;
  /** Rows an offline Trash change affected when saved; later changes to them depend on it. */
  readonly localTrash?: OfflineTrashImpact;
  readonly authoredAt?: number;
  /** Retained while a new operation attempts to resolve the conflict. */
  readonly original?: PendingNoteChange;
  readonly requires: readonly string[];
  readonly problem?: PendingChangeProblem;
  readonly releasesDependents: boolean;
}

export interface OfflineVerifiedChange {
  readonly id: string;
  readonly label: string;
  readonly receipt: DomainCommandReceipt;
  readonly releasesDependents: boolean;
  readonly previousHistory?: boolean;
  /** Today Summary inputs of a verified offline rating, so a later Undo can subtract it. */
  readonly review?: TodayReviewActivity;
  /** A verified upload's file, so it can be sent again if collected before its dependents. */
  readonly mediaUpload?: PendingMediaUpload["command"]["payload"];
}

export interface OfflineSyncLedger {
  readonly pending: readonly OfflinePendingChange[];
  readonly verified: readonly OfflineVerifiedChange[];
  readonly needsReseed?: boolean;
  readonly awaitingReviewReceipt?: true;
}

interface LegacyLedger {
  readonly pending?: { readonly edit: PendingNoteEdit; readonly held?: string };
  readonly verified?: DomainCommandReceipt;
  readonly needsReseed?: boolean;
}

export function readSyncLedger(
  saved: OfflineSyncLedger | LegacyLedger | undefined,
): OfflineSyncLedger {
  if (saved && Array.isArray(saved.pending) && Array.isArray(saved.verified)) {
    return saved as OfflineSyncLedger;
  }
  const old = saved as LegacyLedger | undefined;
  return {
    needsReseed: old?.needsReseed,
    pending: old?.pending
      ? [
          {
            id: old.pending.edit.operationId,
            edit: old.pending.edit,
            requires: [],
            releasesDependents: true,
            ...(old.pending.held ? { problem: { kind: "held", message: old.pending.held } } : {}),
          },
        ]
      : [],
    verified: old?.verified
      ? [
          {
            id: old.verified.operationId,
            label: "Edit Note field",
            receipt: old.verified,
            releasesDependents: true,
          },
        ]
      : [],
  };
}

export function pendingChangeLabel(edit: SupportedPendingChange): string {
  if (!isSupportedPendingChange(edit)) return "Unsupported Pending Change";
  switch (edit.version) {
    case OFFLINE_NOTE_EDIT_VERSION:
      return `Edit ${edit.command.payload.fieldName}`;
    case OFFLINE_NOTE_CHANGE_VERSION: {
      const { change } = edit.command.payload;
      switch (change.kind) {
        case "field":
          return `Edit ${change.fieldName}`;
        case "tags":
          return "Edit Tags";
        case "trash":
          return "Move Note to Trash";
        default: {
          const exhaustive: never = change;
          return exhaustive;
        }
      }
    }
    case OFFLINE_NOTE_AUTHOR_VERSION: {
      const labels = {
        create: "Create Note",
        update: "Edit Note and Cards",
        convert: "Change Note Type",
      } satisfies Record<typeof edit.command.payload.intent.kind, string>;
      return labels[edit.command.payload.intent.kind];
    }
    case OFFLINE_RATING_VERSION:
      return `Rate Card: ${RATING_LABELS[edit.command.payload.rating]}`;
    case OFFLINE_REVIEW_UNDO_VERSION:
      return "Undo Review";
    case OFFLINE_TRASH_VERSION: {
      const labels = {
        trash_card: "Move Card to Trash",
        trash_deck: "Move Deck to Trash",
        restore_note: "Restore Note",
        restore_card: "Restore Card",
        restore_deck: "Restore Deck",
      } satisfies Record<OfflineTrashChange["kind"], string>;
      return labels[edit.command.payload.change.kind];
    }
    case OFFLINE_DECK_CHANGE_VERSION: {
      const labels = {
        create: "Create Deck",
        rename: "Rename Deck",
        move: "Move Deck",
      } satisfies Record<typeof edit.command.payload.change.kind, string>;
      return labels[edit.command.payload.change.kind];
    }
    case OFFLINE_STUDY_SETTINGS_VERSION:
      return studySettingsLabel(edit.command.payload.change);
    case OFFLINE_MEDIA_UPLOAD_VERSION:
      return `Attach ${edit.command.payload.originalFilename}`;
    default: {
      const exhaustive: never = edit;
      return exhaustive;
    }
  }
}

export function dependencyReceipts(
  ledger: OfflineSyncLedger,
  pending: OfflinePendingChange,
): string[] | null {
  const operations: string[] = [];
  for (const id of pending.requires) {
    const confirmed = ledger.verified.find((entry) => entry.id === id && entry.releasesDependents);
    if (!confirmed) return null;
    operations.push(confirmed.receipt.operationId);
  }
  return operations;
}

function todayReview(rating: ScheduleReviewResult, cardId: string): TodayReviewActivity {
  const { studyDay, kind, rating: value, durationMs, cardStateBefore } = rating;
  return { cardId, studyDay, kind, rating: value, durationMs, cardStateBefore };
}

export function recordVerified(
  ledger: OfflineSyncLedger,
  receipt: DomainCommandReceipt,
): OfflineSyncLedger {
  const entry = ledger.pending.find(({ edit }) => edit.operationId === receipt.operationId);
  if (!entry) return ledger;
  const pending = ledger.pending.filter(({ id }) => id !== entry.id);
  const stillRequired = new Set(pending.flatMap(({ requires }) => requires));
  const { edit, localRating } = entry;
  const verified: OfflineVerifiedChange[] = [
    {
      id: entry.id,
      label: pendingChangeLabel(edit),
      receipt,
      releasesDependents: entry.releasesDependents,
      ...(edit.version === OFFLINE_RATING_VERSION && localRating
        ? { review: todayReview(localRating, edit.command.payload.cardId) }
        : {}),
      ...(edit.version === OFFLINE_MEDIA_UPLOAD_VERSION
        ? { mediaUpload: edit.command.payload }
        : {}),
    },
    ...ledger.verified,
  ].filter(({ id }, index) => index < 50 || stillRequired.has(id));
  return { ...ledger, pending, verified };
}

function editedField(edit: SupportedPendingNoteChange): string | undefined {
  switch (edit.version) {
    case OFFLINE_NOTE_EDIT_VERSION:
      return edit.command.payload.fieldName;
    case OFFLINE_NOTE_AUTHOR_VERSION:
      return undefined;
    case OFFLINE_NOTE_CHANGE_VERSION: {
      const { change } = edit.command.payload;
      switch (change.kind) {
        case "field":
          return change.fieldName;
        case "tags":
        case "trash":
          return undefined;
        default: {
          const exhaustive: never = change;
          return exhaustive;
        }
      }
    }
    default: {
      const exhaustive: never = edit;
      return exhaustive;
    }
  }
}

export const trashTargetLabel = {
  trash_card: "Card",
  trash_deck: "Deck",
  restore_note: "Note",
  restore_card: "Card",
  restore_deck: "Deck",
} as const satisfies Record<OfflineTrashChange["kind"], string>;

function trashTargetExists(snapshot: CollectionSnapshot, change: OfflineTrashChange): boolean {
  const rows = {
    Card: snapshot.cards,
    Deck: snapshot.decks,
    Note: snapshot.notes,
  }[trashTargetLabel[change.kind]];
  return rows.some(({ id }) => id === change.id);
}

const restoredHistoryMessage =
  "The Instance was restored from a backup, so it cannot confirm whether this change already ran or can be safely replayed. It remains on this device; make the change again if you still need it.";

/** Verify submitted changes against the new checkpoint; leave unsent same-epoch changes for upload validation. */
export function revalidateReseed(
  ledger: OfflineSyncLedger,
  { snapshot, sameInstanceHistory, verified, replayable }: CollectionReseed,
  requestedOperations: ReadonlySet<string>,
): OfflineSyncLedger {
  let updated = ledger;
  if (!sameInstanceHistory) {
    updated = {
      ...updated,
      verified: updated.verified.map((entry) => ({
        ...entry,
        previousHistory: true,
        releasesDependents: false,
      })),
    };
  }
  for (const receipt of verified) updated = recordVerified(updated, receipt);
  const safe = new Set(replayable);
  const notes = new Map(snapshot.notes.map((note) => [note.id, note]));
  const pending = updated.pending.map((entry): OfflinePendingChange => {
    const { edit } = entry;
    let message: string | undefined;
    if (!isSupportedPendingChange(edit) || edit.collectionId !== snapshot.collection.id) {
      message = "This Pending Change cannot be replayed by this version of OpenStudy.";
    } else if (
      edit.syncEpoch === snapshot.cursor.syncEpoch &&
      !requestedOperations.has(edit.operationId)
    ) {
      // A dependency-blocked edit may reference a Note or Card that isn't canonical yet.
      // Undo may also have been saved while recovery was in flight. Leave both for normal
      // upload validation: absence from the response is not a rejection of an unsent edit.
      return entry;
    } else {
      switch (edit.version) {
        case OFFLINE_TRASH_VERSION: {
          const { change } = edit.command.payload;
          if (!trashTargetExists(snapshot, change)) {
            // A purge is final, so this is a conflict to dismiss rather than work to retry.
            return {
              ...entry,
              problem: {
                kind: "conflict",
                revision: snapshot.cursor.revision,
                message: `This ${trashTargetLabel[change.kind]} was permanently deleted on the Instance.`,
              },
            };
          }
          break;
        }
        case OFFLINE_NOTE_EDIT_VERSION:
        case OFFLINE_NOTE_CHANGE_VERSION:
        case OFFLINE_NOTE_AUTHOR_VERSION: {
          const note = notes.get(edit.command.payload.id);
          const fieldName = editedField(edit);
          if (edit.version !== OFFLINE_NOTE_AUTHOR_VERSION && (!note || note.trashedAt !== null)) {
            message =
              "This Note is no longer available. Your Pending Change remains on this device.";
          } else if (
            note &&
            fieldName !== undefined &&
            editableNoteField(snapshot, note, fieldName) === undefined
          ) {
            message = "This Note field is no longer compatible with your Pending Change.";
          }
          break;
        }
        case OFFLINE_RATING_VERSION:
        case OFFLINE_REVIEW_UNDO_VERSION:
        case OFFLINE_DECK_CHANGE_VERSION:
        case OFFLINE_STUDY_SETTINGS_VERSION:
        case OFFLINE_MEDIA_UPLOAD_VERSION:
          break;
        default: {
          const exhaustive: never = edit;
          return exhaustive;
        }
      }
      const { syncEpoch } = snapshot.cursor;
      const current = edit.syncEpoch === syncEpoch;
      if (!message && safe.has(edit.operationId) && syncEpoch && !current && !sameInstanceHistory) {
        // After a restore the Instance checks this change against current values on upload,
        // so it replays in the restored history. Its command payload is unchanged.
        return { ...entry, edit: { ...edit, syncEpoch } };
      }
      if (!message && (!safe.has(edit.operationId) || !current)) {
        message = sameInstanceHistory
          ? pendingVersionTraits(edit).unverifiedMessage
          : restoredHistoryMessage;
      }
    }
    return message ? { ...entry, problem: { kind: "held", message } } : entry;
  });
  return { ...updated, pending, needsReseed: false, awaitingReviewReceipt: undefined };
}

export function editableNoteField(
  snapshot: CollectionSnapshot,
  note: Note,
  fieldName: string,
): string | undefined {
  const field = snapshot.noteTypes
    .find(({ id }) => id === note.noteTypeId)
    ?.fields.find(({ name }) => name === fieldName);
  return field && isOfflineEditableField(field.kind) && Object.hasOwn(note.fields, fieldName)
    ? note.fields[fieldName]
    : undefined;
}

/** A discarded/replaced dependency cannot keep its old result in the local view. */
export function projectableChanges(
  ledger: OfflineSyncLedger,
  cleanOnly = false,
): OfflinePendingChange[] {
  const satisfied = ledger.verified.filter(({ releasesDependents }) => releasesDependents);
  const available = new Set(satisfied.map(({ id }) => id));
  const clean = new Set(available);
  const projected: OfflinePendingChange[] = [];
  for (const entry of ledger.pending) {
    if (entry.problem?.kind === "held" || !entry.requires.every((id) => available.has(id)))
      continue;
    const { edit } = entry;
    if (!isSupportedPendingChange(edit)) continue;
    // Until receipt verification the overlay still uses the original, not the proposed resolution.
    const compatible =
      !entry.problem && !entry.original && entry.requires.every((id) => clean.has(id));
    if (cleanOnly && !compatible) continue;
    if (!compatible && pendingVersionTraits(edit).projectsOnlyWhenClean(edit)) continue;
    projected.push(entry);
    available.add(entry.id);
    if (compatible) clean.add(entry.id);
  }
  return projected;
}

export function projectPendingNote(note: Note, pending: readonly OfflinePendingChange[]): Note {
  let local = note;
  for (const entry of pending) {
    // Proposed resolutions live in Sync Hub until verified. New local work
    // must not depend on a rejected or still-unverified proposal.
    const edit = entry.original ?? entry.edit;
    if (
      local.trashedAt !== null ||
      !isSupportedPendingNoteChange(edit) ||
      edit.command.payload.id !== note.id
    )
      continue;
    if (edit.version === OFFLINE_NOTE_EDIT_VERSION) {
      const { fieldName, value } = edit.command.payload;
      local = { ...local, fields: { ...local.fields, [fieldName]: value } };
      continue;
    }
    if (edit.version === OFFLINE_NOTE_AUTHOR_VERSION) continue;
    const { change } = edit.command.payload;
    switch (change.kind) {
      case "field":
        local = { ...local, fields: { ...local.fields, [change.fieldName]: change.value } };
        break;
      case "tags":
        local = { ...local, tags: mergeOfflineNoteTags(local.tags, change) };
        break;
      case "trash":
        local = { ...local, trashedAt: 0 };
        break;
      default: {
        const exhaustive: never = change;
        return exhaustive;
      }
    }
  }
  return local;
}

export function projectPendingSnapshot(
  snapshot: CollectionSnapshot,
  ledger: OfflineSyncLedger,
): CollectionSnapshot {
  return projectPendingReplica(snapshot, ledger).snapshot;
}

export function projectPendingReplica(
  snapshot: CollectionSnapshot,
  ledger: OfflineSyncLedger,
  /** A function reads the locally changed Study Day settings. */
  studyDayAt?: StudyDay | ((collection: Collection) => StudyDay),
): {
  readonly snapshot: CollectionSnapshot;
  readonly skipped: ReadonlySet<string>;
  /** Reviews this device added to, or undid from, the snapshot's Today Stats baseline. */
  readonly todayActivity: LocalTodayActivity;
} {
  const pending = projectableChanges(ledger);
  const skipped = new Set<string>();
  if (!pending.length) return { snapshot, skipped, todayActivity: { added: [], undone: [] } };
  // Working copies of the row kinds an overlay case may change; the projected snapshot
  // is rebuilt from them.
  const notes = new Map(snapshot.notes.map((note) => [note.id, note]));
  const cards = new Map(snapshot.cards.map((card) => [card.id, card]));
  const decks = new Map(snapshot.decks.map((deck) => [deck.id, deck]));
  const deckPresets = new Map(snapshot.deckPresets.map((preset) => [preset.id, preset]));
  const mediaAssets = new Map(snapshot.mediaAssets.map((asset) => [asset.id, asset]));
  const settings = { collection: snapshot.collection, decks, deckPresets };
  const types = new Map(snapshot.noteTypes.map((type) => [type.id, type]));
  let position = snapshot.cards.reduce(
    (next, card) => Math.max(next, card.scheduling.newPosition + 1),
    0,
  );
  const predecessors = new Map(
    ledger.verified.flatMap(({ id, receipt, releasesDependents }) =>
      releasesDependents ? [[id, receipt] as const] : [],
    ),
  );
  const localReviews = new Map<
    string,
    ScheduleReviewResult & { readonly cardId: string; readonly undoneAt: null }
  >();
  const undoTargets = new Set(
    pending.flatMap(({ edit }) =>
      edit.version === OFFLINE_REVIEW_UNDO_VERSION ? [edit.command.payload.ratingOperationId] : [],
    ),
  );
  const localEffects = new Map<string, ProjectedReviewEffect>();
  const canonicalUndos: NonNullable<DomainCommandReceipt["reviewUndo"]>[] = [];
  const verifiedReviews = new Map(
    ledger.verified.flatMap(({ receipt, review }) =>
      review ? [[receipt.operationId, review] as const] : [],
    ),
  );
  const undoneReviews: TodayReviewActivity[] = [];
  for (const entry of pending) {
    if (entry.requires.some((id) => skipped.has(id))) {
      skipped.add(entry.id);
      continue;
    }
    const { edit, localRating } = entry;
    switch (edit.version) {
      case OFFLINE_RATING_VERSION: {
        const { cardId, before, dayLoad } = edit.command.payload;
        const card = cards.get(cardId);
        const note = card && notes.get(card.noteId);
        // A canonical pull may arrive before a receipt. Never overlay stale state or count twice.
        if (
          !localRating ||
          !card ||
          card.trashedAt !== null ||
          !note ||
          note.trashedAt !== null ||
          !matchOfflineCardState(
            card,
            before,
            entry.requires.flatMap((id) => predecessors.get(id) ?? []),
            dayLoad === undefined,
          )
        ) {
          skipped.add(entry.id);
          continue;
        }
        const rated = { ...card, scheduling: localRating.nextScheduling };
        const inverse = undoTargets.has(edit.operationId)
          ? [captureUndoCard(card, rated)]
          : undefined;
        cards.set(cardId, rated);
        const untilDay = localRating.buriedUntilDay;
        if (untilDay)
          for (const id of localRating.buriedSiblingIds) {
            const sibling = cards.get(id);
            if (
              sibling?.noteId === card.noteId &&
              sibling.trashedAt === null &&
              !sibling.scheduling.suspended &&
              (sibling.scheduling.buriedUntilDay ?? "") < untilDay
            ) {
              const buried = {
                ...sibling,
                scheduling: buryCard(sibling.scheduling, untilDay, "sibling"),
              };
              cards.set(id, buried);
              if (inverse) inverse.push(captureUndoCard(sibling, buried));
            }
          }
        const addedLeechTag =
          localRating.addedLeechTag &&
          !note.tags.some((tag) => canonicalizeTagKey(tag) === LEECH_TAG);
        if (addedLeechTag) {
          notes.set(note.id, {
            ...note,
            tags: mergeOfflineNoteTags(note.tags, { add: [LEECH_TAG], remove: [] }),
          });
        }
        if (inverse)
          localEffects.set(edit.operationId, { cards: inverse, noteId: note.id, addedLeechTag });
        localReviews.set(edit.operationId, { ...localRating, cardId, undoneAt: null });
        continue;
      }
      case OFFLINE_REVIEW_UNDO_VERSION: {
        const { ratingOperationId, reviewId } = edit.command.payload;
        const rating = entry.requires
          .flatMap((id) => predecessors.get(id) ?? [])
          .find(({ operationId }) => operationId === ratingOperationId);
        const confirmed = rating?.reviewUndo;
        const local = localEffects.get(ratingOperationId);
        if (local && restoreReviewEffect(cards, notes, local)) {
          localReviews.delete(ratingOperationId);
          localEffects.delete(ratingOperationId);
        } else if (
          confirmed?.reviewId === reviewId &&
          confirmed.syncEpoch === edit.syncEpoch &&
          restoreReviewEffect(cards, notes, confirmed, rating?.appliedAt)
        ) {
          canonicalUndos.push(confirmed);
          const review = verifiedReviews.get(ratingOperationId);
          if (review) undoneReviews.push(review);
        } else {
          skipped.add(entry.id);
        }
        continue;
      }
      case OFFLINE_NOTE_EDIT_VERSION:
      case OFFLINE_NOTE_CHANGE_VERSION: {
        const { id } = edit.command.payload;
        const note = notes.get(id);
        if (!note) continue;
        const local = projectPendingNote(note, [entry]);
        if (note.trashedAt === null && local.trashedAt !== null) {
          // Like `note.trash`: its active Cards move to Trash with it.
          const trashedAt = entry.authoredAt ?? local.trashedAt;
          notes.set(id, { ...local, trashedAt, updatedAt: trashedAt });
          for (const card of cards.values()) {
            if (card.noteId === id && card.trashedAt === null)
              cards.set(card.id, { ...card, trashedAt, trashReason: "note", updatedAt: trashedAt });
          }
        } else notes.set(id, local);
        continue;
      }
      case OFFLINE_TRASH_VERSION: {
        // A purged target is gone from the canonical rows: never recreate it locally.
        const rows = { notes, cards, decks };
        if (!applyOfflineTrashChange(rows, edit.command.payload.change, entry.authoredAt ?? 0))
          skipped.add(entry.id);
        continue;
      }
      case OFFLINE_DECK_CHANGE_VERSION:
        if (!projectDeckChange(decks, edit, entry.authoredAt ?? 0)) skipped.add(entry.id);
        continue;
      case OFFLINE_NOTE_AUTHOR_VERSION: {
        const { id } = edit.command.payload;
        const note = notes.get(id);
        const {
          fields,
          tags,
          noteTypeId,
          noteTypeUpdatedAt,
          cards: created,
          transitions,
          intent,
        } = edit.command.payload;
        const type = types.get(noteTypeId);
        const sourceId = intent.kind === "convert" ? intent.sourceNoteTypeId : noteTypeId;
        // The canonical delta can arrive before the receipt. Don't create another copy.
        if (
          note?.noteTypeId === noteTypeId &&
          note.trashedAt === null &&
          intent.kind !== "update" &&
          (intent.kind === "create" || sourceId !== note.noteTypeId) &&
          created.every((card) => cards.get(card.id)?.noteId === id)
        )
          continue;
        if (
          !type ||
          type.updatedAt !== noteTypeUpdatedAt ||
          (intent.kind === "create"
            ? note
            : !note || note.trashedAt !== null || note.noteTypeId !== sourceId) ||
          transitions.some((card) => cards.get(card.id)?.noteId !== id) ||
          created.some((card) => cards.has(card.id) && cards.get(card.id)?.noteId !== id)
        ) {
          skipped.add(entry.id);
          continue;
        }
        const sortField = type.fields.find((field) => field.isSortField) ?? type.fields[0];
        const now = entry.authoredAt ?? 0;
        const collectionId = snapshot.collection.id;
        notes.set(id, {
          id,
          collectionId,
          fields,
          tags: intent.kind === "convert" && note ? note.tags : tags,
          noteTypeId,
          sortFieldNormalized: normalizeSortField(sortField ? (fields[sortField.name] ?? "") : ""),
          trashedAt: null,
          createdAt: note?.createdAt ?? now,
          updatedAt: now,
        });
        for (const transition of transitions) {
          const card = cards.get(transition.id);
          if (!card || card.noteId !== id) continue;
          const { trashed, ...shape } = transition;
          cards.set(card.id, {
            ...card,
            ...shape,
            trashedAt: trashed ? (card.trashedAt ?? now) : null,
            updatedAt: now,
          });
        }
        for (const card of created) {
          if (cards.has(card.id)) continue;
          const row: Card = {
            ...card,
            collectionId,
            noteId: id,
            scheduling: createInitialSchedulingState(position++),
            trashedAt: null,
            trashReason: null,
            createdAt: now,
            updatedAt: now,
          };
          cards.set(card.id, row);
        }
        continue;
      }
      case OFFLINE_STUDY_SETTINGS_VERSION:
        if (
          !projectStudySettingsChange(settings, edit.command.payload.change, entry.authoredAt ?? 0)
        )
          skipped.add(entry.id);
        continue;
      case OFFLINE_MEDIA_UPLOAD_VERSION:
        // The bytes stay on this device until the Instance verifies the upload. Canonical Media
        // Asset rows (and Deck media preparation) start with that receipt and pull.
        continue;
      default: {
        const exhaustive: never = edit;
        return exhaustive;
      }
    }
  }
  const baseline = snapshot.studyUsage;
  let studyUsage = baseline;
  const studyDay = typeof studyDayAt === "function" ? studyDayAt(settings.collection) : studyDayAt;
  if (studyDay) {
    const usage = new Map(
      Object.entries(baseline?.studyDay === studyDay ? (baseline.byCardId ?? {}) : {}),
    );
    for (const undo of canonicalUndos) {
      if (undo.studyDay !== studyDay) continue;
      const current = usage.get(undo.cardId);
      if (!current) continue;
      usage.set(undo.cardId, {
        newCount: Math.max(0, current.newCount - undo.usage.newCount),
        reviewCount: Math.max(0, current.reviewCount - undo.usage.reviewCount),
      });
    }
    for (const [id, counts] of summarizeDailyUsageByCard([...localReviews.values()], studyDay)) {
      const current = usage.get(id);
      usage.set(id, {
        newCount: counts.newCount + (current?.newCount ?? 0),
        reviewCount: counts.reviewCount + (current?.reviewCount ?? 0),
      });
    }
    studyUsage = { studyDay, byCardId: Object.fromEntries(usage) };
  }
  return {
    snapshot: {
      ...snapshot,
      collection: settings.collection,
      notes: [...notes.values()],
      cards: [...cards.values()],
      decks: [...decks.values()],
      deckPresets: [...deckPresets.values()],
      mediaAssets: [...mediaAssets.values()],
      studyUsage,
    },
    skipped,
    todayActivity: {
      added: [...localReviews.values()].map((review) => todayReview(review, review.cardId)),
      undone: undoneReviews,
    },
  };
}

function tagKeys(change: Extract<OfflineNoteChange, { kind: "tags" }>): string[] {
  return [...change.add, ...change.remove].map(canonicalizeTagKey);
}

/** Only a change that read a previous device-local result depends on it. */
export function noteChangeDependencies(
  pending: readonly OfflinePendingChange[],
  noteId: string,
  change: OfflineNoteChange,
): string[] {
  const tagMembership = new Set(change.kind === "tags" ? tagKeys(change) : []);
  const dependencies = new Set<string>();
  for (const entry of pending) {
    const { id, edit } = entry;
    if (!isSupportedPendingNoteChange(edit)) {
      if (
        (affectsLeechTag(entry, noteId) &&
          (change.kind === "trash" || tagMembership.has(LEECH_TAG))) ||
        entry.localTrash?.noteIds.includes(noteId)
      ) {
        dependencies.add(id);
      }
      continue;
    }
    if (edit.command.payload.id !== noteId) continue;
    if (edit.version === OFFLINE_NOTE_AUTHOR_VERSION || change.kind === "trash")
      dependencies.add(id);
    else if (edit.version === OFFLINE_NOTE_EDIT_VERSION) {
      if (change.kind === "field" && edit.command.payload.fieldName === change.fieldName)
        dependencies.add(id);
    } else {
      const previous = edit.command.payload.change;
      if (
        change.kind === "field" &&
        previous.kind === "field" &&
        previous.fieldName === change.fieldName
      )
        dependencies.add(id);
      if (previous.kind === "tags" && tagKeys(previous).some((key) => tagMembership.has(key)))
        dependencies.add(id);
    }
  }
  return [...dependencies];
}
