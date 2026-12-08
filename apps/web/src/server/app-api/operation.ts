import { commandErrorResponse, jsonNoStore } from "../route-helpers";
import type {
  ActiveSessionInfo,
  CollectionMutationResult,
  CollectionQueryResult,
  InstanceRuntimeHandle,
  SessionUserHandle,
} from "../runtime-registry";

/**
 * One app API operation per method and path: what the TanStack route files under
 * `src/routes/api` bind (see `appApiHandlers` in `./index`). Resource modules declare them with
 * `queryOp`, `mutationOp`, and `customOp`; `pipeline.ts` runs them.
 */

export type AppApiMethod = "GET" | "HEAD" | "OPTIONS" | "POST" | "PUT" | "PATCH" | "DELETE";

/**
 * Who may call. `none`: Instance-wide (session probe, invitation preview and redeem, signed
 * media). `session`: an admitted browser session. `browser_session`: the same, but an
 * `Authorization` header is refused first (401, before readiness). `admin`: an admitted admin,
 * else 403 `{ error: "forbidden" }`.
 */
export type AppApiGate = "none" | "session" | "browser_session" | "admin";

/** The runtime for `none`; otherwise the admission: its session plus the session-bound handles. */
export type AppApiCaller<G extends AppApiGate> = G extends "none"
  ? { readonly runtime: InstanceRuntimeHandle }
  : {
      readonly runtime: InstanceRuntimeHandle;
      readonly session: ActiveSessionInfo;
    } & SessionUserHandle;

/** Thrown by parse helpers and `parse`; the pipeline answers `jsonNoStore(body, status)`. */
export class AppApiRejection {
  constructor(
    readonly status: number,
    readonly body: Readonly<Record<string, unknown>>,
  ) {}
}

/** Rejects the request with `{ error }` and `status`. */
export function reject(status: number, error: string): never {
  throw new AppApiRejection(status, { error });
}

export interface AppApiRequest {
  readonly request: Request;
  readonly url: URL;
  readonly params: Readonly<Record<string, string>>;
  /**
   * The JSON body, or a thrown 400 "Invalid JSON payload.". Without `object` the parsed value is
   * not checked (a `null` body fails on first member access, as a thrown handler does);
   * `object` also refuses arrays and primitives with the same message. `whenDeclared` returns
   * `{}` unless the content type includes application/json; `optional` returns `{}` for a blank
   * body.
   */
  json(options?: {
    readonly object?: boolean;
    readonly whenDeclared?: boolean;
    readonly optional?: boolean;
  }): Promise<Record<string, unknown>>;
  /** The JSON body as any value (an offline Pending Change), or a thrown 400. */
  jsonValue(): Promise<unknown>;
  /** A path parameter, or a thrown 400 "<name> is required." (`trim` for IDs read trimmed). */
  param(name: string, options?: { readonly trim?: boolean }): string;
}

const INVALID_JSON = "Invalid JSON payload.";

export function createAppApiRequest(
  request: Request,
  params: Readonly<Record<string, string>>,
): AppApiRequest {
  const url = new URL(request.url);
  const jsonValue = async (): Promise<unknown> => {
    try {
      return await request.json();
    } catch {
      return reject(400, INVALID_JSON);
    }
  };
  return {
    request,
    url,
    params,
    jsonValue,
    async json(options) {
      if (
        options?.whenDeclared &&
        !request.headers.get("content-type")?.includes("application/json")
      ) {
        return {};
      }
      if (options?.optional) {
        try {
          const text = await request.text();
          return text.trim().length > 0 ? (JSON.parse(text) as Record<string, unknown>) : {};
        } catch {
          return reject(400, INVALID_JSON);
        }
      }
      const body = await jsonValue();
      if (options?.object && (typeof body !== "object" || body === null || Array.isArray(body))) {
        reject(400, INVALID_JSON);
      }
      return body as Record<string, unknown>;
    },
    param(name, options) {
      const raw = params[name];
      const value = options?.trim ? raw?.trim() : raw;
      if (!value) reject(400, `${name} is required.`);
      return value;
    },
  };
}

function parseOptionalBaseRevision(value: unknown): number | null | undefined {
  if (typeof value === "number") return value;
  if (value === null) return null;
  return undefined;
}

/** A mutation body's optional `operationId` (a string) and `baseRevision` (a number or null). */
export function readOperation(body: Readonly<Record<string, unknown>>): {
  readonly operationId?: string;
  readonly baseRevision?: number | null;
} {
  return {
    operationId: typeof body.operationId === "string" ? body.operationId : undefined,
    baseRevision: parseOptionalBaseRevision(body.baseRevision),
  };
}

/** An optional array of strings, or a thrown 400 "<field> must be an array of strings.". */
export function stringArray(value: unknown, field: string): string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || !value.every((entry) => typeof entry === "string")) {
    reject(400, `${field} must be an array of strings.`);
  }
  return value;
}

/** A Media Asset upload body: multipart/form-data with a `file` field, or a thrown 415/400. */
export async function mediaUploadForm(
  request: Request,
): Promise<{ readonly form: FormData; readonly file: File }> {
  const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
  if (!contentType.includes("multipart/form-data")) {
    reject(415, "Media Asset uploads must use multipart/form-data with a file field.");
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return reject(400, "Invalid multipart/form-data upload payload.");
  }
  const file = form.get("file");
  if (!(file instanceof File)) reject(400, 'A "file" upload field is required.');
  return { form, file };
}

