import type {
  BrowserCardColumnKey,
  BrowserMode,
  BrowserNoteColumnKey,
  BulkCardStateAction,
} from "@openstudy/domain";
import type { BrowserBulkActionRequest, QueryCollectionBrowserRequest } from "../runtime-registry";
import { mutationOp, queryOp, readOperation, reject, stringArray } from "./operation";

const VALID_STATE_ACTIONS = new Set<BulkCardStateAction>([
  "suspend",
  "unsuspend",
  "bury",
  "unbury",
]);

function parseBrowserMode(raw: unknown): BrowserMode | null {
  return raw === "cards" || raw === "notes" ? raw : null;
}

function parseNullableStringMap(raw: unknown): Record<string, string | null> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const map: Record<string, string | null> = {};
  for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
    if (value !== null && typeof value !== "string") return null;
    map[key] = value;
  }
  return map;
}

function parseBulkAction(body: Record<string, unknown>): BrowserBulkActionRequest {
  const action = typeof body.action === "string" ? body.action : "";
  const { operationId, baseRevision } = readOperation(body);

  switch (action) {
    case "change_home_deck": {
      const mode = parseBrowserMode(body.mode);
      const ids = stringArray(body.ids, "ids");
      const targetDeckId = typeof body.targetDeckId === "string" ? body.targetDeckId.trim() : "";
      if (!mode || !ids || ids.length === 0 || targetDeckId.length === 0) {
        reject(400, "change_home_deck requires mode, non-empty ids, and targetDeckId.");
      }
      return { action, mode, ids, targetDeckId, operationId, baseRevision };
    }

    case "set_card_state": {
      const cardIds = stringArray(body.cardIds, "cardIds");
      const stateAction = body.stateAction as BulkCardStateAction;
      if (!cardIds || cardIds.length === 0 || !VALID_STATE_ACTIONS.has(stateAction)) {
        reject(
          400,
          "set_card_state requires non-empty cardIds and stateAction (suspend|unsuspend|bury|unbury).",
        );
      }
      return { action, cardIds, stateAction, operationId, baseRevision };
    }

    case "set_due_date": {
      const cardIds = stringArray(body.cardIds, "cardIds");
      const { minOffsetDays, maxOffsetDays } = body;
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
        return reject(
          400,
          "set_due_date requires non-empty cardIds and non-negative integer minOffsetDays <= maxOffsetDays.",
        );
      }
      return {
        action,
        cardIds,
        minOffsetDays,
        maxOffsetDays,
        updateInterval: body.updateInterval === true,
        operationId,
        baseRevision,
      };
    }

    case "reset_cards": {
      const cardIds = stringArray(body.cardIds, "cardIds");
      if (!cardIds || cardIds.length === 0) reject(400, "reset_cards requires non-empty cardIds.");
      return {
        action,
        cardIds,
        restoreNewPosition: body.restoreNewPosition !== false,
        resetCounts: body.resetCounts === true,
        operationId,
        baseRevision,
      };
    }

    case "update_tags": {
      const mode = parseBrowserMode(body.mode);
      const ids = stringArray(body.ids, "ids");
      const addTags = stringArray(body.addTags, "addTags") ?? [];
      const removeTags = stringArray(body.removeTags, "removeTags") ?? [];
      if (!mode || !ids || ids.length === 0 || (addTags.length === 0 && removeTags.length === 0)) {
        return reject(
          400,
          "update_tags requires mode, non-empty ids, and at least one tag in addTags or removeTags.",
        );
      }
      return { action, mode, ids, addTags, removeTags, operationId, baseRevision };
    }

    case "trash_notes": {
      const mode = parseBrowserMode(body.mode);
      const ids = stringArray(body.ids, "ids");
      if (!mode || !ids || ids.length === 0) {
        reject(400, "trash_notes requires mode and non-empty ids.");
      }
      return { action, mode, ids, operationId, baseRevision };
    }

    case "change_note_type": {
      const noteIds = stringArray(body.noteIds, "noteIds");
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
        return reject(
          400,
          "change_note_type requires non-empty noteIds, targetNoteTypeId, fieldMapping, and templateMapping.",
        );
      }
      return {
        action,
        noteIds,
        targetNoteTypeId,
        fieldMapping,
        templateMapping,
        confirmOrphanCards: body.confirmOrphanCards === true,
        operationId,
        baseRevision,
      };
    }

    case "find_replace": {
      const noteIds = stringArray(body.noteIds, "noteIds");
      const find = typeof body.find === "string" ? body.find : "";
      const replace = typeof body.replace === "string" ? body.replace : "";
      const fieldName =
        body.fieldName === null || body.fieldName === undefined
          ? null
          : typeof body.fieldName === "string"
            ? body.fieldName
            : undefined;
      if (!noteIds || noteIds.length === 0 || find.length === 0 || fieldName === undefined) {
        return reject(400, "find_replace requires non-empty noteIds and non-empty find string.");
      }
      return {
        action,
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
    }

    default:
      return reject(400, `Unsupported Browser bulk action "${action}".`);
  }
}

/** The Browser: search, the two previews, and bulk actions. */
export const BROWSER_OPERATIONS = [
  queryOp({
    method: "GET",
    path: "/api/collection/browser",
    gate: "session",
    parse({ url }): QueryCollectionBrowserRequest {
      const mode: BrowserMode = url.searchParams.get("mode") === "notes" ? "notes" : "cards";
      const sortDir = url.searchParams.get("sortDir");
      return {
        mode,
        query: url.searchParams.get("q") ?? "",
        sortBy: (url.searchParams.get("sortBy") ?? undefined) as
          | BrowserCardColumnKey
          | BrowserNoteColumnKey
          | undefined,
        sortDirection: sortDir === "asc" || sortDir === "desc" ? sortDir : undefined,
      };
    },
    run: (caller, input) => caller.collection.queryCollectionBrowser(input),
    key: "browser",
  }),
  queryOp({
    method: "POST",
    path: "/api/collection/browser/change-note-type-preview",
    gate: "session",
    async parse(request) {
      const body = await request.json();
      const noteIds = stringArray(body.noteIds, "noteIds");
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
        return reject(
          400,
          "noteIds, targetNoteTypeId, fieldMapping, and templateMapping are required.",
        );
      }
      return { noteIds, targetNoteTypeId, fieldMapping, templateMapping };
    },
    run: (caller, input) => caller.collection.previewBrowserChangeNoteType(input),
    key: "preview",
  }),
  queryOp({
    method: "POST",
    path: "/api/collection/browser/find-replace-preview",
    gate: "session",
    async parse(request) {
      const body = await request.json();
      const noteIds = stringArray(body.noteIds, "noteIds");
      if (!noteIds || noteIds.length === 0) {
        return reject(400, "noteIds must be a non-empty array.");
      }
      return {
        noteIds,
        find: typeof body.find === "string" ? body.find : "",
        replace: typeof body.replace === "string" ? body.replace : "",
        fieldName: typeof body.fieldName === "string" ? body.fieldName : null,
        useRegex: body.useRegex === true,
        caseSensitive: body.caseSensitive === true,
      };
    },
    run: (caller, input) => caller.collection.previewBrowserFindReplace(input),
    key: "preview",
  }),
  mutationOp({
    method: "POST",
    path: "/api/collection/browser/bulk",
    gate: "session",
    async parse(request) {
      return parseBulkAction(await request.json({ object: true }));
    },
    run: (caller, input) => caller.collection.executeBrowserBulkAction(input),
    body: (data) => ({ result: data }),
    status: "result",
    views: () => ["overview"],
  }),
] as const;
