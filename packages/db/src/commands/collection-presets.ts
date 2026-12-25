import { randomUUID } from "node:crypto";
import {
  normalizeCollectionUiPreferences,
  type ReviewStateBeforeSnapshot,
} from "@openstudy/domain";
import { decideAutomaticTimezoneChange } from "@openstudy/scheduler";
import { and, eq } from "drizzle-orm";
import { computeBulkReschedulePlanForCollection } from "../preset-queries";
import { parseJsonSafe } from "../row-mappers";
import { cards, collections, deckPresets, decks, reviews } from "../schema";
import {
  type CommandExecutionContext,
  CommandExecutionError,
  type CommandHandlerMap,
  captureReviewTransition,
  schedulingColumns,
} from "./shared";

export function applyAutomaticTimezoneUpdate(
  ctx: Pick<
    CommandExecutionContext,
    "connection" | "collectionId" | "now" | "recordReplicaChanges"
  >,
  targetTimezone: string | undefined,
  currentRow?: {
    readonly timezone: string;
    readonly timezoneAutomatic: boolean;
    readonly timezoneAwaitingChoice: boolean;
    readonly dayRolloverHour: number;
  },
): "applied" | "deferred" {
  const row =
    currentRow ??
    ctx.connection.db
      .select({
        timezone: collections.timezone,
        timezoneAutomatic: collections.timezoneAutomatic,
        timezoneAwaitingChoice: collections.timezoneAwaitingChoice,
        dayRolloverHour: collections.dayRolloverHour,
      })
      .from(collections)
      .where(eq(collections.id, ctx.collectionId))
      .get();
  if (!row?.timezoneAutomatic || row.timezoneAwaitingChoice) {
    return "deferred";
  }
  const decision = decideAutomaticTimezoneChange(ctx.now, row, targetTimezone);
  switch (decision.status) {
    case "apply":
      ctx.connection.db
        .update(collections)
        .set({ timezone: decision.timezone, updatedAt: ctx.now })
        .where(eq(collections.id, ctx.collectionId))
        .run();
      ctx.recordReplicaChanges({
        collection: true,
        timezoneChange: {
          by: "automatic",
          from: row.timezone,
          timezone: decision.timezone,
        },
      });
      return "applied";
    case "wait":
    case "unchanged":
    case "invalid":
      return "deferred";
    default: {
      const exhaustive: never = decision;
      throw new Error(`Unhandled automatic timezone decision: ${String(exhaustive)}`);
    }
  }
}

export const collectionPresetCommandHandlers: CommandHandlerMap<
  | "collection.update_preferences"
  | "deck_preset.create"
  | "deck_preset.update"
  | "deck_preset.delete"
  | "deck_preset.reschedule_cards"
