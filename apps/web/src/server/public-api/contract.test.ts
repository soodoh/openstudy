import { afterEach, describe, expect, test } from "bun:test";
import { ALLOWED_MEDIA_MIME_TYPES } from "@openstudy/domain";
import { Validator } from "@seriousme/openapi-schema-validator";
import { withOpenApiDocument } from "./openapi";
import { createOpenApiContract, type PublicApiExchange } from "./openapi-contract";
import type { OpenApiDocument } from "./openapi-types";
import type { PublicApiOperation } from "./operation";
import { PUBLIC_API_OPERATIONS, PUBLIC_API_SCHEMAS } from "./operations";
import {
  createPublicApiHarnessTracker,
  expectPublicApiContract,
  PUBLIC_API_TEST_ORIGIN,
  type PublicApiHarness,
} from "./test-harness";

const harnesses = createPublicApiHarnessTracker("openstudy-public-api-contract-");

afterEach(() => {
  harnesses.cleanup();
});

async function servedDocument(harness: PublicApiHarness): Promise<OpenApiDocument> {
  const response = await harness.request("/openapi.json");
  expect(response.status).toBe(200);
  return (await response.json()) as OpenApiDocument;
}

const DECK_BODY = {
  id: "deck-cells",
  name: "Cells",
  parentDeckId: null,
  deckPresetId: "preset-default",
  isDefault: false,
  createdAt: "2026-03-04T05:06:07.000Z",
  updatedAt: "2026-03-04T05:06:07.000Z",
};

const DECK_HEADERS = {
  "content-type": "application/json; charset=utf-8",
  "cache-control": "no-store",
  etag: '"q1w2e3r4t5y6u7i8o9p0a1s2d3f4g5h6j7k8l9z0x1c"',
};

const NOT_FOUND_BODY = {
  type: "urn:openstudy:problem:not_found",
  title: "Not found",
  status: 404,
  detail: "The requested resource does not exist in this Collection.",
  code: "not_found",
};

const PROBLEM_HEADERS = {
  "content-type": "application/problem+json",
  "cache-control": "no-store",
};

function exchange(overrides: Partial<PublicApiExchange> = {}): PublicApiExchange {
  return {
    method: "GET",
    path: "/decks/deck-cells",
    status: 200,
    headers: new Headers(DECK_HEADERS),
    body: JSON.stringify(DECK_BODY),
    ...overrides,
  };
}

describe("GET /api/v1/openapi.json", () => {
  test("serves a valid OpenAPI 3.1 document without credentials", async () => {
    const harness = await harnesses.start();

    const response = await harness.request("/openapi.json");

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json; charset=utf-8");
    const document = await response.json();
    expect(document.openapi).toStartWith("3.1.");
    const result = await new Validator().validate(document);
    expect(result.errors).toBeUndefined();
    expect(result.valid).toBe(true);
  });
});

