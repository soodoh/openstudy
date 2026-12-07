import { API_SCOPES, type ApiScope, grantsApiScope } from "@openstudy/domain";
import type {
  OpenApiDocument,
  OpenApiHeader,
  OpenApiOperation,
  OpenApiParameter,
  OpenApiPathItem,
  OpenApiReference,
  OpenApiResponse,
  OpenApiResponses,
  OpenApiSchema,
} from "./openapi-types";
import type { PublicApiOperation, UnauthenticatedPublicApiOperation } from "./operation";
import {
  insufficientScopeProblem,
  internalErrorProblem,
  notFoundProblem,
  PROBLEM_CONTENT_TYPE,
  PUBLIC_API_PROBLEMS,
  PublicApiProblem,
  type PublicApiProblemCode,
  problemBody,
  problemTypeUri,
  rateLimitedProblem,
  unauthorizedProblem,
} from "./problem";
import { jsonResponse } from "./responses";

/**
 * The `/api/v1` major version. It changes only with a breaking API change and is
 * independent of OpenStudy release versions (`info.version` is the API version).
 */
export const PUBLIC_API_VERSION = "1.0.0";

const SECURITY_SCHEME = "personalAccessToken";
const JSON_CONTENT_TYPE = "application/json";

/** A named schema in `components.schemas`, e.g. `schemaRef("Deck")`. */
export function schemaRef(name: string): OpenApiReference {
  return { $ref: `#/components/schemas/${name}` };
}

function headerRef(name: string): OpenApiReference {
  return { $ref: `#/components/headers/${name}` };
}

function responseRef(name: string): OpenApiReference {
  return { $ref: `#/components/responses/${name}` };
}

/** The description sentence for a resource `/api/v1` only reads, e.g. `"Note Type"`. */
export function readOnlyResourceNote(resource: string): string {
  return `${resource}s are read-only in \`/api/v1\`: \`POST\`, \`PATCH\`, \`PUT\`, and \`DELETE\` on ${resource} paths return \`405 method_not_allowed\` with \`Allow: GET\`. Manage ${resource}s in the OpenStudy app.`;
}

/** Documents a `{name}` path segment as an opaque OpenStudy ID. */
export function idPathParameter(name: string, description: string): OpenApiParameter {
  return {
    name,
    in: "path",
    required: true,
    description,
    schema: { type: "string", minLength: 1 },
  };
}

/**
 * A `200` (or other status) JSON resource that carries its strong `ETag` (`resourceResponse`).
 * Creates pass `status: 201` and `location: true` to document the `Location` header.
 */
export function documentResource(init: {
  readonly description: string;
  readonly schema: OpenApiSchema;
  readonly example: unknown;
  readonly status?: number;
  readonly location?: boolean;
  /** Optional success headers by `components.headers` name, e.g. `Idempotent-Replayed`. */
  readonly optionalHeaders?: readonly string[];
}): OpenApiResponses {
  const optional = Object.fromEntries(
    (init.optionalHeaders ?? []).map((name) => {
      const shared = COMPONENT_HEADERS[name];
      if (!shared) throw new Error(`Document the ${name} header in COMPONENT_HEADERS.`);
      return [name, { ...shared, required: false }];
    }),
  );
  return {
    [String(init.status ?? 200)]: {
      description: init.description,
      headers: {
        ETag: headerRef("ETag"),
        ...(init.location ? { Location: headerRef("Location") } : {}),
        ...optional,
      },
      content: {
        [JSON_CONTENT_TYPE]: {
          schema: init.schema,
          examples: { default: { value: init.example } },
        },
      },
    },
  };
}

/** A JSON body without an `ETag` (`jsonResponse`), such as a list page. */
export function documentJson(init: {
  readonly description: string;
  readonly schema: OpenApiSchema;
  readonly example: unknown;
  readonly status?: number;
}): OpenApiResponses {
  return {
    [String(init.status ?? 200)]: {
      description: init.description,
      content: {
        [JSON_CONTENT_TYPE]: {
          schema: init.schema,
          examples: { default: { value: init.example } },
        },
      },
    },
  };
}

function pascalCase(code: string): string {
  return code
    .split("_")
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("");
}

/** The `components.schemas` name of one problem code, e.g. `NotFoundProblem`. */
export function problemSchemaName(code: PublicApiProblemCode): string {
  return `${pascalCase(code)}Problem`;
}

/**
 * Shared response headers (`components.headers`). Add one here before a response or a
 * problem sets a new header (e.g. `Location`, `Retry-After`).
 */
