import { mutationOp, queryOp, readOperation, reject, stringArray } from "./operation";

/** Trash: list, restore, and purge (or empty all). */
export const TRASH_OPERATIONS = [
  queryOp({
    method: "GET",
    path: "/api/collection/trash",
    gate: "session",
    parse: () => undefined,
    run: (caller) => caller.collection.getCollectionTrash(),
    key: "trash",
  }),
  mutationOp({
    method: "POST",
    path: "/api/collection/trash/restore",
    gate: "session",
    async parse(request) {
      const body = await request.json();
      const deckIds = stringArray(body.deckIds, "deckIds");
      const noteIds = stringArray(body.noteIds, "noteIds");
      const cardIds = stringArray(body.cardIds, "cardIds");
      if (body.targetDeckId !== undefined && typeof body.targetDeckId !== "string") {
        reject(400, "targetDeckId must be a string.");
      }
      return {
        deckIds,
        noteIds,
        cardIds,
        targetDeckId: typeof body.targetDeckId === "string" ? body.targetDeckId : undefined,
        ...readOperation(body),
      };
    },
    run: (caller, input) => caller.collection.restoreTrashItems(input),
    body: (data) => ({ restoredIds: data.restoredIds }),
    status: 200,
    views: () => ["trash", "overview"],
  }),
  mutationOp({
    method: "POST",
    path: "/api/collection/trash/purge",
    gate: "session",
    async parse(request) {
      const body = await request.json();
      const operation = readOperation(body);
      if (body.emptyAll === true) return { emptyAll: true as const, operation };
      return {
        emptyAll: false as const,
        operation,
        deckIds: stringArray(body.deckIds, "deckIds"),
        noteIds: stringArray(body.noteIds, "noteIds"),
        cardIds: stringArray(body.cardIds, "cardIds"),
      };
    },
    run: (caller, input) =>
      input.emptyAll
        ? caller.collection.emptyTrash({ ...input.operation })
        : caller.collection.purgeTrashItems({
            deckIds: input.deckIds,
            noteIds: input.noteIds,
            cardIds: input.cardIds,
            ...input.operation,
          }),
    body: (data) => ({ purgedIds: data.purgedIds }),
    status: 200,
    views: () => ["trash", "overview"],
  }),
] as const;
