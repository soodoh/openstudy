import { describe, expect, test } from "bun:test";
import {
  type CollectionSnapshot,
  isSupportedPendingChange,
  OFFLINE_DECK_CHANGE_VERSION,
  OFFLINE_MEDIA_UPLOAD_VERSION,
  OFFLINE_NOTE_AUTHOR_VERSION,
  OFFLINE_NOTE_CHANGE_VERSION,
  OFFLINE_NOTE_EDIT_VERSION,
  OFFLINE_RATING_VERSION,
  OFFLINE_REVIEW_UNDO_VERSION,
  OFFLINE_STUDY_SETTINGS_VERSION,
  OFFLINE_TRASH_VERSION,
  type PendingRating,
  type PendingVersion,
  type SupportedPendingChange,
} from "@openstudy/domain";
import legacyRating from "../server/fixtures/pending-rating-v4-legacy.json";
import {
  card,
  checkpoint,
  fixtureSnapshot,
  note,
  PENDING_FIXTURES,
  pendingFixtures,
  receiptFor,
} from "./pending-fixtures";
import { projectPendingReplica } from "./pending-overlay";
import { uploadPayload } from "./pending-upload";
import {
  type OfflinePendingChange,
  type OfflineSyncLedger,
  pendingChangeLabel,
  readSyncLedger,
  recordVerified,
} from "./sync-ledger";

// The contract every Pending Change kind meets, run over one fixture per version.

/** Persisted on verified entries and asserted by E2E specs: byte-identical across releases. */
const LABELS = {
  [OFFLINE_NOTE_EDIT_VERSION]: "Edit Back",
  [OFFLINE_NOTE_CHANGE_VERSION]: "Edit Back",
  [OFFLINE_NOTE_AUTHOR_VERSION]: "Edit Note and Cards",
  [OFFLINE_RATING_VERSION]: "Rate Card: Good",
  [OFFLINE_REVIEW_UNDO_VERSION]: "Undo Review",
  [OFFLINE_TRASH_VERSION]: "Move Card to Trash",
  [OFFLINE_DECK_CHANGE_VERSION]: "Rename Deck",
  [OFFLINE_STUDY_SETTINGS_VERSION]: "Change Study Day settings",
  [OFFLINE_MEDIA_UPLOAD_VERSION]: "Attach diagram.png",
} satisfies Record<PendingVersion, string>;

/** Versions whose upload carries no `dependsOn` (V1 envelope, Undo, uploads). */
const SENDS_DEPENDENCIES = {
  [OFFLINE_NOTE_EDIT_VERSION]: false,
  [OFFLINE_NOTE_CHANGE_VERSION]: true,
  [OFFLINE_NOTE_AUTHOR_VERSION]: true,
  [OFFLINE_RATING_VERSION]: true,
  [OFFLINE_REVIEW_UNDO_VERSION]: false,
  [OFFLINE_TRASH_VERSION]: true,
  [OFFLINE_DECK_CHANGE_VERSION]: true,
  [OFFLINE_STUDY_SETTINGS_VERSION]: true,
  [OFFLINE_MEDIA_UPLOAD_VERSION]: false,
} satisfies Record<PendingVersion, boolean>;

/** What each kind shows once projected over the fixture replica. */
const SHOWS = {
  [OFFLINE_NOTE_EDIT_VERSION]: (local) => noteOf(local)?.fields.Back === "Legacy answer",
  [OFFLINE_NOTE_CHANGE_VERSION]: (local) => noteOf(local)?.fields.Back === "Mine",
  [OFFLINE_NOTE_AUTHOR_VERSION]: (local) => noteOf(local)?.tags.includes("authored") === true,
  [OFFLINE_RATING_VERSION]: (local) => cardOf(local)?.scheduling.reps === 1,
  // The rating it requires is shown and then undone.
  [OFFLINE_REVIEW_UNDO_VERSION]: (local) => cardOf(local)?.scheduling.reps === 0,
  [OFFLINE_TRASH_VERSION]: (local) => cardOf(local)?.trashedAt === 5,
  [OFFLINE_DECK_CHANGE_VERSION]: (local) =>
    local.decks.find(({ id }) => id === "other")?.name === "Renamed",
  [OFFLINE_STUDY_SETTINGS_VERSION]: (local) => local.collection.dayRolloverHour === 5,
  // The bytes stay on the device until the upload is verified.
  [OFFLINE_MEDIA_UPLOAD_VERSION]: (local) => local.mediaAssets.length === 0,
} satisfies Record<PendingVersion, (local: CollectionSnapshot) => boolean>;