describe("the OpenAPI document", () => {
  test("every served /api/v1 operation is documented, and nothing else is", async () => {
    const harness = await harnesses.start();
    const contract = createOpenApiContract(await servedDocument(harness));
    const { operations } = withOpenApiDocument(PUBLIC_API_OPERATIONS, PUBLIC_API_SCHEMAS);

    expect(contract.checkOperationCoverage(operations)).toEqual([]);
  });

  test("the coverage check fails for a route without a documented operation", async () => {
    const harness = await harnesses.start();
    const contract = createOpenApiContract(await servedDocument(harness));
    const { operations } = withOpenApiDocument(PUBLIC_API_OPERATIONS, PUBLIC_API_SCHEMAS);
    const undocumented = {
      operationId: "listWidgets",
      method: "GET",
      path: "/widgets",
      requiredScopes: ["decks:read"],
    };

    expect(contract.checkOperationCoverage([...operations, undocumented])).toEqual([
      "GET /widgets (listWidgets) is served but not documented",
    ]);
    expect(
      contract.checkOperationCoverage(operations.filter((op) => op.operationId !== "getDeck")),
    ).toEqual(["GET /decks/{id} is documented but not served"]);
  });

  test("the coverage check fails when path parameters or scopes drift from the route", () => {
    const deck = PUBLIC_API_OPERATIONS.find((op) => op.operationId === "getDeck");
    if (!deck || deck.authentication === "none") throw new Error("getDeck is not registered");
    const drifted: PublicApiOperation = {
      ...deck,
      openapi: { ...deck.openapi, parameters: [] },
    };
    const withoutParameter = withOpenApiDocument([drifted], PUBLIC_API_SCHEMAS);
    const documented = withOpenApiDocument([deck], PUBLIC_API_SCHEMAS);

    expect(
      createOpenApiContract(withoutParameter.document).checkOperationCoverage(
        withoutParameter.operations,
      ),
    ).toEqual(["GET /decks/{id} declares path parameters [], template has [id]"]);
    expect(
      createOpenApiContract(documented.document).checkOperationCoverage(
        documented.operations.map((op) =>
          op.operationId === "getDeck" ? { ...op, requiredScopes: ["decks:write"] } : op,
        ),
      ),
    ).toEqual(["GET /decks/{id} documents scopes [decks:read], requires [decks:write]"]);
  });

  test("every documented example matches its own schema", async () => {
    const harness = await harnesses.start();
    const contract = createOpenApiContract(await servedDocument(harness));

    expect(contract.checkDocumentExamples()).toEqual([]);
  });

  test("states that the API major version is independent of the app release version", async () => {
    const harness = await harnesses.start();
    const document = await servedDocument(harness);

    expect(document.info.version).toBe("1.0.0");
    expect(document.servers).toEqual([{ url: "/api/v1", description: expect.any(String) }]);
    expect(document.info.description).toContain(
      "It is independent of the OpenStudy release version",
    );
  });

  test("documents the Bearer scheme, scope vocabulary, and the problem schema", async () => {
    const harness = await harnesses.start();
    const document = await servedDocument(harness);

    expect(document.components.securitySchemes.personalAccessToken).toMatchObject({
      type: "http",
      scheme: "bearer",
    });
    expect(document.components.schemas.ApiScope).toMatchObject({
      enum: expect.arrayContaining(["decks:read", "decks:write", "decks:delete", "media:read"]),
    });
    expect(document.components.schemas.Problem).toMatchObject({
      required: ["type", "title", "status", "detail", "code"],
    });
    expect(document.paths["/openapi.json"]?.get?.security).toEqual([]);
  });

  test("every authenticated operation documents the 429 rate_limited problem with Retry-After", async () => {
    const harness = await harnesses.start();
    const document = await servedDocument(harness);
    const rateLimited = document.components.responses.RateLimited;
    expect(rateLimited?.headers?.["Retry-After"]).toEqual({
      $ref: "#/components/headers/Retry-After",
    });
    const example = Object.values(
      rateLimited?.content?.["application/problem+json"]?.examples ?? {},
    )[0]?.value as { code?: string } | undefined;
    expect(example?.code).toBe("rate_limited");
    expect(document.components.schemas.RateLimitedProblem).toBeDefined();
    const description = (document.components.schemas.RateLimitedProblem as { description?: string })
      .description;
    expect(description).toContain("OPENSTUDY_API_RATE_LIMIT_PER_MIN");
    expect(description).toContain("OPENSTUDY_API_UPLOAD_RATE_LIMIT_PER_MIN");

    const operations = Object.entries(document.paths).flatMap(([path, item]) =>
      Object.entries(item ?? {}).map(([method, operation]) => ({ path, method, operation })),
    );
    expect(operations.length).toBe(PUBLIC_API_OPERATIONS.length + 1);
    for (const { path, method, operation } of operations) {
      const documented = operation?.responses["429"];
      if (path === "/openapi.json") {
        expect(documented).toBeUndefined();
      } else {
        expect({ path, method, documented }).toEqual({
          path,
          method,
          documented: { $ref: "#/components/responses/RateLimited" },
        });
      }
    }
  });

  test("GET /decks/{id} documents its scope and 200, 401, 403, and 404 with examples", async () => {
    const harness = await harnesses.start();
    const document = await servedDocument(harness);
    const getDeck = document.paths["/decks/{id}"]?.get;
    const resolve = (status: string) => {
      const response = getDeck?.responses[status];
      if (!response) return undefined;
      return "$ref" in response
        ? document.components.responses[response.$ref.replace("#/components/responses/", "")]
        : response;
    };
    const exampleCodes = (status: string) =>
      Object.values(resolve(status)?.content?.["application/problem+json"]?.examples ?? {}).map(
        (example) => (example.value as { code: string }).code,
      );

    expect(getDeck?.security).toEqual([{ personalAccessToken: ["decks:read"] }]);
    expect(getDeck?.["x-required-scopes"]).toEqual(["decks:read"]);
    expect(getDeck?.description).toContain("`decks:write`");
    expect(resolve("200")?.content?.["application/json"]?.examples?.default).toBeDefined();
    expect(Object.keys(resolve("200")?.headers ?? {})).toContain("ETag");
    expect(exampleCodes("401")).toEqual(["unauthorized"]);
    expect(Object.keys(resolve("401")?.headers ?? {})).toContain("WWW-Authenticate");
    expect(exampleCodes("403")).toEqual(["insufficient_scope"]);
    expect(exampleCodes("404")).toEqual(["not_found"]);
  });

  test("PATCH /decks/{id} documents If-Match, its body, and the shared 428 and 412 problems", async () => {
    const harness = await harnesses.start();
    const document = await servedDocument(harness);
    const patchDeck = document.paths["/decks/{id}"]?.patch;
    const response = (status: string) => {
      const documented = patchDeck?.responses[status];
      return documented && !("$ref" in documented) ? documented : undefined;
    };
    const problemSchema = (status: string) =>
      response(status)?.content?.["application/problem+json"]?.schema;
    const exampleCodes = (status: string) =>
      Object.values(response(status)?.content?.["application/problem+json"]?.examples ?? {}).map(
        (example) => (example.value as { code: string }).code,
      );

    expect(patchDeck?.operationId).toBe("patchDeck");
    expect(patchDeck?.security).toEqual([{ personalAccessToken: ["decks:write"] }]);
    expect(patchDeck?.parameters).toContainEqual(
      expect.objectContaining({ name: "If-Match", in: "header", required: true }),
    );
    expect(patchDeck?.requestBody?.content["application/json"]?.schema).toEqual({
      $ref: "#/components/schemas/DeckPatch",
    });
    expect(document.components.schemas.DeckPatch).toMatchObject({
      additionalProperties: false,
      properties: {
        name: expect.any(Object),
        parentDeckId: expect.any(Object),
        deckPresetId: expect.any(Object),
      },
    });
    expect(Object.keys(response("200")?.headers ?? {})).toContain("ETag");
    expect(problemSchema("428")).toEqual({
      $ref: "#/components/schemas/PreconditionRequiredProblem",
    });
    expect(problemSchema("412")).toEqual({
      $ref: "#/components/schemas/PreconditionFailedProblem",
    });
    expect(exampleCodes("422")).toContain("validation_failed");
    expect(exampleCodes("404")).toEqual(["not_found"]);
    expect(exampleCodes("413")).toEqual(["payload_too_large"]);
    expect(document.components.schemas.ValidationFailedProblem).toBeDefined();
  });

  test("PATCH /notes/{id} documents If-Match, its body, and the orphaning edit's confirmation", async () => {
    const harness = await harnesses.start();
    const document = await servedDocument(harness);
    const patchNote = document.paths["/notes/{id}"]?.patch;
    const response = (status: string) => {
      const documented = patchNote?.responses[status];
      return documented && !("$ref" in documented) ? documented : undefined;
    };
    const problemSchema = (status: string) =>
      response(status)?.content?.["application/problem+json"]?.schema;

    expect(patchNote?.operationId).toBe("patchNote");
    expect(patchNote?.security).toEqual([{ personalAccessToken: ["notes:write"] }]);
    expect(patchNote?.parameters).toContainEqual(
      expect.objectContaining({ name: "If-Match", in: "header", required: true }),
    );
    expect(patchNote?.requestBody?.content["application/json"]?.schema).toEqual({
      $ref: "#/components/schemas/NotePatch",
    });
    expect(document.components.schemas.NotePatch).toMatchObject({
      additionalProperties: false,
      properties: { fields: expect.any(Object), tags: expect.any(Object) },
    });
    expect(Object.keys(response("200")?.headers ?? {})).toContain("ETag");
    expect(problemSchema("409")).toEqual({
      oneOf: [
        { $ref: "#/components/schemas/ConfirmationRequiredProblem" },
        { $ref: "#/components/schemas/ConfirmationInvalidProblem" },
      ],
    });
    expect(patchNote?.parameters).toContainEqual(
      expect.objectContaining({ name: "OpenStudy-Confirmation", in: "header", required: false }),
    );
    expect(JSON.stringify(response("403"))).toContain("cards:delete");
    expect(document.components.schemas.OrphanConfirmationRequiredProblem).toBeUndefined();
    expect(problemSchema("428")).toEqual({
      $ref: "#/components/schemas/PreconditionRequiredProblem",
    });
    expect(problemSchema("412")).toEqual({
      $ref: "#/components/schemas/PreconditionFailedProblem",
    });
    expect(problemSchema("422")).toEqual({
      $ref: "#/components/schemas/ValidationFailedProblem",
    });
  });
});

