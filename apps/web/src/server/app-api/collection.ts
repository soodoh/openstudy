import { queryOp } from "./operation";

/** Whole-Collection reads and settings: overview, preferences, Anki import and export, commands. */
export const COLLECTION_OPERATIONS = [
  queryOp({
    method: "GET",
    path: "/api/collection/overview",
    gate: "session",
    parse: () => undefined,
    run: (caller) => caller.collection.getCollectionOverview(),
    key: "overview",
  }),
] as const;