/** A replica in which the kind's target is gone, or undefined when the kind never skips. */
const GONE: Record<PendingVersion, CollectionSnapshot | undefined> = {
  // A missing Note leaves nothing to apply, but dependents still show.
  [OFFLINE_NOTE_EDIT_VERSION]: undefined,
  [OFFLINE_NOTE_CHANGE_VERSION]: undefined,
  [OFFLINE_NOTE_AUTHOR_VERSION]: {
    ...fixtureSnapshot,
    noteTypes: fixtureSnapshot.noteTypes.map((type) => ({ ...type, updatedAt: 2 })),
  },
  [OFFLINE_RATING_VERSION]: {
    ...fixtureSnapshot,
    cards: [{ ...card, trashedAt: 3 }],
  },
  [OFFLINE_REVIEW_UNDO_VERSION]: { ...fixtureSnapshot, cards: [{ ...card, trashedAt: 3 }] },
  [OFFLINE_TRASH_VERSION]: { ...fixtureSnapshot, cards: [] },
  [OFFLINE_DECK_CHANGE_VERSION]: {
    ...fixtureSnapshot,
    decks: fixtureSnapshot.decks.filter(({ id }) => id !== "other"),
  },
  [OFFLINE_STUDY_SETTINGS_VERSION]: undefined,
  [OFFLINE_MEDIA_UPLOAD_VERSION]: undefined,
};

function noteOf(local: CollectionSnapshot) {
  return local.notes.find(({ id }) => id === note.id);
}

function cardOf(local: CollectionSnapshot) {
  return local.cards.find(({ id }) => id === card.id);
}

/** The fixture with the fixtures it requires saved before it. */
function ledgerWith(
  entry: OfflinePendingChange,
  ...after: OfflinePendingChange[]
): OfflineSyncLedger {
  const before = Object.values(PENDING_FIXTURES).filter(({ id }) => entry.requires.includes(id));
  return { pending: [...before, entry, ...after], verified: [] };
}

function verifiedPrerequisites(entry: OfflinePendingChange, operationIds: readonly string[]) {
  return {
    pending: [entry],
    verified: entry.requires.map((id, index) => ({
      id,
      label: "Prerequisite",
      receipt: receiptFor(entry.edit, { operationId: operationIds[index] ?? id }),
      releasesDependents: true,
    })),
  };
}