describe("recorded /api/v1 exchanges against the contract", () => {
  test("a documented Deck read and its 404 match", async () => {
    const harness = await harnesses.start();
    const contract = createOpenApiContract(await servedDocument(harness));

    expect(contract.checkExchange(exchange())).toEqual([]);
    expect(
      contract.checkExchange(
        exchange({
          status: 404,
          headers: new Headers(PROBLEM_HEADERS),
          body: JSON.stringify(NOT_FOUND_BODY),
        }),
      ),
    ).toEqual([]);
  });

  test("a success response without its documented ETag fails", async () => {
    const harness = await harnesses.start();
    const contract = createOpenApiContract(await servedDocument(harness));
    const headers = new Headers(DECK_HEADERS);
    headers.delete("etag");

    expect(contract.checkExchange(exchange({ headers })).join("\n")).toContain("ETag");
  });

  test("a body that does not match the documented schema fails", async () => {
    const harness = await harnesses.start();
    const contract = createOpenApiContract(await servedDocument(harness));
    const { isDefault: _omitted, ...withoutIsDefault } = DECK_BODY;

    const missing = contract.checkExchange(exchange({ body: JSON.stringify(withoutIsDefault) }));
    const extra = contract.checkExchange(
      exchange({ body: JSON.stringify({ ...DECK_BODY, path: "Biology::Cells" }) }),
    );
    const badDate = contract.checkExchange(
      exchange({ body: JSON.stringify({ ...DECK_BODY, createdAt: "yesterday" }) }),
    );

    expect(missing.join("\n")).toContain("isDefault");
    expect(extra.join("\n")).toContain("path");
    expect(badDate.join("\n")).toContain("createdAt");
  });

  test("an undocumented status or content type fails", async () => {
    const harness = await harnesses.start();
    const contract = createOpenApiContract(await servedDocument(harness));

    expect(contract.checkExchange(exchange({ status: 409 })).join("\n")).toContain("409");
    expect(
      contract
        .checkExchange(
          exchange({ headers: new Headers({ ...DECK_HEADERS, "content-type": "text/html" }) }),
        )
        .join("\n"),
    ).toContain("text/html");
  });

  test("a 429 must carry Retry-After and the rate_limited code", async () => {
    const harness = await harnesses.start();
    const contract = createOpenApiContract(await servedDocument(harness));
    const rateLimited = {
      type: "urn:openstudy:problem:rate_limited",
      title: "Too many requests",
      status: 429,
      detail: "Too many requests for this User in the last minute. Retry after 12 seconds.",
      code: "rate_limited",
    };

    expect(
      contract.checkExchange(
        exchange({
          status: 429,
          headers: new Headers({ ...PROBLEM_HEADERS, "retry-after": "12" }),
          body: JSON.stringify(rateLimited),
        }),
      ),
    ).toEqual([]);
    expect(
      contract
        .checkExchange(
          exchange({
            status: 429,
            headers: new Headers(PROBLEM_HEADERS),
            body: JSON.stringify(rateLimited),
          }),
        )
        .join("\n"),
    ).toContain("Retry-After");
    expect(
      contract
        .checkExchange(
          exchange({
            status: 429,
            headers: new Headers({ ...PROBLEM_HEADERS, "retry-after": "0" }),
            body: JSON.stringify(rateLimited),
          }),
        )
        .join("\n"),
    ).toContain("Retry-After");
  });

  test("a problem whose code does not match its documented status fails", async () => {
    const harness = await harnesses.start();
    const contract = createOpenApiContract(await servedDocument(harness));

    const violations = contract.checkExchange(
      exchange({
        status: 404,
        headers: new Headers(PROBLEM_HEADERS),
        body: JSON.stringify({ ...NOT_FOUND_BODY, code: "unauthorized" }),
      }),
    );

    expect(violations.join("\n")).toContain("code");
  });

  test("every harness request is checked, so an API test fails on an undocumented response", async () => {
    const harness = await harnesses.start();
    const request = new Request(`${PUBLIC_API_TEST_ORIGIN}/api/v1/decks/deck-cells`);
    const headers = new Headers(DECK_HEADERS);
    headers.delete("etag");

    await expect(
      expectPublicApiContract(
        harness.runtime,
        request,
        new Response(JSON.stringify(DECK_BODY), { headers: DECK_HEADERS }),
      ),
    ).resolves.toBeUndefined();
    await expect(
      expectPublicApiContract(
        harness.runtime,
        request,
        new Response(JSON.stringify(DECK_BODY), { headers }),
      ),
    ).rejects.toThrow("GET /decks/deck-cells -> 200: missing required header ETag");
  });

  test("unrouted paths and methods must be the shared 404 and 405 problems", async () => {
    const harness = await harnesses.start();
    const contract = createOpenApiContract(await servedDocument(harness));
    const notFound = {
      headers: new Headers(PROBLEM_HEADERS),
      body: JSON.stringify(NOT_FOUND_BODY),
    };
    const methodNotAllowed = JSON.stringify({
      type: "urn:openstudy:problem:method_not_allowed",
      title: "Method not allowed",
      status: 405,
      detail: "This resource supports GET.",
      code: "method_not_allowed",
    });

    expect(
      contract.checkExchange(exchange({ path: "/widgets", status: 404, ...notFound })),
    ).toEqual([]);
    expect(
      contract.checkExchange(exchange({ path: "/widgets", status: 200 })).join("\n"),
    ).toContain("404");
    expect(
      contract.checkExchange(
        exchange({
          method: "PUT",
          path: "/openapi.json",
          status: 405,
          headers: new Headers({ ...PROBLEM_HEADERS, allow: "GET" }),
          body: methodNotAllowed,
        }),
      ),
    ).toEqual([]);
    expect(
      contract
        .checkExchange(
          exchange({
            method: "PUT",
            path: "/openapi.json",
            status: 405,
            headers: new Headers(PROBLEM_HEADERS),
            body: methodNotAllowed,
          }),
        )
        .join("\n"),
    ).toContain("Allow");
  });
});

