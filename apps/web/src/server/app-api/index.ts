import { ACCOUNT_OPERATIONS } from "./account";
import { ADMIN_OPERATIONS } from "./admin";
import { ANKI_OPERATIONS } from "./anki";
import { BROWSER_OPERATIONS } from "./browser";
import { COLLECTION_OPERATIONS } from "./collection";
import { DECK_PRESET_OPERATIONS } from "./deck-presets";
import { DECK_OPERATIONS } from "./decks";
import { FILTERED_DECK_OPERATIONS } from "./filtered-decks";
import { MEDIA_OPERATIONS } from "./media";
import { NOTE_OPERATIONS } from "./notes";
import type { AppApiMethod, AppApiOperation } from "./operation";
import { runAppApiOperation } from "./pipeline";
import { STUDY_OPERATIONS } from "./study";
import { SYNC_OPERATIONS } from "./sync";
import { TRASH_OPERATIONS } from "./trash";

/**
 * Every app API operation (`/api/**` outside `/api/v1` and `/api/auth`). Each route file under
 * `src/routes/api` binds exactly `appApiHandlers(<its route ID>)`; `pipeline.test.ts` checks it.
 */
export const APP_API_OPERATIONS = [
  ...ACCOUNT_OPERATIONS,
  ...ADMIN_OPERATIONS,
  ...COLLECTION_OPERATIONS,
  ...ANKI_OPERATIONS,
  ...BROWSER_OPERATIONS,
  ...DECK_OPERATIONS,
  ...DECK_PRESET_OPERATIONS,
  ...FILTERED_DECK_OPERATIONS,
  ...MEDIA_OPERATIONS,
  ...NOTE_OPERATIONS,
  ...STUDY_OPERATIONS,
  ...SYNC_OPERATIONS,
  ...TRASH_OPERATIONS,
] as const;

export type AppApiPath = (typeof APP_API_OPERATIONS)[number]["path"];

type AppApiHandler = (ctx: {
  readonly request: Request;
  readonly params: Readonly<Record<string, string>>;
}) => Promise<Response>;

const OPERATIONS_BY_PATH = new Map<string, AppApiOperation[]>();
for (const op of APP_API_OPERATIONS as readonly AppApiOperation[]) {
  const ops = OPERATIONS_BY_PATH.get(op.path) ?? [];
  if (ops.some((existing) => existing.method === op.method)) {
    throw new Error(`Duplicate app API operation ${op.method} ${op.path}.`);
  }
  ops.push(op);
  OPERATIONS_BY_PATH.set(op.path, ops);
}

/** The TanStack server handlers for one route file: one per method the table lists for `path`. */
export function appApiHandlers(path: AppApiPath): Partial<Record<AppApiMethod, AppApiHandler>> {
  const handlers: Partial<Record<AppApiMethod, AppApiHandler>> = {};
  for (const op of OPERATIONS_BY_PATH.get(path) ?? []) {
    handlers[op.method] = ({ request, params }) => runAppApiOperation(op, request, params);
  }
  return handlers;
}
