/**
 * The subset of OpenAPI 3.1 the `/api/v1` document uses. The document is written by hand
 * as typed objects (no schema or codegen library); `contract.test.ts` validates it against
 * the official OpenAPI 3.1 schema and checks recorded responses against it.
 */

export interface OpenApiReference {
  readonly $ref: string;
}

/** An OpenAPI 3.1 Schema Object, i.e. JSON Schema 2020-12. */
export type OpenApiSchema = OpenApiReference | { readonly [keyword: string]: unknown };

export interface OpenApiExample {
  readonly summary?: string;
  readonly description?: string;
  readonly value: unknown;
}

export interface OpenApiMediaType {
  readonly schema: OpenApiSchema;
  readonly examples?: Readonly<Record<string, OpenApiExample>>;
  /** Per-part details of a `multipart/form-data` body, keyed by part name. */
  readonly encoding?: Readonly<Record<string, OpenApiEncoding>>;
}

export interface OpenApiEncoding {
  /** The allowed `Content-Type` values of the part, comma-separated. */
  readonly contentType?: string;
}

export interface OpenApiHeader {
  readonly description: string;
  readonly required?: boolean;
  readonly schema: OpenApiSchema;
}

export interface OpenApiResponse {
  readonly description: string;
  readonly headers?: Readonly<Record<string, OpenApiHeader | OpenApiReference>>;
  /** Keyed by media type, e.g. `application/json` or `application/problem+json`. */
  readonly content?: Readonly<Record<string, OpenApiMediaType>>;
}

export interface OpenApiParameter {
  readonly name: string;
  readonly in: "path" | "query" | "header";
  readonly description: string;
  readonly required?: boolean;
  readonly schema: OpenApiSchema;
  readonly example?: unknown;
}

export interface OpenApiRequestBody {
  readonly description?: string;
  readonly required?: boolean;
  readonly content: Readonly<Record<string, OpenApiMediaType>>;
}

/** Response status keys: an exact code (`"200"`) or a range (`"4XX"`). */
export type OpenApiResponses = Readonly<Record<string, OpenApiResponse | OpenApiReference>>;

/**
 * What an operation documents about itself, next to its handler. The document builder
 * adds `operationId`, security, required-scope notes, and the pipeline's own responses
 * (`401`, `403`, `500`), so operations list only their success and handler-specific errors.
 */
export interface PublicApiOperationDoc {
  readonly summary: string;
  readonly description?: string;
  /** Groups the operation, usually the resource name (e.g. `Decks`). */
  readonly tags: readonly string[];
  /** Must declare every `{param}` in the path template as `in: "path"`. */
  readonly parameters?: readonly OpenApiParameter[];
  readonly requestBody?: OpenApiRequestBody;
  readonly responses: OpenApiResponses;
}

export interface OpenApiOperation extends PublicApiOperationDoc {
  readonly operationId: string;
  readonly security: readonly Readonly<Record<string, readonly string[]>>[];
  readonly "x-required-scopes": readonly string[];
}

export type OpenApiPathItem = Partial<
  Record<"get" | "post" | "patch" | "delete", OpenApiOperation>
>;

export interface OpenApiDocument {
  readonly openapi: "3.1.0";
  readonly info: {
    readonly title: string;
    readonly version: string;
    readonly description: string;
    readonly license: { readonly name: string; readonly identifier: string };
  };
  readonly servers: readonly { readonly url: string; readonly description: string }[];
  readonly tags: readonly { readonly name: string }[];
  readonly security: readonly Readonly<Record<string, readonly string[]>>[];
  readonly paths: Readonly<Record<string, OpenApiPathItem>>;
  readonly components: {
    readonly securitySchemes: Readonly<Record<string, unknown>>;
    readonly schemas: Readonly<Record<string, OpenApiSchema>>;
    readonly responses: Readonly<Record<string, OpenApiResponse>>;
    readonly headers: Readonly<Record<string, OpenApiHeader>>;
  };
}