describe.each(pendingFixtures)("Pending Change kind %p", (version, entry) => {
  test("save: the saved command is supported", () => {
    expect(isSupportedPendingChange(entry.edit)).toBe(true);
  });

  test("label", () => {
    expect(pendingChangeLabel(entry.edit)).toBe(LABELS[version]);
  });

  test("upload: verified prerequisites change only `dependsOn`", () => {
    const withPrerequisite = { ...entry, requires: [...entry.requires, "earlier"] };
    const operationIds = withPrerequisite.requires.map((id) => `${id}-receipt`);
    const payload = uploadPayload(
      verifiedPrerequisites(withPrerequisite, operationIds),
      withPrerequisite,
    );
    expect(isSupportedPendingChange(payload)).toBe(true);
    if (!SENDS_DEPENDENCIES[version]) {
      expect(payload).toBe(entry.edit);
      return;
    }
    const { command } = entry.edit as Extract<
      SupportedPendingChange,
      { command: { payload: { dependsOn: readonly string[] } } }
    >;
    expect(payload).toEqual({
      ...entry.edit,
      command: { ...command, payload: { ...command.payload, dependsOn: operationIds } },
    } as SupportedPendingChange);
  });

  test("project: applied over the replica", () => {
    const projected = projectPendingReplica(fixtureSnapshot, ledgerWith(entry));
    expect([...projected.skipped]).toEqual([]);
    expect(SHOWS[version](projected.snapshot)).toBe(true);
  });

  test("project: skipped with its dependents when its target is gone", () => {
    const dependent = { ...PENDING_FIXTURES[OFFLINE_MEDIA_UPLOAD_VERSION], requires: [entry.id] };
    const gone = GONE[version];
    const projected = projectPendingReplica(gone ?? fixtureSnapshot, ledgerWith(entry, dependent));
    expect(projected.skipped.has(entry.id)).toBe(gone !== undefined);
    expect(projected.skipped.has(dependent.id)).toBe(gone !== undefined);
  });

  test("receipt: the verified entry keeps the label and the kind's extras", () => {
    const receipt = receiptFor(entry.edit);
    const ledger = recordVerified({ pending: [entry], verified: [] }, receipt);
    expect(ledger.pending).toEqual([]);
    const extras =
      entry.edit.version === OFFLINE_RATING_VERSION && entry.localRating
        ? {
            review: {
              cardId: entry.edit.command.payload.cardId,
              studyDay: entry.localRating.studyDay,
              kind: entry.localRating.kind,
              rating: entry.localRating.rating,
              durationMs: entry.localRating.durationMs,
              cardStateBefore: entry.localRating.cardStateBefore,
            },
          }
        : entry.edit.version === OFFLINE_MEDIA_UPLOAD_VERSION
          ? { mediaUpload: entry.edit.command.payload }
          : {};
    expect(ledger.verified).toEqual([
      {
        id: entry.id,
        label: LABELS[version],
        receipt,
        releasesDependents: true,
        ...extras,
      },
    ]);
  });
});

describe("legacy saved shapes", () => {
  const rating = JSON.parse(
    JSON.stringify(legacyRating)
      .replaceAll("<collection-id>", "collection")
      .replaceAll("<sync-epoch>", "epoch")
      .replaceAll(/<[a-z-]+>/g, "legacy"),
  ) as PendingRating;

  test("a V4 rating saved before day loads labels and uploads unchanged but for dependencies", () => {
    expect(isSupportedPendingChange(rating)).toBe(true);
    expect(pendingChangeLabel(rating)).toBe("Rate Card: Again");
    const entry: OfflinePendingChange = {
      id: rating.operationId,
      edit: rating,
      requires: [],
      releasesDependents: true,
    };
    expect(uploadPayload({ pending: [entry], verified: [] }, entry)).toEqual(rating);
    // A rating verified without its device result keeps no Today Summary inputs.
    expect(
      recordVerified({ pending: [entry], verified: [] }, receiptFor(rating)).verified[0],
    ).not.toHaveProperty("review");
  });

  test("a legacy single-entry ledger reads as one V1 change", () => {
    const edit = PENDING_FIXTURES[OFFLINE_NOTE_EDIT_VERSION].edit;
    const ledger = readSyncLedger({
      pending: { edit, held: "Held before upgrade." },
      verified: receiptFor({ ...edit, ...checkpoint("earlier") }),
    } as never);
    expect(ledger.pending).toEqual([
      {
        id: edit.operationId,
        edit,
        requires: [],
        releasesDependents: true,
        problem: { kind: "held", message: "Held before upgrade." },
      },
    ]);
    expect(ledger.verified.map(({ label }) => label)).toEqual(["Edit Note field"]);
    expect(pendingChangeLabel(edit)).toBe("Edit Back");
    expect(uploadPayload(ledger, ledger.pending[0] as OfflinePendingChange)).toBe(edit);
  });

  test("an unsupported saved command has a fixed label and no upload", () => {
    const edit = { ...PENDING_FIXTURES[OFFLINE_TRASH_VERSION].edit, version: 99 } as never;
    expect(pendingChangeLabel(edit)).toBe("Unsupported Pending Change");
    const entry: OfflinePendingChange = { id: "x", edit, requires: [], releasesDependents: true };
    expect(uploadPayload({ pending: [entry], verified: [] }, entry)).toBeNull();
  });
});