describe("the list pagination contract", () => {
  test("GET /decks documents pagination and filter parameters, a DeckPage, and its 422", async () => {
    const harness = await harnesses.start();
    const document = await servedDocument(harness);
    const listDecks = document.paths["/decks"]?.get;
    const parameters = Object.fromEntries(
      (listDecks?.parameters ?? []).map((parameter) => [parameter.name, parameter]),
    );
    const ok = listDecks?.responses["200"];
    const invalid = listDecks?.responses["422"];

    expect(listDecks?.operationId).toBe("listDecks");
    expect(listDecks?.["x-required-scopes"]).toEqual(["decks:read"]);
    expect(Object.keys(parameters).sort()).toEqual(["cursor", "limit", "parent", "topLevel"]);
    expect(parameters.limit).toMatchObject({
      in: "query",
      schema: { type: "integer", minimum: 1, maximum: 100, default: 50 },
    });
    expect(parameters.cursor).toMatchObject({ in: "query", schema: { type: "string" } });
    expect(ok && "content" in ok ? ok.content?.["application/json"]?.schema : undefined).toEqual({
      $ref: "#/components/schemas/DeckPage",
    });
    expect(ok && "headers" in ok ? Object.keys(ok.headers ?? {}) : []).not.toContain("ETag");
    expect(
      invalid && "content" in invalid
        ? invalid.content?.["application/problem+json"]?.schema
        : undefined,
    ).toEqual({ $ref: "#/components/schemas/ValidationFailedProblem" });
    expect(document.components.schemas.DeckPage).toMatchObject({
      required: ["items", "nextCursor"],
      additionalProperties: false,
      properties: {
        items: { type: "array", maxItems: 100, items: { $ref: "#/components/schemas/Deck" } },
        nextCursor: { type: ["string", "null"] },
      },
    });
  });

  test("GET /notes documents its filters and a NotePage; GET /notes/{id} a Note with an ETag and 404", async () => {
    const harness = await harnesses.start();
    const document = await servedDocument(harness);
    const listNotes = document.paths["/notes"]?.get;
    const getNote = document.paths["/notes/{id}"]?.get;
    const parameters = Object.fromEntries(
      (listNotes?.parameters ?? []).map((parameter) => [parameter.name, parameter]),
    );
    const ok = listNotes?.responses["200"];
    const invalid = listNotes?.responses["422"];
    const item = getNote?.responses["200"];

    expect(listNotes?.operationId).toBe("listNotes");
    expect(listNotes?.["x-required-scopes"]).toEqual(["notes:read"]);
    expect(Object.keys(parameters).sort()).toEqual(["cursor", "limit", "noteType", "tag", "text"]);
    for (const name of ["noteType", "tag", "text"]) {
      expect(parameters[name]).toMatchObject({ in: "query", required: false });
    }
    expect(ok && "content" in ok ? ok.content?.["application/json"]?.schema : undefined).toEqual({
      $ref: "#/components/schemas/NotePage",
    });
    expect(
      invalid && "content" in invalid
        ? invalid.content?.["application/problem+json"]?.schema
        : undefined,
    ).toEqual({ $ref: "#/components/schemas/ValidationFailedProblem" });
    expect(getNote?.operationId).toBe("getNote");
    expect(getNote?.["x-required-scopes"]).toEqual(["notes:read"]);
    expect(item && "headers" in item ? Object.keys(item.headers ?? {}) : []).toContain("ETag");
    expect(getNote?.responses["404"]).toBeDefined();
    expect(document.components.schemas.Note).toMatchObject({
      additionalProperties: false,
      required: ["id", "noteTypeId", "fields", "tags", "cardIds", "createdAt", "updatedAt"],
    });
  });

  test("a recorded page must match the documented page schema", async () => {
    const harness = await harnesses.start();
    const contract = createOpenApiContract(await servedDocument(harness));
    const page = (body: unknown): PublicApiExchange =>
      exchange({
        path: "/decks?limit=1",
        headers: new Headers({
          "content-type": "application/json; charset=utf-8",
          "cache-control": "no-store",
        }),
        body: JSON.stringify(body),
      });

    expect(contract.checkExchange(page({ items: [DECK_BODY], nextCursor: "v1.abc.def" }))).toEqual(
      [],
    );
    expect(contract.checkExchange(page({ items: [DECK_BODY], nextCursor: null }))).toEqual([]);
    expect(contract.checkExchange(page({ items: [DECK_BODY] })).join("\n")).toContain("nextCursor");
    expect(
      contract
        .checkExchange(page({ items: [{ ...DECK_BODY, path: "Cells" }], nextCursor: null }))
        .join("\n"),
    ).toContain("path");
    expect(
      contract.checkExchange(page({ items: [], nextCursor: null, total: 0 })).join("\n"),
    ).toContain("total");
  });

  test("a validation_failed problem must name each invalid input", async () => {
    const harness = await harnesses.start();
    const contract = createOpenApiContract(await servedDocument(harness));
    const problem = (errors: unknown): PublicApiExchange =>
      exchange({
        path: "/decks?limit=0",
        status: 422,
        headers: new Headers(PROBLEM_HEADERS),
        body: JSON.stringify({
          type: "urn:openstudy:problem:validation_failed",
          title: "Validation failed",
          status: 422,
          detail: "The request has invalid input; see errors.",
          code: "validation_failed",
          errors,
        }),
      });

    expect(contract.checkExchange(problem([{ parameter: "limit", detail: "Bad." }]))).toEqual([]);
    expect(contract.checkExchange(problem([])).join("\n")).toContain("errors");
    expect(contract.checkExchange(problem(undefined)).join("\n")).toContain("errors");
  });
});