const COMPONENT_HEADERS: Readonly<Record<string, OpenApiHeader>> = {
  "Cache-Control": {
    description: "Every `/api/v1` response is `no-store`.",
    required: true,
    schema: { type: "string", const: "no-store" },
  },
  ETag: {
    description:
      "Strong entity tag: a hash of the resource's public representation. It changes whenever that representation changes.",
    required: true,
    schema: { type: "string", pattern: '^"[A-Za-z0-9_-]{43}"$' },
  },
  "WWW-Authenticate": {
    description:
      'RFC 6750 Bearer challenge. `Bearer realm="openstudy"` when no credential was sent; `error="invalid_token"` when one was rejected; `error="insufficient_scope"` with the missing `scope` on `403`.',
    required: true,
    schema: { type: "string", pattern: '^Bearer realm="openstudy"' },
  },
  Location: {
    description: "The path of the created resource, e.g. `/api/v1/decks/{id}`.",
    required: true,
    schema: { type: "string", pattern: "^/api/v1/" },
  },
  "Idempotent-Replayed": {
    description:
      "`true` when this response replays the recorded outcome of an earlier request with the same `Idempotency-Key`; absent otherwise.",
    required: true,
    schema: { type: "string", const: "true" },
  },
  Allow: {
    description: "The methods the path supports.",
    required: true,
    schema: { type: "string", pattern: "^(GET|POST|PATCH|DELETE)(, (GET|POST|PATCH|DELETE))*$" },
  },
  "Retry-After": {
    description:
      "Whole seconds to wait before retrying; a request sent after that long fits the User's rate limit again.",
    required: true,
    schema: { type: "string", pattern: "^[1-9][0-9]*$" },
  },
};

/** Response headers a problem may set, mapped to their `components.headers` entry. */
const PROBLEM_HEADER_COMPONENTS: Readonly<Record<string, string>> = {
  "www-authenticate": "WWW-Authenticate",
  allow: "Allow",
  "retry-after": "Retry-After",
};

/**
 * Documents the problem responses an operation can return, from real problem values
 * (e.g. `documentProblems(notFoundProblem())`): one response per status, the code's
 * schema, the exact body as an example, and any headers the problem sets.
 */
export function documentProblems(...problems: readonly PublicApiProblem[]): OpenApiResponses {
  const byStatus = new Map<number, PublicApiProblem[]>();
  for (const problem of problems) {
    const status = PUBLIC_API_PROBLEMS[problem.code].status;
    byStatus.set(status, [...(byStatus.get(status) ?? []), problem]);
  }
  const responses: Record<string, OpenApiResponse> = {};
  for (const [status, group] of byStatus) {
    const codes = [...new Set(group.map((problem) => problem.code))];
    const headerNames = [...new Set(group.flatMap((problem) => Object.keys(problem.headers)))];
    const headers: Record<string, OpenApiHeader | OpenApiReference> = {};
    for (const name of headerNames) {
      const component = PROBLEM_HEADER_COMPONENTS[name.toLowerCase()];
      const shared = component ? COMPONENT_HEADERS[component] : undefined;
      if (!component || !shared) {
        throw new Error(`Document the ${name} header in PROBLEM_HEADER_COMPONENTS.`);
      }
      const always = group.every((problem) => name in problem.headers);
      headers[component] = always ? headerRef(component) : { ...shared, required: false };
    }
    const examples: Record<string, { value: unknown }> = {};
    for (const [index, problem] of group.entries()) {
      const key = examples[problem.code] ? `${problem.code}_${index}` : problem.code;
      examples[key] = { value: problemBody(problem) };
    }
    const schemas = codes.map((code) => schemaRef(problemSchemaName(code)));
    responses[String(status)] = {
      description: codes
        .map((code) => `\`${code}\`: ${PUBLIC_API_PROBLEMS[code].description}`)
        .join("\n\n"),
      ...(headerNames.length > 0 ? { headers } : {}),
      content: {
        [PROBLEM_CONTENT_TYPE]: {
          schema: schemas.length === 1 ? (schemas[0] as OpenApiReference) : { oneOf: schemas },
          examples,
        },
      },
    };
  }
  return responses;
}

