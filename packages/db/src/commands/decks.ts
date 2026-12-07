import { type DeckOverrides, normalizeDeckSegment, wouldCreateDeckCycle } from "@openstudy/domain";
import { and, eq, gte, inArray, isNotNull, isNull } from "drizzle-orm";
import { computeStudyDay } from "../deck-counts";
import { parseJsonSafe } from "../row-mappers";
import { cards, collections, deckPresets, decks, notes } from "../schema";
import { CommandExecutionError, type CommandHandlerMap, collectDeckSubtreeIds } from "./shared";

function mergeDeckOverrides(existing: DeckOverrides, patch: DeckOverrides): DeckOverrides {
  const legacyDated = patch.dailyLimits;
  if (
    legacyDated?.studyDay != null &&
    patch.todayDailyLimits === undefined &&
    (existing.todayDailyLimits != null ||
      (existing.dailyLimits != null && existing.dailyLimits.studyDay == null))
  ) {
    // Legacy date-bearing writes must not replace permanent limits or lose to an existing dated layer.
    const { dailyLimits: _dailyLimits, ...other } = patch;
    patch = { ...other, todayDailyLimits: { ...legacyDated, studyDay: legacyDated.studyDay } };
  }
  const merged: {
    dailyLimits?: DeckOverrides["dailyLimits"];
    todayDailyLimits?: DeckOverrides["todayDailyLimits"];
    desiredRetention?: DeckOverrides["desiredRetention"];
    examDeadline?: DeckOverrides["examDeadline"];
  } = {};

  const applyField = <K extends keyof DeckOverrides>(key: K) => {
    if (patch[key] !== undefined) {
      if (patch[key] !== null) {
        merged[key] = patch[key];
      }
    } else if (existing[key] !== undefined && existing[key] !== null) {
      merged[key] = existing[key];
    }
  };

  applyField("dailyLimits");
  applyField("todayDailyLimits");
  const dated = existing.dailyLimits;
  if (
    patch.dailyLimits != null &&
    patch.dailyLimits.studyDay == null &&
    patch.todayDailyLimits === undefined &&
    merged.todayDailyLimits == null &&
    dated?.studyDay != null
  ) {
    merged.todayDailyLimits = { ...dated, studyDay: dated.studyDay };
  }
  // A dated-layer edit supersedes a legacy dated override, not permanent limits.
  if (patch.todayDailyLimits !== undefined && merged.dailyLimits?.studyDay != null)
    delete merged.dailyLimits;
  applyField("desiredRetention");
  applyField("examDeadline");

  return merged;
}

export const deckCommandHandlers: CommandHandlerMap<
  | "deck.create"
  | "deck.rename"
  | "deck.move"
  | "deck.update"
  | "deck.apply_preset_to_subdecks"
  | "deck.unbury"
  | "deck.trash"
  | "deck.restore"