describe("the Media Asset contract", () => {
  const MEDIA_BODY = {
    id: "media-diagram",
    originalFilename: "diagram.png",
    mimeType: "image/png",
    byteSize: 11,
    sha256: "b944018ef9802bada2fa5b24099d8d1bb28ac56621cae5e0634532fbbb6a791a",
    createdAt: "2026-03-04T05:06:07.000Z",
  };
  const CONTENT_HEADERS = {
    "content-type": "image/png",
    "content-length": "11",
    "content-disposition": `attachment; filename="diagram.png"; filename*=UTF-8''diagram.png`,
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'; sandbox",
  };
  const content = (headers: Record<string, string>): PublicApiExchange =>
    exchange({
      path: "/media/media-diagram/content",
      headers: new Headers(headers),
      body: "\u0089PNG",
    });

  test("documents list, metadata, and binary content, all requiring media:read", async () => {
    const harness = await harnesses.start();
    const document = await servedDocument(harness);
    const list = document.paths["/media"]?.get;
    const get = document.paths["/media/{id}"]?.get;
    const download = document.paths["/media/{id}/content"]?.get;
    const ok = (operation: typeof get) => {
      const response = operation?.responses["200"];
      return response && !("$ref" in response) ? response : undefined;
    };

    for (const operation of [list, get, download]) {
      expect(operation?.["x-required-scopes"]).toEqual(["media:read"]);
    }
    expect(ok(list)?.content?.["application/json"]?.schema).toEqual({
      $ref: "#/components/schemas/MediaAssetPage",
    });
    expect(Object.keys(ok(get)?.headers ?? {})).toContain("ETag");
    expect(Object.keys(get?.responses ?? {})).toContain("404");
    expect(Object.keys(download?.responses ?? {})).toContain("404");
    expect(Object.keys(ok(download)?.content ?? {}).sort()).toEqual(
      [...ALLOWED_MEDIA_MIME_TYPES].sort(),
    );
    expect(ok(download)?.content?.["audio/mpeg"]?.schema).toEqual({
      type: "string",
      format: "binary",
      contentMediaType: "audio/mpeg",
    });
    expect(Object.keys(ok(download)?.headers ?? {}).sort()).toEqual([
      "Cache-Control",
      "Content-Disposition",
      "Content-Length",
      "Content-Security-Policy",
      "X-Content-Type-Options",
    ]);
  });

  test("Media Asset metadata may not carry a URL or a storage path", async () => {
    const harness = await harnesses.start();
    const contract = createOpenApiContract(await servedDocument(harness));
    const metadata = (body: unknown) =>
      contract.checkExchange(
        exchange({ path: "/media/media-diagram", body: JSON.stringify(body) }),
      );

    expect(metadata(MEDIA_BODY)).toEqual([]);
    expect(metadata({ ...MEDIA_BODY, url: "https://x/api/media/m?sig=1" }).join("\n")).toContain(
      "url",
    );
    expect(metadata({ ...MEDIA_BODY, path: "/data/media/c/m" }).join("\n")).toContain("path");
  });

  test("a binary download must use an allowed media type and the safe download headers", async () => {
    const harness = await harnesses.start();
    const contract = createOpenApiContract(await servedDocument(harness));
    const { "content-disposition": _omitted, ...withoutDisposition } = CONTENT_HEADERS;

    expect(contract.checkExchange(content(CONTENT_HEADERS))).toEqual([]);
    expect(
      contract.checkExchange(content({ ...CONTENT_HEADERS, "content-type": "text/html" })).join(),
    ).toContain("text/html");
    expect(contract.checkExchange(content(withoutDisposition)).join()).toContain(
      "Content-Disposition",
    );
    expect(
      contract
        .checkExchange(content({ ...CONTENT_HEADERS, "content-disposition": "inline" }))
        .join(),
    ).toContain("Content-Disposition");
    expect(
      contract.checkExchange(content({ ...CONTENT_HEADERS, "x-content-type-options": "" })).join(),
    ).toContain("X-Content-Type-Options");
  });

  test("DELETE /media/{id} documents media:delete, If-Match, a bodiless 204, and its 404, 409, 412, and 428", async () => {
    const harness = await harnesses.start();
    const document = await servedDocument(harness);
    const contract = createOpenApiContract(document);
    const remove = document.paths["/media/{id}"]?.delete;
    const response = (status: string) => {
      const documented = remove?.responses[status];
      return documented && !("$ref" in documented) ? documented : undefined;
    };
    const exampleCodes = (status: string) =>
      Object.values(response(status)?.content?.["application/problem+json"]?.examples ?? {}).map(
        (example) => (example.value as { code: string }).code,
      );
    const deleted = (headers: Record<string, string>, body: string) =>
      contract.checkExchange(
        exchange({
          method: "DELETE",
          path: "/media/media-diagram",
          status: 204,
          headers: new Headers(headers),
          body,
        }),
      );

    expect(remove?.operationId).toBe("deleteMediaAsset");
    expect(remove?.["x-required-scopes"]).toEqual(["media:delete"]);
    expect(remove?.parameters).toContainEqual(
      expect.objectContaining({ name: "If-Match", in: "header", required: true }),
    );
    expect(response("204")?.content).toBeUndefined();
    expect(exampleCodes("404")).toEqual(["not_found"]);
    expect(exampleCodes("409")).toEqual(["media_referenced"]);
    expect(exampleCodes("412")).toEqual(["precondition_failed"]);
    expect(exampleCodes("428")).toEqual(["precondition_required"]);
    expect(document.components.schemas.MediaReferencedProblem).toBeDefined();
    expect(deleted({ "cache-control": "no-store" }, "")).toEqual([]);
    expect(
      deleted({ "cache-control": "no-store", "content-type": "application/json" }, "{}").join(),
    ).toContain("documents no body");
  });
});

