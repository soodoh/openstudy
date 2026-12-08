import type { DeckOverrides } from "@openstudy/domain";
import { mutationOp, readOperation, reject } from "./operation";

/** Regular Deck writes: create, patch, Trash, unbury, and apply a Deck Preset to subdecks. */
export const DECK_OPERATIONS = [
  mutationOp({
    method: "POST",
    path: "/api/collection/decks",
    gate: "session",
    async parse(request) {
      const body = await request.json();
      if (typeof body.name !== "string") reject(400, "Deck name is required.");
      if (
        body.parentDeckId !== undefined &&
        body.parentDeckId !== null &&
        typeof body.parentDeckId !== "string"
      ) {
        reject(400, "parentDeckId must be a string or null.");
      }
      return {
        id: typeof body.id === "string" ? body.id : undefined,
        name: body.name,
        parentDeckId:
          body.parentDeckId === undefined || body.parentDeckId === null
            ? null
            : (body.parentDeckId as string),
        presetId: typeof body.presetId === "string" ? body.presetId : undefined,
        ...readOperation(body),
      };
    },
    run: (caller, input) => caller.collection.createDeck(input),
    body: (data) => ({ deckId: data.deckId }),
    status: "result",
    views: () => ["overview"],
  }),
  mutationOp({
    method: "PATCH",
    path: "/api/collection/decks/$deckId",
    gate: "session",
    async parse(request) {
      const deckId = request.param("deckId");
      const body = await request.json();
      const hasName = body.name !== undefined;
      const hasParent = Object.hasOwn(body, "parentDeckId");
      const hasPreset = body.presetId !== undefined;
      const hasOverrides = body.overrides !== undefined;
      if (!hasName && !hasParent && !hasPreset && !hasOverrides) {
        reject(400, "Provide name, parentDeckId, presetId, and/or overrides.");
      }
      // Every member is checked before anything is written: the patch is all or nothing.
      if (hasName && typeof body.name !== "string") reject(400, "name must be a string.");
      if (hasParent && body.parentDeckId !== null && typeof body.parentDeckId !== "string") {
        reject(400, "parentDeckId must be a string or null.");
      }
      if (hasPreset && typeof body.presetId !== "string") reject(400, "presetId must be a string.");
      if (hasOverrides && (!body.overrides || typeof body.overrides !== "object")) {
        reject(400, "overrides must be an object.");
      }
      return {
        deckId,
        ...(hasName ? { name: body.name as string } : {}),
        ...(hasParent ? { parentDeckId: body.parentDeckId as string | null } : {}),
        ...(hasPreset ? { presetId: body.presetId as string } : {}),
        ...(hasOverrides ? { overrides: body.overrides as DeckOverrides } : {}),
        ...readOperation(body),
      };
    },
    run: (caller, input) => caller.collection.patchDeck(input),
    body: (_data, input) => ({ deckId: input.deckId }),
    status: 200,
    views: () => ["overview"],
  }),
  mutationOp({
    method: "DELETE",
    path: "/api/collection/decks/$deckId",
    gate: "session",
    async parse(request) {
      const deckId = request.param("deckId");
      const body = await request.json({ whenDeclared: true });
      return { deckId, ...readOperation(body) };
    },
    run: (caller, input) => caller.collection.trashDeck(input),
    body: (_data, input) => ({ deckId: input.deckId }),
    status: 200,
    views: () => ["overview"],
  }),
  mutationOp({
    method: "POST",
    path: "/api/collection/decks/$deckId/unbury",
    gate: "session",
    async parse(request) {
      const deckId = request.param("deckId");
      const body = await request.json({ whenDeclared: true });
      return { deckId, ...readOperation(body) };
    },
    run: (caller, input) => caller.collection.unburyDeck(input),
    body: (data, input) => ({ deckId: input.deckId, unburiedCardIds: data.unburiedCardIds }),
    status: "result",
    views: () => ["overview"],
  }),
  mutationOp({
    method: "POST",
    path: "/api/collection/decks/$deckId/apply-preset",
    gate: "session",
    async parse(request) {
      const deckId = request.param("deckId");
      const body = await request.json();
      if (typeof body.presetId !== "string" || body.presetId.trim().length === 0) {
        reject(400, "presetId is required.");
      }
      return { deckId, presetId: body.presetId as string, ...readOperation(body) };
    },
    run: (caller, input) => caller.collection.applyPresetToSubdecks(input),
    body: (data, input) => ({ deckId: input.deckId, updatedDeckIds: data.updatedDeckIds }),
    status: 200,
    views: () => ["overview"],
  }),
] as const;