> = {
  "deck.create"({ connection, collectionId, now, recordReplicaChanges }, payload) {
    const { id, parentDeckId, name, presetId, overrides } = payload;
    const normalizedName = normalizeDeckSegment(name);
    if (!normalizedName) {
      throw new CommandExecutionError("INVALID_COMMAND", "Invalid Deck name.");
    }
    const existing = connection.db
      .select({ id: decks.id })
      .from(decks)
      .where(eq(decks.id, id))
      .get();
    if (existing) {
      throw new CommandExecutionError("ENTITY_ALREADY_EXISTS", `Deck "${id}" already exists.`);
    }
    const preset = connection.db
      .select({ id: deckPresets.id })
      .from(deckPresets)
      .where(and(eq(deckPresets.collectionId, collectionId), eq(deckPresets.id, presetId)))
      .get();
    if (!preset) {
      throw new CommandExecutionError(
        "ENTITY_NOT_FOUND",
        `Deck Preset "${presetId}" not found in Collection.`,
      );
    }
    if (parentDeckId !== null) {
      const parent = connection.db
        .select({ id: decks.id, trashedAt: decks.trashedAt })
        .from(decks)
        .where(and(eq(decks.collectionId, collectionId), eq(decks.id, parentDeckId)))
        .get();
      if (!parent) {
        throw new CommandExecutionError(
          "ENTITY_NOT_FOUND",
          `Parent Deck "${parentDeckId}" not found in Collection.`,
        );
      }
      if (parent.trashedAt !== null) {
        throw new CommandExecutionError(
          "INVARIANT_VIOLATION",
          "Cannot create a subdeck under a trashed Deck.",
        );
      }
    }

    connection.db
      .insert(decks)
      .values({
        id,
        collectionId,
        parentDeckId,
        name: normalizedName,
        presetId,
        isDefault: false,
        overridesJson: JSON.stringify(overrides ?? {}),
        trashedAt: null,
        createdAt: now,
        updatedAt: now,
      })
      .run();
    recordReplicaChanges({ deckIds: [id] });
    return [id];
  },

  "deck.rename"({ connection, collectionId, now, recordReplicaChanges }, payload) {
    const { id, name } = payload;
    const normalizedName = normalizeDeckSegment(name);
    if (!normalizedName) {
      throw new CommandExecutionError("INVALID_COMMAND", "Invalid Deck name.");
    }
    const target = connection.db
      .select({ id: decks.id })
      .from(decks)
      .where(and(eq(decks.collectionId, collectionId), eq(decks.id, id)))
      .get();
    if (!target) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Deck "${id}" not found.`);
    }
    connection.db
      .update(decks)
      .set({ name: normalizedName, updatedAt: now })
      .where(and(eq(decks.collectionId, collectionId), eq(decks.id, id)))
      .run();
    recordReplicaChanges({ deckIds: [id] });
    return [id];
  },

  "deck.move"({ connection, collectionId, now, recordReplicaChanges }, payload) {
    const { id, parentDeckId } = payload;
    const allDecks = connection.db
      .select({ id: decks.id, parentDeckId: decks.parentDeckId, trashedAt: decks.trashedAt })
      .from(decks)
      .where(eq(decks.collectionId, collectionId))
      .all();

    const byId = new Map(allDecks.map((d) => [d.id, d]));
    if (!byId.has(id)) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Deck "${id}" not found.`);
    }
    if (parentDeckId !== null) {
      const parent = byId.get(parentDeckId);
      if (!parent) {
        throw new CommandExecutionError(
          "ENTITY_NOT_FOUND",
          `Parent Deck "${parentDeckId}" not found in Collection.`,
        );
      }
      if (parent.trashedAt !== null) {
        throw new CommandExecutionError(
          "INVARIANT_VIOLATION",
          "Cannot move a Deck under a trashed Deck.",
        );
      }
    }
    if (wouldCreateDeckCycle(id, parentDeckId, byId)) {
      throw new CommandExecutionError(
        "INVARIANT_VIOLATION",
        "Moving a Deck under itself or one of its descendants would create a cycle.",
      );
    }

    connection.db
      .update(decks)
      .set({ parentDeckId, updatedAt: now })
      .where(and(eq(decks.collectionId, collectionId), eq(decks.id, id)))
      .run();
    recordReplicaChanges({ deckIds: [id] });
    return [id];
  },

  "deck.update"({ connection, collectionId, now, recordReplicaChanges }, payload) {
    const { id, presetId, overrides } = payload;
    const target = connection.db
      .select({ id: decks.id, overridesJson: decks.overridesJson })
      .from(decks)
      .where(and(eq(decks.collectionId, collectionId), eq(decks.id, id)))
      .get();
    if (!target) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Deck "${id}" not found.`);
    }
    const updates: { presetId?: string; overridesJson?: string; updatedAt: number } = {
      updatedAt: now,
    };
    if (presetId !== undefined) {
      const preset = connection.db
        .select({ id: deckPresets.id })
        .from(deckPresets)
        .where(and(eq(deckPresets.collectionId, collectionId), eq(deckPresets.id, presetId)))
        .get();
      if (!preset) {
        throw new CommandExecutionError(
          "ENTITY_NOT_FOUND",
          `Deck Preset "${presetId}" not found in Collection.`,
        );
      }
      updates.presetId = presetId;
    }
    if (overrides !== undefined) {
      const existingOverrides = parseJsonSafe<DeckOverrides>(target.overridesJson, {});
      const mergedOverrides = mergeDeckOverrides(existingOverrides, overrides);
      updates.overridesJson = JSON.stringify(mergedOverrides);
    }
    connection.db
      .update(decks)
      .set(updates)
      .where(and(eq(decks.collectionId, collectionId), eq(decks.id, id)))
      .run();
    recordReplicaChanges({ deckIds: [id] });
    return [id];
  },

  "deck.apply_preset_to_subdecks"(ctx, payload) {
    const { connection, collectionId, now } = ctx;
    const { id, presetId } = payload;
    const target = connection.db
      .select({ id: decks.id, trashedAt: decks.trashedAt })
      .from(decks)
      .where(and(eq(decks.collectionId, collectionId), eq(decks.id, id)))
      .get();
    if (!target || target.trashedAt !== null) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Active Deck "${id}" not found.`);
    }

    const preset = connection.db
      .select({ id: deckPresets.id })
      .from(deckPresets)
      .where(and(eq(deckPresets.collectionId, collectionId), eq(deckPresets.id, presetId)))
      .get();
    if (!preset) {
      throw new CommandExecutionError(
        "ENTITY_NOT_FOUND",
        `Deck Preset "${presetId}" not found in Collection.`,
      );
    }

    // Collect only active Decks in target's subtree (never traversing into trashed subdecks)
    const activeSubtreeIds = collectDeckSubtreeIds(ctx, id, { activeOnly: true });

    connection.db
      .update(decks)
      .set({ presetId, updatedAt: now })
      .where(and(eq(decks.collectionId, collectionId), inArray(decks.id, activeSubtreeIds)))
      .run();
    ctx.recordReplicaChanges({ deckIds: activeSubtreeIds });

    return activeSubtreeIds;
  },

  "deck.unbury"(ctx, payload) {
    const { connection, collectionId, now } = ctx;
    const { id } = payload;
    const target = connection.db
      .select({ id: decks.id, trashedAt: decks.trashedAt })
      .from(decks)
      .where(and(eq(decks.collectionId, collectionId), eq(decks.id, id)))
      .get();
    if (!target || target.trashedAt !== null) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Active Deck "${id}" not found.`);
    }

    const col = connection.db
      .select({ timezone: collections.timezone, dayRolloverHour: collections.dayRolloverHour })
      .from(collections)
      .where(eq(collections.id, collectionId))
      .get();
    const currentStudyDay = computeStudyDay(now, col?.timezone, col?.dayRolloverHour);

    const activeSubtreeIds = collectDeckSubtreeIds(ctx, id, { activeOnly: true });
    const buriedCards = connection.db
      .select({ id: cards.id })
      .from(cards)
      .where(
        and(
          eq(cards.collectionId, collectionId),
          inArray(cards.deckId, activeSubtreeIds),
          isNull(cards.trashedAt),
          eq(cards.suspended, false),
          isNull(cards.filteredDeckId),
          isNotNull(cards.buriedUntilDay),
          gte(cards.buriedUntilDay, currentStudyDay),
        ),
      )
      .all();

    if (buriedCards.length === 0) {
      ctx.recordReplicaChanges({});
      return [];
    }

    const unburiedCardIds = buriedCards.map((row) => row.id);
    connection.db
      .update(cards)
      .set({
        buriedUntilDay: null,
        buryKind: null,
        updatedAt: now,
      })
      .where(and(eq(cards.collectionId, collectionId), inArray(cards.id, unburiedCardIds)))
      .run();
    ctx.recordReplicaChanges({ cardIds: unburiedCardIds });

    return unburiedCardIds;
  },

  "deck.trash"(ctx, payload) {
    const { connection, collectionId, now } = ctx;
    const { id } = payload;
    const target = connection.db
      .select({ id: decks.id, isDefault: decks.isDefault })
      .from(decks)
      .where(and(eq(decks.collectionId, collectionId), eq(decks.id, id)))
      .get();
    if (!target) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Deck "${id}" not found.`);
    }
    if (target.isDefault) {
      throw new CommandExecutionError(
        "INVARIANT_VIOLATION",
        "Cannot trash the Collection's Default Deck.",
      );
    }

    const subtreeIds = collectDeckSubtreeIds(ctx, id);
    const defaultInSubtree = connection.db
      .select({ id: decks.id })
      .from(decks)
      .where(
        and(
          eq(decks.collectionId, collectionId),
          eq(decks.isDefault, true),
          inArray(decks.id, subtreeIds),
        ),
      )
      .get();
    if (defaultInSubtree) {
      throw new CommandExecutionError(
        "INVARIANT_VIOLATION",
        "Cannot trash a Deck subtree containing the Default Deck.",
      );
    }

    connection.db
      .update(decks)
      .set({ trashedAt: now, updatedAt: now })
      .where(and(eq(decks.collectionId, collectionId), inArray(decks.id, subtreeIds)))
      .run();

    const affectedCards = connection.db
      .select({ id: cards.id, noteId: cards.noteId })
      .from(cards)
      .where(
        and(
          eq(cards.collectionId, collectionId),
          inArray(cards.deckId, subtreeIds),
          isNull(cards.trashedAt),
        ),
      )
      .all();

    const trashedNoteIds: string[] = [];
    if (affectedCards.length > 0) {
      connection.db
        .update(cards)
        .set({ trashedAt: now, trashReason: "deck", updatedAt: now })
        .where(
          and(
            eq(cards.collectionId, collectionId),
            inArray(
              cards.id,
              affectedCards.map((c) => c.id),
            ),
          ),
        )
        .run();

      // ADR-0005: keep Notes active when surviving sibling Cards exist outside the trashed subtree
      const affectedNoteIds = [...new Set(affectedCards.map((c) => c.noteId))];
      for (const noteId of affectedNoteIds) {
        const survivingSibling = connection.db
          .select({ id: cards.id })
          .from(cards)
          .where(
            and(
              eq(cards.collectionId, collectionId),
              eq(cards.noteId, noteId),
              isNull(cards.trashedAt),
            ),
          )
          .get();
        if (!survivingSibling) {
          const trashed = connection.db
            .update(notes)
            .set({ trashedAt: now, updatedAt: now })
            .where(
              and(
                eq(notes.collectionId, collectionId),
                eq(notes.id, noteId),
                isNull(notes.trashedAt),
              ),
            )
            .returning({ id: notes.id })
            .get();
          if (trashed) trashedNoteIds.push(trashed.id);
        }
      }
    }
    ctx.recordReplicaChanges({
      deckIds: subtreeIds,
      cardIds: affectedCards.map(({ id }) => id),
      noteIds: trashedNoteIds,
    });

    return subtreeIds;
  },

  "deck.restore"(ctx, payload) {
    const { connection, collectionId, now } = ctx;
    const { id } = payload;
    const target = connection.db
      .select({ id: decks.id, parentDeckId: decks.parentDeckId })
      .from(decks)
      .where(and(eq(decks.collectionId, collectionId), eq(decks.id, id)))
      .get();
    if (!target) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Deck "${id}" not found.`);
    }

    let nextParentId = target.parentDeckId;
    if (nextParentId !== null) {
      const parent = connection.db
        .select({ trashedAt: decks.trashedAt })
        .from(decks)
        .where(and(eq(decks.collectionId, collectionId), eq(decks.id, nextParentId)))
        .get();
      if (!parent || parent.trashedAt !== null) {
        nextParentId = null;
      }
    }

    const subtreeIds = collectDeckSubtreeIds(ctx, id);
    connection.db
      .update(decks)
      .set({ trashedAt: null, updatedAt: now })
      .where(and(eq(decks.collectionId, collectionId), inArray(decks.id, subtreeIds)))
      .run();

    if (nextParentId !== target.parentDeckId) {
      connection.db
        .update(decks)
        .set({ parentDeckId: nextParentId, updatedAt: now })
        .where(and(eq(decks.collectionId, collectionId), eq(decks.id, id)))
        .run();
    }

    // ADR-0005: restore Cards trashed because of this Deck subtree,
    // without resurrecting already-orphaned ("orphan"), manually trashed ("manual"),
    // or explicitly note-trashed ("note") Cards.
    const restorableCards = connection.db
      .select({ id: cards.id, noteId: cards.noteId })
      .from(cards)
      .where(
        and(
          eq(cards.collectionId, collectionId),
          inArray(cards.deckId, subtreeIds),
          isNotNull(cards.trashedAt),
          eq(cards.trashReason, "deck"),
        ),
      )
      .all();

    const restoredIds = [...subtreeIds];
    let restoredNotes: { id: string }[] = [];
    if (restorableCards.length > 0) {
      const restorableCardIds = restorableCards.map((c) => c.id);
      connection.db
        .update(cards)
        .set({ trashedAt: null, trashReason: null, updatedAt: now })
        .where(and(eq(cards.collectionId, collectionId), inArray(cards.id, restorableCardIds)))
        .run();

      const parentNoteIds = [...new Set(restorableCards.map((c) => c.noteId))];
      restoredNotes = connection.db
        .update(notes)
        .set({ trashedAt: null, updatedAt: now })
        .where(
          and(
            eq(notes.collectionId, collectionId),
            inArray(notes.id, parentNoteIds),
            isNotNull(notes.trashedAt),
          ),
        )
        .returning({ id: notes.id })
        .all();

      restoredIds.push(...restorableCardIds);
    }
    ctx.recordReplicaChanges({
      deckIds: subtreeIds,
      cardIds: restorableCards.map(({ id }) => id),
      noteIds: restoredNotes.map(({ id }) => id),
    });

    return restoredIds;
  },
};