describe("the read-only Note Type and Deck Preset contract", () => {
  test.each([
    ["/note-types", "listNoteTypes", "note-types:read", "NoteTypePage", false],
    ["/note-types/{id}", "getNoteType", "note-types:read", "NoteType", true],
    ["/deck-presets", "listDeckPresets", "deck-presets:read", "DeckPresetPage", false],
    ["/deck-presets/{id}", "getDeckPreset", "deck-presets:read", "DeckPreset", true],
  ] as const)(
    "GET %s (%s) documents its scope, its schema, and that writes are unsupported",
    async (path, operationId, scope, schema, isItem) => {
      const harness = await harnesses.start();
      const document = await servedDocument(harness);
      const item = document.paths[path];
      const ok = item?.get?.responses["200"];
      const okResponse = ok && "content" in ok ? ok : undefined;

      expect(Object.keys(item ?? {})).toEqual(["get"]);
      expect(item?.get?.operationId).toBe(operationId);
      expect(item?.get?.["x-required-scopes"]).toEqual([scope]);
      expect(item?.get?.description).toContain("405 method_not_allowed");
      expect(okResponse?.content?.["application/json"]?.schema).toEqual({
        $ref: `#/components/schemas/${schema}`,
      });
      expect(Object.keys(okResponse?.headers ?? {}).includes("ETag")).toBe(isItem);
      expect(Object.keys(item?.get?.responses ?? {})).toContain(isItem ? "404" : "422");
    },
  );

  test("projections reference other resources by ID and leak no extra members", async () => {
    const harness = await harnesses.start();
    const { schemas } = (await servedDocument(harness)).components;

    expect(schemas.NoteType).toMatchObject({
      additionalProperties: false,
      properties: { kind: { enum: ["standard", "cloze", "image_occlusion", "programmable"] } },
    });
    expect(schemas.NoteTypeField).toMatchObject({ additionalProperties: false });
    expect(schemas.CardTemplate).toMatchObject({
      additionalProperties: false,
      properties: { deckOverrideId: { type: ["string", "null"] } },
    });
    expect(schemas.DeckPreset).toMatchObject({
      additionalProperties: false,
      properties: { config: { $ref: "#/components/schemas/DeckPresetConfig" } },
    });
    expect(schemas.DeckPresetConfig).toMatchObject({ additionalProperties: false });
  });
});

