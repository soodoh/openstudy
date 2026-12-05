import { type OpenStudyDatabase, queryCollectionBrowser } from "@openstudy/db";
import {
  BROWSER_CARD_COLUMN_KEYS,
  BROWSER_NOTE_COLUMN_KEYS,
  type BrowserCardColumnKey,
  type BrowserMode,
  type BrowserNoteColumnKey,
  type BrowserSortDirection,
} from "@openstudy/domain";
import { resolveUserCollectionId } from "./collection-access";
import type {
  CollectionBrowserData,
  CollectionQueryResult,
  QueryCollectionBrowserRequest,
} from "./runtime-registry";

const CARD_COLUMN_SET = new Set<string>(BROWSER_CARD_COLUMN_KEYS);
const NOTE_COLUMN_SET = new Set<string>(BROWSER_NOTE_COLUMN_KEYS);

export function normalizeBrowserMode(raw: unknown): BrowserMode {
  return raw === "notes" ? "notes" : "cards";
}

export function normalizeBrowserSortDirection(raw: unknown): BrowserSortDirection | undefined {
  if (raw === "asc" || raw === "desc") {
    return raw;
  }
  return undefined;
}

export function normalizeBrowserSortBy(
  mode: BrowserMode,
  raw: unknown,
): BrowserCardColumnKey | BrowserNoteColumnKey | undefined {
  if (typeof raw !== "string") {
    return undefined;
  }
  if (mode === "cards") {
    return CARD_COLUMN_SET.has(raw) ? (raw as BrowserCardColumnKey) : undefined;
  }
  return NOTE_COLUMN_SET.has(raw) ? (raw as BrowserNoteColumnKey) : undefined;
}

export function queryUserCollectionBrowser(
  database: OpenStudyDatabase,
  userId: string,
  input?: QueryCollectionBrowserRequest,
): CollectionQueryResult<CollectionBrowserData> {
  const resolved = resolveUserCollectionId(database, userId);
  if (!resolved.ok) {
    return resolved;
  }

  const mode = normalizeBrowserMode(input?.mode);
  const sortBy = normalizeBrowserSortBy(mode, input?.sortBy);
  const sortDirection = normalizeBrowserSortDirection(input?.sortDirection);

  const result = queryCollectionBrowser(database, resolved.collectionId, {
    mode,
    query: typeof input?.query === "string" ? input.query : "",
    sortBy,
    sortDirection,
    now: input?.now,
  });

  if (!result) {
    return { ok: false, status: 404, error: "Collection not found." };
  }

  return { ok: true, data: result };
}