function problemSchemas(): Record<string, OpenApiSchema> {
  const codes = Object.keys(PUBLIC_API_PROBLEMS) as PublicApiProblemCode[];
  const schemas: Record<string, OpenApiSchema> = {
    Problem: {
      type: "object",
      description:
        "RFC 9457 problem details. Branch on `code`, never on `title` or `detail`. `type` is a stable URN, not a link. Some codes add extension members.",
      required: ["type", "title", "status", "detail", "code"],
      properties: {
        type: { type: "string", pattern: "^urn:openstudy:problem:[a-z_]+$" },
        title: { type: "string" },
        status: { type: "integer", minimum: 400, maximum: 599 },
        detail: { type: "string" },
        code: { type: "string", enum: codes },
      },
    },
  };
  for (const code of codes) {
    const definition: (typeof PUBLIC_API_PROBLEMS)[PublicApiProblemCode] =
      PUBLIC_API_PROBLEMS[code];
    const members = "members" in definition ? definition.members : undefined;
    schemas[problemSchemaName(code)] = {
      description: definition.description,
      allOf: [
        schemaRef("Problem"),
        {
          type: "object",
          ...(members ? { required: members.required } : {}),
          properties: {
            type: { const: problemTypeUri(code) },
            title: { const: definition.title },
            status: { const: definition.status },
            code: { const: code },
            ...(members?.properties ?? {}),
          },
        },
      ],
    };
  }
  return schemas;
}

function impliedBy(required: ApiScope): ApiScope[] {
  return API_SCOPES.filter((scope) => scope !== required && grantsApiScope([scope], required));
}

function scopeNote(scopes: readonly ApiScope[]): string {
  if (scopes.length === 0) return "";
  const lines = scopes.map((scope) => {
    const implied = impliedBy(scope);
    return implied.length > 0
      ? `- \`${scope}\` (also granted by ${implied.map((other) => `\`${other}\``).join(" or ")})`
      : `- \`${scope}\``;
  });
  return ["Required scopes:", ...lines].join("\n");
}

function withCacheControl(
  responses: OpenApiResponses,
): Record<string, OpenApiResponse | OpenApiReference> {
  const entries = Object.entries(responses)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([status, response]): [string, OpenApiResponse | OpenApiReference] => {
      if ("$ref" in response) return [status, response];
      return [
        status,
        {
          ...response,
          headers: { "Cache-Control": headerRef("Cache-Control"), ...response.headers },
        },
      ];
    });
  return Object.fromEntries(entries);
}

function documentOperation(operation: PublicApiOperation): OpenApiOperation {
  const doc = operation.openapi;
  if (operation.authentication === "none") {
    return {
      ...doc,
      operationId: operation.operationId,
      security: [],
      "x-required-scopes": [],
      responses: withCacheControl({ 500: responseRef("InternalError"), ...doc.responses }),
    };
  }
  const scopes = operation.requiredScopes;
  return {
    ...doc,
    operationId: operation.operationId,
    description: [doc.description, scopeNote(scopes)].filter(Boolean).join("\n\n"),
    security: [{ [SECURITY_SCHEME]: [...scopes] }],
    "x-required-scopes": [...scopes],
    responses: withCacheControl({
      401: responseRef("Unauthorized"),
      ...(scopes.length > 0 ? documentProblems(insufficientScopeProblem(scopes)) : {}),
      429: responseRef("RateLimited"),
      500: responseRef("InternalError"),
      ...doc.responses,
    }),
  };
}

function singleProblemResponse(problem: PublicApiProblem): OpenApiResponse {
  const [response] = Object.values(withCacheControl(documentProblems(problem)));
  return response as OpenApiResponse;
}

const API_DESCRIPTION = `The OpenStudy public REST/JSON API for one User's Collection.

**Versioning.** The API major version is the \`/api/v1\` path prefix and \`info.version\` (${PUBLIC_API_VERSION}). It is independent of the OpenStudy release version: app releases do not change it, and only a breaking API change starts \`/api/v2\`.

**Authentication.** Send a personal access token as \`Authorization: Bearer <token>\`. Browser session cookies never authenticate \`/api/v1\`. Each operation lists the scopes it requires; \`write\` and \`delete\` each also grant \`read\` on the same resource only.

**Errors.** Every error is RFC 9457 \`application/problem+json\` with a stable \`code\`. Route resolution happens before authentication: an unknown path is \`404 not_found\` and an unsupported method on a known path is \`405 method_not_allowed\` with \`Allow\`. Scope checks (\`403\`) happen before the target is looked up. While the Instance is starting or stopping, any path may return \`503 service_unavailable\`.

**Rate limits.** Requests are limited per User across all of the User's tokens. Each Instance operator configures the limits; the defaults are 120 requests per minute, of which at most 10 may be Media Asset uploads, but clients must not rely on any particular limit. A throttled request is \`429 rate_limited\` with \`Retry-After\` in seconds and is not counted.

**Caching.** Every response is \`Cache-Control: no-store\`.

**Pagination.** List operations return \`{ items, nextCursor }\`, oldest first by \`createdAt\` and then \`id\`. \`limit\` is 1–100 (default 50). Pass \`nextCursor\` back as \`cursor\` until it is null. Cursors are opaque and work only with the same list, filters, and Collection that issued them; anything else is \`422 validation_failed\`. Paging is not a snapshot: an item created or removed while paging may or may not appear, but every item present throughout appears exactly once. Unknown or repeated query parameters are \`422 validation_failed\`. A filter naming an ID that is not in the Collection matches nothing (an empty page), never \`404\`.`;