describe("the Card contract", () => {
  const CARD_BODY = {
    id: "card-1",
    noteId: "note-1",
    homeDeckId: "deck-cells",
    cardTemplateId: "template-front",
    clozeOrdinal: null,
    occlusionGroupId: null,
    createdAt: "2026-03-04T05:06:07.000Z",
    updatedAt: "2026-03-04T05:06:07.000Z",
  };

  test("GET /cards and GET /cards/{id} document cards:read, the Note and Home Deck filters, and their responses", async () => {
    const harness = await harnesses.start();
    const document = await servedDocument(harness);
    const listCards = document.paths["/cards"]?.get;
    const getCard = document.paths["/cards/{id}"]?.get;
    const schemaOf = (status: string, operation: typeof listCards) => {
      const response = operation?.responses[status];
      const mediaType = status === "200" ? "application/json" : "application/problem+json";
      return response && "content" in response ? response.content?.[mediaType]?.schema : undefined;
    };
    const parameters = Object.fromEntries(
      (listCards?.parameters ?? []).map((parameter) => [parameter.name, parameter]),
    );

    expect(listCards?.operationId).toBe("listCards");
    expect(getCard?.operationId).toBe("getCard");
    for (const operation of [listCards, getCard]) {
      expect(operation?.security).toEqual([{ personalAccessToken: ["cards:read"] }]);
      expect(operation?.description).toContain("`cards:write`");
    }
    expect(Object.keys(parameters).sort()).toEqual(["cursor", "homeDeck", "limit", "note"]);
    for (const filter of [parameters.note, parameters.homeDeck]) {
      expect(filter).toMatchObject({ in: "query", schema: { type: "string", minLength: 1 } });
    }
    expect(schemaOf("200", listCards)).toEqual({ $ref: "#/components/schemas/CardPage" });
    expect(schemaOf("422", listCards)).toEqual({
      $ref: "#/components/schemas/ValidationFailedProblem",
    });
    expect(schemaOf("200", getCard)).toEqual({ $ref: "#/components/schemas/Card" });
    const getOk = getCard?.responses["200"];
    expect(getOk && "headers" in getOk ? Object.keys(getOk.headers ?? {}) : []).toContain("ETag");
    expect(schemaOf("404", getCard)).toEqual({ $ref: "#/components/schemas/NotFoundProblem" });
    expect(document.components.schemas.CardPage).toMatchObject({
      properties: { items: { items: { $ref: "#/components/schemas/Card" } } },
    });
  });

  test("a Card body that leaks Scheduling State or Filtered Deck membership fails the contract", async () => {
    const harness = await harnesses.start();
    const contract = createOpenApiContract(await servedDocument(harness));
    const card = (body: unknown): PublicApiExchange =>
      exchange({ path: "/cards/card-1", body: JSON.stringify(body) });

    expect(contract.checkExchange(card(CARD_BODY))).toEqual([]);
    expect(contract.checkExchange(card({ ...CARD_BODY, state: "review" })).join("\n")).toContain(
      "state",
    );
    expect(
      contract.checkExchange(card({ ...CARD_BODY, filteredDeckId: "filtered-1" })).join("\n"),
    ).toContain("filteredDeckId");
  });

  test("PATCH and DELETE /cards/{id} document separate scopes, If-Match, the homeDeckId-only body, and their problems", async () => {
    const harness = await harnesses.start();
    const document = await servedDocument(harness);
    const patchCard = document.paths["/cards/{id}"]?.patch;
    const trashCard = document.paths["/cards/{id}"]?.delete;
    const response = (operation: typeof patchCard, status: string) => {
      const documented = operation?.responses[status];
      return documented && !("$ref" in documented) ? documented : undefined;
    };
    const problemCodes = (operation: typeof patchCard, status: string) =>
      Object.values(
        response(operation, status)?.content?.["application/problem+json"]?.examples ?? {},
      ).map((example) => (example.value as { code: string }).code);

    expect(patchCard?.operationId).toBe("patchCard");
    expect(trashCard?.operationId).toBe("trashCard");
    expect(patchCard?.security).toEqual([{ personalAccessToken: ["cards:write"] }]);
    expect(trashCard?.security).toEqual([{ personalAccessToken: ["cards:delete"] }]);
    for (const operation of [patchCard, trashCard]) {
      expect(operation?.parameters).toContainEqual(
        expect.objectContaining({ name: "If-Match", in: "header", required: true }),
      );
      expect(problemCodes(operation, "428")).toEqual(["precondition_required"]);
      expect(problemCodes(operation, "412")).toEqual(["precondition_failed"]);
      expect(problemCodes(operation, "404")).toEqual(["not_found"]);
    }
    expect(patchCard?.requestBody?.content["application/json"]?.schema).toEqual({
      $ref: "#/components/schemas/CardPatch",
    });
    expect(document.components.schemas.CardPatch).toMatchObject({
      additionalProperties: false,
      required: ["homeDeckId"],
    });
    expect(
      Object.keys((document.components.schemas.CardPatch as { properties: object }).properties),
    ).toEqual(["homeDeckId"]);
    expect(response(patchCard, "200")?.content?.["application/json"]?.schema).toEqual({
      $ref: "#/components/schemas/Card",
    });
    expect(Object.keys(response(patchCard, "200")?.headers ?? {})).toContain("ETag");
    expect(problemCodes(patchCard, "422")).toContain("validation_failed");
    expect(problemCodes(patchCard, "413")).toEqual(["payload_too_large"]);
    expect(trashCard?.requestBody).toBeUndefined();
    expect(response(trashCard, "204")?.content).toBeUndefined();
  });
});