interface AppApiOperationBase<P extends string, G extends AppApiGate, I> {
  readonly method: AppApiMethod;
  /** The TanStack route ID, e.g. "/api/collection/decks/$deckId". */
  readonly path: P;
  readonly gate: G;
  /** Defaults to true for every method except GET, HEAD and OPTIONS; always false for `none`. */
  readonly verifyOrigin?: boolean;
  /** Runs after the gate and before `parse` reads the body (the offline sync owner check, 412). */
  readonly guard?: (caller: AppApiCaller<G>, request: Request) => Response | null;
  parse(request: AppApiRequest, caller: AppApiCaller<G>): I | Promise<I>;
}

/** The erased form the pipeline runs: `serve` parses, runs, and responds. */
export interface AppApiOperation<P extends string = string> {
  readonly method: AppApiMethod;
  readonly path: P;
  readonly gate: AppApiGate;
  readonly verifyOrigin: boolean;
  readonly guard?: (caller: AppApiCaller<AppApiGate>, request: Request) => Response | null;
  serve(caller: AppApiCaller<AppApiGate>, request: AppApiRequest): Promise<Response>;
}

/**
 * A view a mutation re-reads after it succeeded, under its own key: `overview`,
 * `noteTypesOverview` ("noteTypes"), `trash`, or `noteDetail`.
 */
export type AppApiView = "overview" | "noteTypes" | "trash" | { readonly noteDetail: string };

type SessionGate = "session" | "admin";

function erase<P extends string, G extends AppApiGate, I>(
  op: AppApiOperationBase<P, G, I>,
  respond: (caller: AppApiCaller<G>, input: I) => Response | Promise<Response>,
): AppApiOperation<P> {
  // A `none` operation admits no one, so it has no origin to verify.
  const verifyOrigin =
    op.gate !== "none" &&
    (op.verifyOrigin ?? !(op.method === "GET" || op.method === "HEAD" || op.method === "OPTIONS"));
  const guard = op.guard as AppApiOperation["guard"];
  return Object.freeze({
    method: op.method,
    path: op.path,
    gate: op.gate,
    verifyOrigin,
    ...(guard ? { guard } : {}),
    async serve(caller: AppApiCaller<AppApiGate>, request: AppApiRequest) {
      const typed = caller as AppApiCaller<G>;
      return respond(typed, await op.parse(request, typed));
    },
  });
}

/** A read: 200 `{ [key]: data }` (or `data` itself when `key` is null), else `{ error }`. */
export function queryOp<const P extends string, G extends SessionGate, I, T>(
  op: AppApiOperationBase<P, G, I> & {
    readonly run: (
      caller: AppApiCaller<G>,
      input: I,
    ) => CollectionQueryResult<T> | Promise<CollectionQueryResult<T>>;
    readonly key: string | null;
  },
): AppApiOperation<P> {
  return erase(op, async (caller, input) => {
    const result = await op.run(caller, input);
    if (!result.ok) return jsonNoStore({ error: result.error }, result.status);
    return jsonNoStore(op.key === null ? result.data : { [op.key]: result.data }, 200);
  });
}

/**
 * A Collection write. A failure answers `commandErrorResponse` (`error`, `code`, and any
 * `currentRevision` and `impact`). Success answers `{ ...body, receipt, ...views }` with
 * `status` ("result": the service's, 201 for a new create and 200 for a replay).
 */
export function mutationOp<const P extends string, I, T>(
  op: AppApiOperationBase<P, "session", I> & {
    readonly run: (
      caller: AppApiCaller<"session">,
      input: I,
    ) => CollectionMutationResult<T> | Promise<CollectionMutationResult<T>>;
    /** Members before `receipt`. */
    readonly body: (data: T, input: I) => Record<string, unknown>;
    readonly status: 200 | "result";
    /** Views re-read after a success, in this order. */
    readonly views?: (input: I) => readonly AppApiView[];
  },
): AppApiOperation<P> {
  return erase(op, async (caller, input) => {
    const result = await op.run(caller, input);
    if (!result.ok) return commandErrorResponse(result);
    return jsonNoStore(
      {
        ...op.body(result.data, input),
        receipt: result.receipt,
        ...readViews(caller, op.views?.(input) ?? []),
      },
      op.status === "result" ? result.status : op.status,
    );
  });
}

/** An operation that builds its own response (headers, bare bodies, forwarded runtime calls). */
export function customOp<const P extends string, G extends AppApiGate, I>(
  op: AppApiOperationBase<P, G, I> & {
    readonly handle: (caller: AppApiCaller<G>, input: I) => Response | Promise<Response>;
  },
): AppApiOperation<P> {
  return erase(op, op.handle);
}

function readViews(
  caller: AppApiCaller<"session">,
  views: readonly AppApiView[],
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const view of views) {
    if (view === "overview") {
      const overview = caller.collection.getCollectionOverview();
      if (overview.ok) out.overview = overview.data;
    } else if (view === "noteTypes") {
      const noteTypes = caller.collection.getNoteTypesOverview();
      if (noteTypes.ok) out.noteTypesOverview = noteTypes.data;
    } else if (view === "trash") {
      const trash = caller.collection.getCollectionTrash();
      if (trash.ok) out.trash = trash.data;
    } else {
      const detail = caller.collection.getNoteDetail(view.noteDetail);
      if (detail.ok) out.noteDetail = detail.data;
    }
  }
  return out;
}