function securitySchemeDescription(): string {
  return [
    "A personal access token created in OpenStudy settings, sent as a Bearer credential. Scopes are Collection-wide `<resource>:<action>` grants with no wildcards; `write` and `delete` each imply `read` on the same resource only, and `write` does not imply `delete`.",
    "",
    `Scopes: ${API_SCOPES.map((scope) => `\`${scope}\``).join(", ")}.`,
  ].join("\n");
}

/** Schema groups exported by resource modules (e.g. `deckSchemas`), merged into `components.schemas`. */
export type PublicApiSchemaGroup = Readonly<Record<string, OpenApiSchema>>;

/** Builds the served OpenAPI 3.1 document from the registered operations and their schemas. */
export function buildPublicApiOpenApiDocument(
  operations: readonly PublicApiOperation[],
  schemaGroups: readonly PublicApiSchemaGroup[],
): OpenApiDocument {
  const schemas: Record<string, OpenApiSchema> = {
    ApiScope: {
      type: "string",
      description: "A personal access token scope.",
      enum: [...API_SCOPES],
    },
    ...problemSchemas(),
  };
  for (const group of schemaGroups) {
    for (const [name, schema] of Object.entries(group)) {
      if (name in schemas) throw new Error(`Duplicate public API schema: ${name}`);
      schemas[name] = schema;
    }
  }

  const paths: Record<string, OpenApiPathItem> = {};
  const tags: string[] = [];
  for (const operation of operations) {
    const method = operation.method.toLowerCase() as keyof OpenApiPathItem;
    paths[operation.path] = { ...paths[operation.path], [method]: documentOperation(operation) };
    for (const tag of operation.openapi.tags) if (!tags.includes(tag)) tags.push(tag);
  }

  return {
    openapi: "3.1.0",
    info: {
      title: "OpenStudy API",
      version: PUBLIC_API_VERSION,
      description: API_DESCRIPTION,
      license: { name: "AGPL-3.0-only", identifier: "AGPL-3.0-only" },
    },
    servers: [{ url: "/api/v1", description: "This OpenStudy Instance" }],
    tags: tags.map((name) => ({ name })),
    security: [{ [SECURITY_SCHEME]: [] }],
    paths,
    components: {
      securitySchemes: {
        [SECURITY_SCHEME]: {
          type: "http",
          scheme: "bearer",
          description: securitySchemeDescription(),
        },
      },
      schemas,
      headers: COMPONENT_HEADERS,
      responses: {
        Unauthorized: singleProblemResponse(unauthorizedProblem(true)),
        NotFound: singleProblemResponse(notFoundProblem()),
        MethodNotAllowed: singleProblemResponse(
          new PublicApiProblem("method_not_allowed", {
            detail: "This resource supports GET.",
            headers: { allow: "GET" },
          }),
        ),
        RateLimited: singleProblemResponse(rateLimitedProblem(30, false)),
        InternalError: singleProblemResponse(internalErrorProblem()),
      },
    },
  };
}

/**
 * The operations the pipeline serves: `operations` plus `GET /openapi.json`, and the
 * document describing exactly those (the document describes itself too).
 */
export function withOpenApiDocument(
  operations: readonly PublicApiOperation[],
  schemaGroups: readonly PublicApiSchemaGroup[],
): { readonly operations: readonly PublicApiOperation[]; readonly document: OpenApiDocument } {
  const served = [...operations, openApiDocumentOperation(() => document)];
  const document = buildPublicApiOpenApiDocument(served, schemaGroups);
  return { operations: served, document };
}

/** `GET /openapi.json`: serves the document without credentials. */
function openApiDocumentOperation(
  document: () => OpenApiDocument,
): UnauthenticatedPublicApiOperation {
  return {
    operationId: "getOpenApiDocument",
    method: "GET",
    path: "/openapi.json",
    authentication: "none",
    openapi: {
      summary: "Get this OpenAPI document",
      description: "The OpenAPI 3.1 description of `/api/v1`. No credentials are required.",
      tags: ["Meta"],
      responses: documentJson({
        description: "The OpenAPI 3.1 document.",
        schema: {
          type: "object",
          required: ["openapi", "info", "paths"],
          properties: { openapi: { type: "string", pattern: "^3\\.1\\." } },
        },
        example: {
          openapi: "3.1.0",
          info: { title: "OpenStudy API", version: PUBLIC_API_VERSION },
          paths: {},
        },
      }),
    },
    handle() {
      return jsonResponse(document());
    },
  };
}
