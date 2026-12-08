import type { FilteredDeckCramDelays, FilteredDeckFilter } from "@openstudy/domain";
import { mutationOp, queryOp, readOperation, reject } from "./operation";

function searchFilters(value: unknown): FilteredDeckFilter[] {
  if (!Array.isArray(value) || value.length < 1 || value.length > 2) {
    reject(400, "1 or 2 search filters are required.");
  }
  return value as FilteredDeckFilter[];
}

function cramDelays(value: unknown): FilteredDeckCramDelays | undefined {
  return value && typeof value === "object" ? (value as FilteredDeckCramDelays) : undefined;
}

/** Filtered Decks: preview, create, edit, rebuild, empty, and delete. */
export const FILTERED_DECK_OPERATIONS = [
  queryOp({
    method: "POST",
    path: "/api/collection/filtered-decks/preview",
    gate: "session",
    async parse(request) {
      const body = await request.json();
      return {
        filters: searchFilters(body.filters),
        excludeFilteredDeckId:
          typeof body.excludeFilteredDeckId === "string" &&
          body.excludeFilteredDeckId.trim().length > 0
            ? body.excludeFilteredDeckId.trim()
            : null,
      };
    },
    run: (caller, input) => caller.collection.previewFilteredDeck(input),
    key: "preview",
  }),
  mutationOp({
    method: "POST",
    path: "/api/collection/filtered-decks",
    gate: "session",
    async parse(request) {
      const body = await request.json();
      if (typeof body.name !== "string" || body.name.trim().length === 0) {
        reject(400, "Filtered Deck name is required.");
      }
      const filters = searchFilters(body.filters);
      if (typeof body.reschedule !== "boolean") reject(400, "reschedule boolean is required.");
      return {
        id: typeof body.id === "string" ? body.id : undefined,
        name: body.name as string,
        filters,
        reschedule: body.reschedule,
        cramDelays: cramDelays(body.cramDelays),
        buildNow: typeof body.buildNow === "boolean" ? body.buildNow : true,
        ...readOperation(body),
      };
    },
    run: (caller, input) => caller.collection.createFilteredDeck(input),
    body: (data) => ({ filteredDeckId: data.filteredDeckId, pulledCount: data.pulledCount }),
    status: "result",
    views: () => ["overview"],
  }),
  mutationOp({
    method: "PATCH",
    path: "/api/collection/filtered-decks/$filteredDeckId",
    gate: "session",
    async parse(request) {
      const filteredDeckId = request.params.filteredDeckId as string;
      const body = await request.json();
      const delays = cramDelays(body.cramDelays);
      return {
        filteredDeckId,
        ...(typeof body.name === "string" ? { name: body.name } : {}),
        ...(Array.isArray(body.filters) ? { filters: body.filters as FilteredDeckFilter[] } : {}),
        ...(typeof body.reschedule === "boolean" ? { reschedule: body.reschedule } : {}),
        ...(delays ? { cramDelays: delays } : {}),
        ...(typeof body.rebuildNow === "boolean" ? { rebuildNow: body.rebuildNow } : {}),
        ...readOperation(body),
      };
    },
    run: (caller, input) => caller.collection.updateFilteredDeck(input),
    body: (data) => ({ filteredDeckId: data.filteredDeckId, pulledCount: data.pulledCount }),
    status: "result",
    views: () => ["overview"],
  }),
  mutationOp({
    method: "DELETE",
    path: "/api/collection/filtered-decks/$filteredDeckId",
    gate: "session",
    async parse(request) {
      const filteredDeckId = request.params.filteredDeckId as string;
      const body = await request.json({ optional: true });
      return { filteredDeckId, ...readOperation(body) };
    },
    run: (caller, input) => caller.collection.deleteFilteredDeck(input),
    body: (data) => ({ filteredDeckId: data.filteredDeckId, returnedCount: data.returnedCount }),
    status: "result",
    views: () => ["overview"],
  }),
  mutationOp({
    method: "POST",
    path: "/api/collection/filtered-decks/$filteredDeckId/rebuild",
    gate: "session",
    async parse(request) {
      const filteredDeckId = request.params.filteredDeckId as string;
      const body = await request.json({ optional: true });
      return { filteredDeckId, ...readOperation(body) };
    },
    run: (caller, input) => caller.collection.rebuildFilteredDeck(input),
    body: (data) => ({ filteredDeckId: data.filteredDeckId, pulledCount: data.pulledCount }),
    status: "result",
    views: () => ["overview"],
  }),
  mutationOp({
    method: "POST",
    path: "/api/collection/filtered-decks/$filteredDeckId/empty",
    gate: "session",
    async parse(request) {
      const filteredDeckId = request.params.filteredDeckId as string;
      const body = await request.json({ optional: true });
      return { filteredDeckId, ...readOperation(body) };
    },
    run: (caller, input) => caller.collection.emptyFilteredDeck(input),
    body: (data) => ({ filteredDeckId: data.filteredDeckId, returnedCount: data.returnedCount }),
    status: "result",
    views: () => ["overview"],
  }),
] as const;