> = {
  "collection.update_preferences"(ctx, payload) {
    const { connection, collectionId, now, serverTimezoneMove, recordReplicaChanges } = ctx;
    if (payload.automaticUpdate) {
      if (applyAutomaticTimezoneUpdate(ctx, payload.timezone) !== "applied") {
        recordReplicaChanges({});
      }
      return [collectionId];
    }

    const updates: {
      timezone?: string;
      timezoneAutomatic?: boolean;
      timezoneAwaitingChoice?: false;
      dayRolloverHour?: number;
      trashRetentionDays?: number;
      unusedMediaCleanupEnabled?: boolean;
      unusedMediaCleanupHour?: number;
      unusedMediaGraceHours?: number;
      uiPreferencesJson?: string;
      updatedAt: number;
    } = {
      updatedAt: now,
    };
    let deferredTimezoneChange:
      | { readonly by: "automatic-deferred"; readonly from: string; readonly timezone: string }
      | undefined;
    if (payload.timezone !== undefined) {
      if (payload.timezoneAutomatic === true) {
        const currentRow = connection.db
          .select({
            timezone: collections.timezone,
            timezoneAwaitingChoice: collections.timezoneAwaitingChoice,
            dayRolloverHour: collections.dayRolloverHour,
          })
          .from(collections)
          .where(eq(collections.id, collectionId))
          .get();
        if (!currentRow || currentRow.timezoneAwaitingChoice) {
          updates.timezone = payload.timezone;
          updates.timezoneAwaitingChoice = false;
        } else {
          // Enabling Automatic on an active Collection must never move the Study Day backwards.
          const decision = decideAutomaticTimezoneChange(
            now,
            {
              timezone: currentRow.timezone,
              dayRolloverHour: payload.dayRolloverHour ?? currentRow.dayRolloverHour,
            },
            payload.timezone,
          );
          switch (decision.status) {
            case "apply":
              updates.timezone = decision.timezone;
              updates.timezoneAwaitingChoice = false;
              break;
            case "wait":
              deferredTimezoneChange = {
                by: "automatic-deferred",
                from: currentRow.timezone,
                timezone: decision.timezone,
              };
              break;
            case "unchanged":
            case "invalid":
              break;
            default: {
              const exhaustive: never = decision;
              throw new Error(`Unhandled automatic timezone decision: ${String(exhaustive)}`);
            }
          }
        }
      } else {
        updates.timezone = payload.timezone;
        updates.timezoneAwaitingChoice = false;
      }
    }
    if (payload.timezoneAutomatic !== undefined) {
      updates.timezoneAutomatic = payload.timezoneAutomatic;
    }
    if (payload.dayRolloverHour !== undefined) {
      updates.dayRolloverHour = payload.dayRolloverHour;
    }
    if (payload.trashRetentionDays !== undefined) {
      updates.trashRetentionDays = payload.trashRetentionDays;
    }
    if (payload.unusedMediaCleanupEnabled !== undefined) {
      updates.unusedMediaCleanupEnabled = payload.unusedMediaCleanupEnabled;
    }
    if (payload.unusedMediaCleanupHour !== undefined) {
      updates.unusedMediaCleanupHour = payload.unusedMediaCleanupHour;
    }
    if (payload.unusedMediaGraceHours !== undefined) {
      updates.unusedMediaGraceHours = payload.unusedMediaGraceHours;
    }
    if (payload.uiPreferences !== undefined) {
      const currentRow = connection.db
        .select({ uiPreferencesJson: collections.uiPreferencesJson })
        .from(collections)
        .where(eq(collections.id, collectionId))
        .get();
      const rawCurrent = parseJsonSafe<Record<string, unknown>>(
        currentRow?.uiPreferencesJson ?? "{}",
        {},
      );
      const currentNormalized = normalizeCollectionUiPreferences(rawCurrent);
      const merged = {
        ...rawCurrent,
        browser: {
          ...currentNormalized.browser,
          ...(payload.uiPreferences.browser ?? {}),
        },
        study: {
          ...currentNormalized.study,
          ...(payload.uiPreferences.study ?? {}),
        },
      };
      updates.uiPreferencesJson = JSON.stringify(merged);
    }
    connection.db.update(collections).set(updates).where(eq(collections.id, collectionId)).run();
    recordReplicaChanges({
      collection: true,
      ...(updates.timezone !== undefined
        ? {
            timezoneChange: serverTimezoneMove
              ? { by: "server-move", timezone: updates.timezone }
              : { by: "user" },
          }
        : deferredTimezoneChange
          ? { timezoneChange: deferredTimezoneChange }
          : {}),
    });
    return [collectionId];
  },

  "deck_preset.create"({ connection, collectionId, now, recordReplicaChanges }, payload) {
    const { id, name, config } = payload;
    const existing = connection.db
      .select({ id: deckPresets.id })
      .from(deckPresets)
      .where(eq(deckPresets.id, id))
      .get();
    if (existing) {
      throw new CommandExecutionError(
        "ENTITY_ALREADY_EXISTS",
        `Deck Preset "${id}" already exists.`,
      );
    }
    connection.db
      .insert(deckPresets)
      .values({
        id,
        collectionId,
        name: name.trim(),
        isDefault: false,
        configJson: JSON.stringify(config),
        createdAt: now,
        updatedAt: now,
      })
      .run();
    recordReplicaChanges({ deckPresetIds: [id] });
    return [id];
  },

  "deck_preset.update"({ connection, collectionId, now, recordReplicaChanges }, payload) {
    const { id, name, config } = payload;
    const existing = connection.db
      .select({ id: deckPresets.id })
      .from(deckPresets)
      .where(and(eq(deckPresets.collectionId, collectionId), eq(deckPresets.id, id)))
      .get();
    if (!existing) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Deck Preset "${id}" not found.`);
    }
    const updates: { name?: string; configJson?: string; updatedAt: number } = { updatedAt: now };
    if (name !== undefined) {
      updates.name = name.trim();
    }
    if (config !== undefined) {
      updates.configJson = JSON.stringify(config);
    }
    connection.db
      .update(deckPresets)
      .set(updates)
      .where(and(eq(deckPresets.collectionId, collectionId), eq(deckPresets.id, id)))
      .run();
    recordReplicaChanges({ deckPresetIds: [id] });
    return [id];
  },

  "deck_preset.delete"({ connection, collectionId, now, recordReplicaChanges }, payload) {
    const { id } = payload;
    const target = connection.db
      .select({ id: deckPresets.id, isDefault: deckPresets.isDefault })
      .from(deckPresets)
      .where(and(eq(deckPresets.collectionId, collectionId), eq(deckPresets.id, id)))
      .get();
    if (!target) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Deck Preset "${id}" not found.`);
    }
    if (target.isDefault) {
      throw new CommandExecutionError(
        "INVARIANT_VIOLATION",
        "Cannot delete the Collection's Default Deck Preset.",
      );
    }

    const defaultPreset = connection.db
      .select({ id: deckPresets.id })
      .from(deckPresets)
      .where(and(eq(deckPresets.collectionId, collectionId), eq(deckPresets.isDefault, true)))
      .get();
    if (!defaultPreset) {
      throw new CommandExecutionError(
        "INVARIANT_VIOLATION",
        "Collection is missing its Default Deck Preset.",
      );
    }

    // Reassign any Decks using this preset to the Collection's Default preset
    const reassigned = connection.db
      .update(decks)
      .set({ presetId: defaultPreset.id, updatedAt: now })
      .where(and(eq(decks.collectionId, collectionId), eq(decks.presetId, id)))
      .returning({ id: decks.id })
      .all();

    connection.db
      .delete(deckPresets)
      .where(and(eq(deckPresets.collectionId, collectionId), eq(deckPresets.id, id)))
      .run();
    recordReplicaChanges({ deckPresetIds: [id], deckIds: reassigned.map((deck) => deck.id) });

    return [id];
  },

  "deck_preset.reschedule_cards"({ connection, collectionId, now, recordReplicaChanges }, payload) {
    const { presetId, mode } = payload;
    const presetRow = connection.db
      .select({ id: deckPresets.id })
      .from(deckPresets)
      .where(and(eq(deckPresets.collectionId, collectionId), eq(deckPresets.id, presetId)))
      .get();
    if (!presetRow) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Deck Preset "${presetId}" not found.`);
    }

    const computed = computeBulkReschedulePlanForCollection(connection, collectionId, {
      presetId,
      mode,
      now,
    });
    if (!computed) {
      throw new CommandExecutionError("ENTITY_NOT_FOUND", `Deck Preset "${presetId}" not found.`);
    }

    const touchedCardIds: string[] = [];
    for (const change of computed.plan.changes) {
      const stateBefore: ReviewStateBeforeSnapshot = {
        scheduling: change.previousScheduling,
        buriedSiblingIds: [],
        addedLeechTag: false,
      };

      connection.db
        .insert(reviews)
        .values({
          id: randomUUID(),
          collectionId,
          cardId: change.cardId,
          attemptId: null,
          reviewedAt: now,
          studyDay: computed.plan.studyDay,
          kind: "rescheduled",
          rating: null,
          durationMs: 0,
          cardStateBefore: change.previousScheduling.state,
          scheduledDaysBefore: change.oldIntervalDays,
          elapsedDays: change.elapsedDays,
          undoneAt: null,
          stateBeforeJson: JSON.stringify(stateBefore),
          nativeTransition: captureReviewTransition("reschedule", change.nextScheduling),
        })
        .run();

      connection.db
        .update(cards)
        .set({
          ...schedulingColumns(change.nextScheduling),
          updatedAt: now,
        })
        .where(and(eq(cards.collectionId, collectionId), eq(cards.id, change.cardId)))
        .run();

      touchedCardIds.push(change.cardId);
    }
    recordReplicaChanges({ cardIds: touchedCardIds });

    return touchedCardIds;
  },
};
