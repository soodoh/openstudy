import type { BrowserMode, BulkCardStateAction } from "@openstudy/domain";
import { createFileRoute } from "@tanstack/react-router";
import {
  commandErrorResponse,
  jsonNoStore,
  parseOptionalBaseRevision,
  parseStringArray,
  requireAuthenticatedApiRequest,
} from "../../../server/route-helpers";
import type { BrowserBulkActionRequest } from "../../../server/runtime-registry";

const VALID_STATE_ACTIONS = new Set<BulkCardStateAction>([
  "suspend",
  "unsuspend",
  "bury",
  "unbury",
]);

function parseBrowserMode(raw: unknown): BrowserMode | null {
  if (raw === "cards" || raw === "notes") {
    return raw;
  }
  return null;
}

function parseNullableStringMap(raw: unknown): Record<string, string | null> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const map: Record<string, string | null> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (value !== null && typeof value !== "string") {
      return null;
    }
    map[key] = value;
  }
  return map;
}

export const Route = createFileRoute("/api/collection/browser/bulk")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        let body: Record<string, unknown>;
        try {
          const parsed = (await request.json()) as unknown;
          if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
            return jsonNoStore({ error: "Invalid JSON payload." }, 400);
          }
          body = parsed as Record<string, unknown>;
        } catch {
          return jsonNoStore({ error: "Invalid JSON payload." }, 400);
        }

        const action = typeof body.action === "string" ? body.action : "";
        const operationId = typeof body.operationId === "string" ? body.operationId : undefined;
        const baseRevision = parseOptionalBaseRevision(body.baseRevision);

        let parsedRequest: BrowserBulkActionRequest;

        switch (action) {
          case "change_home_deck": {
            const mode = parseBrowserMode(body.mode);
            const ids = parseStringArray(body.ids, "ids");
            if (ids instanceof Response) return ids;
            const targetDeckId =
              typeof body.targetDeckId === "string" ? body.targetDeckId.trim() : "";
            if (!mode || !ids || ids.length === 0 || targetDeckId.length === 0) {
              return jsonNoStore(
                { error: "change_home_deck requires mode, non-empty ids, and targetDeckId." },
                400,
              );
            }
            parsedRequest = {
              action: "change_home_deck",
              mode,
              ids,
              targetDeckId,
              operationId,
              baseRevision,
            };
            break;
          }

          case "set_card_state": {
            const cardIds = parseStringArray(body.cardIds, "cardIds");
            if (cardIds instanceof Response) return cardIds;
            const stateAction = body.stateAction as BulkCardStateAction;
            if (!cardIds || cardIds.length === 0 || !VALID_STATE_ACTIONS.has(stateAction)) {
              return jsonNoStore(
                {
                  error:
                    "set_card_state requires non-empty cardIds and stateAction (suspend|unsuspend|bury|unbury).",
                },
                400,
              );
            }
            parsedRequest = {
              action: "set_card_state",
              cardIds,
              stateAction,
              operationId,
              baseRevision,
            };
            break;
          }

          case "set_due_date": {
            const cardIds = parseStringArray(body.cardIds, "cardIds");
            if (cardIds instanceof Response) return cardIds;
            const minOffsetDays = body.minOffsetDays;
            const maxOffsetDays = body.maxOffsetDays;
            if (
              !cardIds ||
              cardIds.length === 0 ||
              typeof minOffsetDays !== "number" ||
              typeof maxOffsetDays !== "number" ||
              !Number.isInteger(minOffsetDays) ||
              !Number.isInteger(maxOffsetDays) ||
              minOffsetDays < 0 ||
              maxOffsetDays < minOffsetDays
            ) {
              return jsonNoStore(
                {
                  error:
                    "set_due_date requires non-empty cardIds and non-negative integer minOffsetDays <= maxOffsetDays.",
                },
                400,
              );
            }
            parsedRequest = {
              action: "set_due_date",
              cardIds,
              minOffsetDays,
              maxOffsetDays,
              updateInterval: body.updateInterval === true,
              operationId,
              baseRevision,
            };
            break;
          }

          case "reset_cards": {
            const cardIds = parseStringArray(body.cardIds, "cardIds");
            if (cardIds instanceof Response) return cardIds;
            if (!cardIds || cardIds.length === 0) {
              return jsonNoStore({ error: "reset_cards requires non-empty cardIds." }, 400);
            }
            parsedRequest = {
              action: "reset_cards",
              cardIds,
              restoreNewPosition: body.restoreNewPosition !== false,
              resetCounts: body.resetCounts === true,
              operationId,
              baseRevision,
            };
            break;
          }

          case "update_tags": {
            const mode = parseBrowserMode(body.mode);
            const ids = parseStringArray(body.ids, "ids");
            if (ids instanceof Response) return ids;
            const addTags = parseStringArray(body.addTags, "addTags") ?? [];
            if (addTags instanceof Response) return addTags;
            const removeTags = parseStringArray(body.removeTags, "removeTags") ?? [];
            if (removeTags instanceof Response) return removeTags;
            if (
              !mode ||
              !ids ||
              ids.length === 0 ||
              (addTags.length === 0 && removeTags.length === 0)
            ) {
              return jsonNoStore(
                {
                  error:
                    "update_tags requires mode, non-empty ids, and at least one tag in addTags or removeTags.",
                },
                400,
              );
            }
            parsedRequest = {
              action: "update_tags",
              mode,
              ids,
              addTags,
              removeTags,
              operationId,
              baseRevision,
            };
            break;
          }

          case "trash_notes": {
            const mode = parseBrowserMode(body.mode);
            const ids = parseStringArray(body.ids, "ids");
            if (ids instanceof Response) return ids;
            if (!mode || !ids || ids.length === 0) {
              return jsonNoStore({ error: "trash_notes requires mode and non-empty ids." }, 400);
            }
            parsedRequest = {
              action: "trash_notes",
              mode,
              ids,
              operationId,
              baseRevision,
            };
            break;
          }

          case "change_note_type": {
            const noteIds = parseStringArray(body.noteIds, "noteIds");
            if (noteIds instanceof Response) return noteIds;
            const targetNoteTypeId =
              typeof body.targetNoteTypeId === "string" ? body.targetNoteTypeId.trim() : "";
            const fieldMapping = parseNullableStringMap(body.fieldMapping);
            const templateMapping = parseNullableStringMap(body.templateMapping);
            if (
              !noteIds ||
              noteIds.length === 0 ||
              targetNoteTypeId.length === 0 ||
              !fieldMapping ||
              !templateMapping
            ) {
              return jsonNoStore(
                {
                  error:
                    "change_note_type requires non-empty noteIds, targetNoteTypeId, fieldMapping, and templateMapping.",
                },
                400,
              );
            }
            parsedRequest = {
              action: "change_note_type",
              noteIds,
              targetNoteTypeId,
              fieldMapping,
              templateMapping,
              confirmOrphanCards: body.confirmOrphanCards === true,
              operationId,
              baseRevision,
            };
            break;
          }

          case "find_replace": {
            const noteIds = parseStringArray(body.noteIds, "noteIds");
            if (noteIds instanceof Response) return noteIds;
            const find = typeof body.find === "string" ? body.find : "";
            const replace = typeof body.replace === "string" ? body.replace : "";
            const fieldName =
              body.fieldName === null || body.fieldName === undefined
                ? null
                : typeof body.fieldName === "string"
                  ? body.fieldName
                  : undefined;
            if (!noteIds || noteIds.length === 0 || find.length === 0 || fieldName === undefined) {
              return jsonNoStore(
                { error: "find_replace requires non-empty noteIds and non-empty find string." },
                400,
              );
            }
            parsedRequest = {
              action: "find_replace",
              noteIds,
              find,
              replace,
              fieldName,
              useRegex: body.useRegex === true,
              caseSensitive: body.caseSensitive === true,
              confirmOrphanCards: body.confirmOrphanCards === true,
              operationId,
              baseRevision,
            };
            break;
          }

          default:
            return jsonNoStore({ error: `Unsupported Browser bulk action "${action}".` }, 400);
        }

        const result = gate.runtime.executeBrowserBulkAction(gate.session.user.id, parsedRequest);
        if (!result.ok) {
          return commandErrorResponse(result);
        }

        const overviewRes = gate.runtime.getCollectionOverview(gate.session.user.id);
        return jsonNoStore(
          {
            result: result.data,
            receipt: result.receipt,
            ...(overviewRes.ok ? { overview: overviewRes.data } : {}),
          },
          result.status,
        );
      },
    },
  },
});