describe("the cascade confirmation contract", () => {
  const PREVIEW_BODY = {
    type: "urn:openstudy:problem:confirmation_required",
    title: "Confirmation required",
    status: 409,
    detail: "This change moves records to Trash.",
    code: "confirmation_required",
    impact: { decks: [], notes: ["note-1"], cards: ["card-1", "card-2"] },
    confirmationToken: "c1.payload.signature",
    expiresAt: "2026-03-04T05:11:07.000Z",
    etag: '"q1w2e3r4t5y6u7i8o9p0a1s2d3f4g5h6j7k8l9z0x1c"',
  };

  test("DELETE /notes/{id} documents notes:delete, the impact-dependent 403, the confirmation header, 204, and the 409 preview and token problems", async () => {
    const harness = await harnesses.start();
    const document = await servedDocument(harness);
    const trashNote = document.paths["/notes/{id}"]?.delete;
    const response = (status: string) => {
      const documented = trashNote?.responses[status];
      return documented && !("$ref" in documented) ? documented : undefined;
    };
    const parameters = Object.fromEntries(
      (trashNote?.parameters ?? []).map((parameter) => [parameter.name, parameter]),
    );

    expect(trashNote?.operationId).toBe("trashNote");
    expect(trashNote?.security).toEqual([{ personalAccessToken: ["notes:delete"] }]);
    expect(trashNote?.description).toContain("`cards:delete` when active Cards move");
    expect(parameters["OpenStudy-Confirmation"]).toMatchObject({ in: "header", required: false });
    expect(parameters["If-Match"]).toMatchObject({ in: "header" });
    expect(response("204")?.content).toBeUndefined();
    const forbidden = response("403")?.content?.["application/problem+json"]?.examples;
    expect(Object.values(forbidden ?? {}).map((example) => example.value)).toContainEqual(
      expect.objectContaining({ requiredScopes: ["notes:delete", "cards:delete"] }),
    );
    expect(response("409")?.content?.["application/problem+json"]?.schema).toEqual({
      oneOf: [
        { $ref: "#/components/schemas/ConfirmationRequiredProblem" },
        { $ref: "#/components/schemas/ConfirmationInvalidProblem" },
      ],
    });
    for (const status of ["403", "404", "412", "428"]) expect(response(status)).toBeDefined();
    expect(document.components.schemas.ConfirmationRequiredProblem).toBeDefined();
    expect(document.components.schemas.ConfirmationInvalidProblem).toBeDefined();
  });

  test("DELETE /decks/{id} documents decks:delete, the impact-dependent 403, and the Default Deck 409 next to the preview", async () => {
    const harness = await harnesses.start();
    const document = await servedDocument(harness);
    const trashDeck = document.paths["/decks/{id}"]?.delete;
    const response = (status: string) => {
      const documented = trashDeck?.responses[status];
      return documented && !("$ref" in documented) ? documented : undefined;
    };
    const parameters = Object.fromEntries(
      (trashDeck?.parameters ?? []).map((parameter) => [parameter.name, parameter]),
    );

    expect(trashDeck?.operationId).toBe("trashDeck");
    expect(trashDeck?.security).toEqual([{ personalAccessToken: ["decks:delete"] }]);
    expect(trashDeck?.description).toContain("`cards:delete` when Cards move");
    expect(trashDeck?.description).toContain("`notes:delete` when Notes move");
    expect(parameters["OpenStudy-Confirmation"]).toMatchObject({ in: "header", required: false });
    expect(parameters["If-Match"]).toMatchObject({ in: "header", required: false });
    expect(response("204")?.content).toBeUndefined();
    const forbidden = response("403")?.content?.["application/problem+json"]?.examples;
    expect(Object.values(forbidden ?? {}).map((example) => example.value)).toContainEqual(
      expect.objectContaining({
        requiredScopes: ["decks:delete", "cards:delete", "notes:delete"],
      }),
    );
    expect(response("409")?.content?.["application/problem+json"]?.schema).toEqual({
      oneOf: [
        { $ref: "#/components/schemas/ConfirmationRequiredProblem" },
        { $ref: "#/components/schemas/ConfirmationInvalidProblem" },
        { $ref: "#/components/schemas/DefaultDeckProtectedProblem" },
      ],
    });
    for (const status of ["404", "412", "428"]) expect(response(status)).toBeDefined();

    const contract = createOpenApiContract(document);
    const deckExchange = (status: number, body: unknown): PublicApiExchange =>
      exchange({
        method: "DELETE",
        path: "/decks/deck-1",
        status,
        headers: new Headers(PROBLEM_HEADERS),
        body: JSON.stringify(body),
      });
    expect(
      contract.checkExchange(
        deckExchange(409, {
          ...PREVIEW_BODY,
          impact: { decks: ["deck-1", "deck-2"], notes: [], cards: ["card-1"] },
        }),
      ),
    ).toEqual([]);
    expect(
      contract.checkExchange(
        deckExchange(409, {
          type: "urn:openstudy:problem:default_deck_protected",
          title: "Default Deck protected",
          status: 409,
          detail: "This Deck is the Collection's Default Deck or contains it.",
          code: "default_deck_protected",
        }),
      ),
    ).toEqual([]);
  });

  test("a preview must carry its impact, token, expiry, and ETag", async () => {
    const harness = await harnesses.start();
    const contract = createOpenApiContract(await servedDocument(harness));
    const preview = (body: unknown): PublicApiExchange =>
      exchange({
        method: "DELETE",
        path: "/notes/note-1",
        status: 409,
        headers: new Headers(PROBLEM_HEADERS),
        body: JSON.stringify(body),
      });

    expect(contract.checkExchange(preview(PREVIEW_BODY))).toEqual([]);
    const { confirmationToken: _token, ...withoutToken } = PREVIEW_BODY;
    expect(contract.checkExchange(preview(withoutToken)).join("\n")).toContain("confirmationToken");
    expect(
      contract
        .checkExchange(preview({ ...PREVIEW_BODY, impact: { notes: ["note-1"], cards: [] } }))
        .join("\n"),
    ).toContain("decks");
    expect(
      contract
        .checkExchange(
          preview({
            ...PREVIEW_BODY,
            impact: { ...PREVIEW_BODY.impact, fields: { Front: "leaked" } },
          }),
        )
        .join("\n"),
    ).toContain("fields");
  });
});
