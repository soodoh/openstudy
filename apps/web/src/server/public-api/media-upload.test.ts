import { afterEach, describe, expect, setSystemTime, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { openDatabase, runScheduledUnusedMediaCleanup } from "@openstudy/db";
import type { OpenApiDocument } from "./openapi-types";
import { createPublicApiHarnessTracker, type PublicApiHarness } from "./test-harness";

const harnesses = createPublicApiHarnessTracker("openstudy-public-api-media-upload-");

afterEach(() => {
  setSystemTime();
  harnesses.cleanup();
});

const CREATED_AT = "2026-03-04T05:06:07.000Z";
const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xff, 0x7f,
]);
// sha256 of PNG_BYTES, computed independently with `shasum -a 256`.
const PNG_SHA256 = "b944018ef9802bada2fa5b24099d8d1bb28ac56621cae5e0634532fbbb6a791a";

function pngForm(
  filename = "mitochondrion.png",
  bytes: Uint8Array<ArrayBuffer> = PNG_BYTES,
): FormData {
  const form = new FormData();
  form.append("file", new File([bytes], filename, { type: "image/png" }));
  return form;
}

const BOUNDARY = "openstudy-test-boundary";

interface RawPart {
  readonly name: string;
  readonly filename?: string;
  readonly contentType?: string;
  readonly body?: string | Uint8Array;
}

/** A hand-built multipart body, so tests control each part's headers exactly. */
function multipartBody(parts: readonly RawPart[]): Uint8Array<ArrayBuffer> {
  const chunks: Uint8Array[] = [];
  const text = (value: string) => chunks.push(new TextEncoder().encode(value));
  for (const part of parts) {
    const filename = part.filename === undefined ? "" : `; filename="${part.filename}"`;
    text(`--${BOUNDARY}\r\nContent-Disposition: form-data; name="${part.name}"${filename}\r\n`);
    if (part.contentType !== undefined) text(`Content-Type: ${part.contentType}\r\n`);
    text("\r\n");
    const body = part.body ?? PNG_BYTES;
    if (typeof body === "string") text(body);
    else chunks.push(body);
    text("\r\n");
  }
  text(`--${BOUNDARY}--\r\n`);
  return Buffer.concat(chunks);
}

const MULTIPART_HEADERS = { "content-type": `multipart/form-data; boundary=${BOUNDARY}` };

async function listMediaIds(harness: PublicApiHarness, userId: string): Promise<string[]> {
  const { secret } = harness.mintToken(userId, ["media:read"]);
  const response = await harness.request("/media", { token: secret });
  const page = (await response.json()) as { items: { id: string }[] };
  return page.items.map((item) => item.id);
}

function postMedia(
  harness: PublicApiHarness,
  token: string,
  body: FormData | string | Uint8Array<ArrayBuffer> | ReadableStream<Uint8Array>,
  headers: Record<string, string> = {},
): Promise<Response> {
  return harness.request("/media", { method: "POST", token, headers, body });
}

describe("POST /api/v1/media", () => {
  test("uploads a Media Asset and returns 201 with its metadata, Location, and ETag", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["media:write"]);
    setSystemTime(new Date(CREATED_AT));

    const response = await postMedia(harness, secret, pngForm());

    expect(response.status).toBe(201);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body).toEqual({
      id: expect.any(String),
      originalFilename: "mitochondrion.png",
      mimeType: "image/png",
      byteSize: PNG_BYTES.byteLength,
      sha256: PNG_SHA256,
      createdAt: CREATED_AT,
    });
    expect(response.headers.get("location")).toBe(`/api/v1/media/${body.id}`);
    const etag = response.headers.get("etag");
    expect(etag).toMatch(/^"[A-Za-z0-9_-]{43}"$/);

    const metadata = await harness.request(`/media/${body.id}`, { token: secret });
    expect(metadata.status).toBe(200);
    expect(metadata.headers.get("etag")).toBe(etag);
    expect(await metadata.json()).toEqual(body);
    const content = await harness.request(`/media/${body.id}/content`, { token: secret });
    expect(content.status).toBe(200);
    expect(new Uint8Array(await content.arrayBuffer())).toEqual(PNG_BYTES);
  });
});

/** Runs every Collection's scheduled unused-media cleanup at `now`. */
function runUnusedMediaCleanup(harness: PublicApiHarness, now: number): void {
  const connection = openDatabase({ dataDir: harness.dataDir });
  try {
    runScheduledUnusedMediaCleanup(connection, { now, force: true });
  } finally {
    connection.close();
  }
}

/** Every file under `<dataDir>/media`, including unpublished temp files. */
function storedMediaFiles(harness: PublicApiHarness): string[] {
  const mediaDir = join(harness.dataDir, "media");
  if (!existsSync(mediaDir)) return [];
  return readdirSync(mediaDir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) => join(entry.parentPath, entry.name));
}

/** A body of `totalBytes` that counts how much of it the server actually pulled. */
function countedStream(totalBytes: number, chunkBytes = 64 * 1024) {
  const head = new TextEncoder().encode(
    `--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; filename="huge.png"\r\nContent-Type: image/png\r\n\r\n`,
  );
  const counter = { pulled: 0, cancelled: false };
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (counter.pulled >= totalBytes) {
        controller.close();
        return;
      }
      const chunk = counter.pulled === 0 ? head : new Uint8Array(chunkBytes).fill(7);
      counter.pulled += chunk.byteLength;
      controller.enqueue(chunk);
    },
    cancel() {
      counter.cancelled = true;
    },
  });
  return { stream, counter };
}

describe("POST /api/v1/media in the OpenAPI document", () => {
  test("documents the multipart body, the scope, the 201 headers, the 413, and the other problems", async () => {
    const harness = await harnesses.start();
    const document = (await (await harness.request("/openapi.json")).json()) as OpenApiDocument;
    const operation = document.paths["/media"]?.post;
    const responseFor = (status: string) => {
      const documented = operation?.responses[status];
      return documented && !("$ref" in documented) ? documented : undefined;
    };
    const problemCodes = (status: string) =>
      Object.values(responseFor(status)?.content?.["application/problem+json"]?.examples ?? {}).map(
        (example) => (example.value as { code: string }).code,
      );
    const multipart = operation?.requestBody?.content["multipart/form-data"];

    expect(operation?.operationId).toBe("uploadMediaAsset");
    expect(operation?.["x-required-scopes"]).toEqual(["media:write"]);
    expect(operation?.requestBody?.required).toBe(true);
    expect(Object.keys(operation?.requestBody?.content ?? {})).toEqual(["multipart/form-data"]);
    expect(multipart?.schema).toEqual({ $ref: "#/components/schemas/MediaAssetUpload" });
    expect(document.components.schemas.MediaAssetUpload).toMatchObject({
      required: ["file"],
      additionalProperties: false,
      properties: { file: { type: "string", format: "binary" } },
    });
    expect(multipart?.encoding?.file?.contentType?.split(", ")).toEqual(
      expect.arrayContaining(["image/png", "audio/mpeg", "font/woff2"]),
    );
    expect(responseFor("201")?.content?.["application/json"]?.schema).toEqual({
      $ref: "#/components/schemas/MediaAsset",
    });
    expect(Object.keys(responseFor("201")?.headers ?? {})).toEqual(
      expect.arrayContaining(["ETag", "Location", "Idempotent-Replayed"]),
    );
    expect(problemCodes("413")).toEqual(["payload_too_large"]);
    expect(problemCodes("422")).toContain("validation_failed");
    expect(problemCodes("409").sort()).toEqual([
      "idempotency_key_in_progress",
      "idempotency_key_reused",
    ]);
    expect(operation?.description).toContain("OPENSTUDY_API_MAX_UPLOAD_BYTES");
    expect(operation?.parameters?.map((parameter) => parameter.name)).toEqual(["Idempotency-Key"]);
  });
});

describe("POST /api/v1/media access and lifecycle", () => {
  test("requires media:write; media:read alone is a 403 that stores nothing", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const reader = harness.mintToken(alice, ["media:read"]);
    const deleter = harness.mintToken(alice, ["media:delete"]);

    for (const { secret } of [reader, deleter]) {
      const response = await postMedia(harness, secret, pngForm());
      expect(response.status).toBe(403);
      expect(await response.json()).toMatchObject({
        code: "insufficient_scope",
        requiredScopes: ["media:write"],
      });
    }
    expect(await listMediaIds(harness, alice)).toEqual([]);
    expect(storedMediaFiles(harness)).toEqual([]);
  });

  test("an unreferenced upload is kept through the grace window, then removed by unused-media cleanup", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["media:write"]);
    const uploadedAt = Date.now();
    const { id } = (await (await postMedia(harness, secret, pngForm())).json()) as { id: string };

    runUnusedMediaCleanup(harness, uploadedAt + 23 * 60 * 60 * 1000);
    expect(await listMediaIds(harness, alice)).toEqual([id]);

    runUnusedMediaCleanup(harness, uploadedAt + 25 * 60 * 60 * 1000);
    expect(await listMediaIds(harness, alice)).toEqual([]);
    expect(storedMediaFiles(harness)).toEqual([]);
  });

  test.each([
    ["a UTF-8 filename", 'filename="細胞 図.png"', "細胞 図.png"],
    [
      "an RFC 8187 filename*",
      "filename=\"fallback.png\"; filename*=UTF-8''%E7%B4%B0%E8%83%9E.png",
      "細胞.png",
    ],
    ["a quoted filename with an escaped quote", 'filename="say \\"hi\\".png"', 'say "hi".png'],
    ["a browser-escaped filename", 'filename="say %22hi%22.png"', 'say "hi".png'],
    ["a path in the filename", 'filename="C:\\\\photos\\\\cell.png"', "cell.png"],
  ])("keeps %s as originalFilename", async (_label, disposition, expected) => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["media:write"]);
    const body = Buffer.concat([
      new TextEncoder().encode(
        `preamble\r\n--${BOUNDARY}\r\nContent-Disposition: form-data; name="file"; ${disposition}\r\nContent-Type: image/png\r\n\r\n`,
      ),
      PNG_BYTES,
      new TextEncoder().encode(`\r\n--${BOUNDARY}--\r\nepilogue`),
    ]);

    const response = await postMedia(harness, secret, body, MULTIPART_HEADERS);

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ originalFilename: expected, sha256: PNG_SHA256 });
  });
});

describe("POST /api/v1/media with an Idempotency-Key", () => {
  async function snapshot(response: Response) {
    return {
      status: response.status,
      location: response.headers.get("location"),
      etag: response.headers.get("etag"),
      body: await response.json(),
    };
  }

  test("a retry with the same bytes replays the original 201 and stores one file", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["media:write"]);
    const key = { "idempotency-key": "upload-cell-1" };

    const first = await postMedia(harness, secret, pngForm(), key);
    const retry = await postMedia(harness, secret, pngForm(), key);

    const original = await snapshot(first);
    expect(original.status).toBe(201);
    expect(await snapshot(retry)).toEqual(original);
    expect(retry.headers.get("idempotent-replayed")).toBe("true");
    expect(await listMediaIds(harness, alice)).toEqual([original.body.id]);
    expect(storedMediaFiles(harness)).toHaveLength(1);
  });

  test("the same key with different bytes or a different filename is a 409 that stores nothing", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["media:write"]);
    const key = { "idempotency-key": "upload-cell-1" };
    const first = (await (await postMedia(harness, secret, pngForm(), key)).json()) as {
      id: string;
    };

    for (const form of [
      pngForm("mitochondrion.png", new Uint8Array([...PNG_BYTES, 0])),
      pngForm("renamed.png"),
    ]) {
      const response = await postMedia(harness, secret, form, key);
      expect(response.status).toBe(409);
      expect(await response.json()).toMatchObject({ code: "idempotency_key_reused" });
    }
    expect(await listMediaIds(harness, alice)).toEqual([first.id]);
    expect(storedMediaFiles(harness)).toHaveLength(1);
  });

  test("a retry after unused-media cleanup removed the asset uploads it again instead of replaying a deleted asset", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["media:write"]);
    const key = { "idempotency-key": "upload-cell-1" };
    const first = (await (await postMedia(harness, secret, pngForm(), key)).json()) as {
      id: string;
    };
    runUnusedMediaCleanup(harness, Date.now() + 25 * 60 * 60 * 1000);
    expect(await listMediaIds(harness, alice)).toEqual([]);

    const retry = await postMedia(harness, secret, pngForm(), key);

    expect(retry.status).toBe(201);
    expect(retry.headers.get("idempotent-replayed")).toBeNull();
    const body = (await retry.json()) as { id: string; sha256: string };
    expect(body.id).not.toBe(first.id);
    expect(body.sha256).toBe(PNG_SHA256);
    expect(await listMediaIds(harness, alice)).toEqual([body.id]);
    const again = await postMedia(harness, secret, pngForm(), key);
    expect(again.headers.get("idempotent-replayed")).toBe("true");
    expect(((await again.json()) as { id: string }).id).toBe(body.id);
  });
});

describe("POST /api/v1/media size cap", () => {
  const CAP = 4096;
  const CAP_ENV = { OPENSTUDY_API_MAX_UPLOAD_BYTES: String(CAP) };

  test("a streamed body over the cap is a 413 after reading only about the cap, storing nothing", async () => {
    const harness = await harnesses.start(CAP_ENV);
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["media:write"]);
    const { stream, counter } = countedStream(64 * 1024 * 1024);

    const response = await postMedia(harness, secret, stream, MULTIPART_HEADERS);

    expect(response.status).toBe(413);
    expect(await response.json()).toMatchObject({
      code: "payload_too_large",
      detail: `The upload exceeds the ${CAP}-byte limit for Media Assets.`,
    });
    expect(counter.pulled).toBeLessThan(1024 * 1024);
    expect(await listMediaIds(harness, alice)).toEqual([]);
    expect(storedMediaFiles(harness)).toEqual([]);
  });

  test("a declared Content-Length over the cap is a 413 before the body is read", async () => {
    const harness = await harnesses.start(CAP_ENV);
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["media:write"]);
    const { stream, counter } = countedStream(64 * 1024 * 1024, 1024);

    const response = await postMedia(harness, secret, stream, {
      ...MULTIPART_HEADERS,
      "content-length": String(64 * 1024 * 1024),
    });

    expect(response.status).toBe(413);
    // Only what the stream buffered on its own, far less than the cap plus framing.
    expect(counter.pulled).toBeLessThan(CAP);
  });

  test("a file just over the cap is a 413 even when the whole body fits the framing allowance", async () => {
    const harness = await harnesses.start(CAP_ENV);
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["media:write"]);
    const body = (size: number) =>
      multipartBody([
        {
          name: "file",
          filename: "cell.png",
          contentType: "image/png",
          body: new Uint8Array(size).fill(1),
        },
      ]);

    const over = await postMedia(harness, secret, body(CAP + 1), MULTIPART_HEADERS);
    expect(over.status).toBe(413);
    expect(await listMediaIds(harness, alice)).toEqual([]);
    expect(storedMediaFiles(harness)).toEqual([]);

    const atCap = await postMedia(harness, secret, body(CAP), MULTIPART_HEADERS);
    expect(atCap.status).toBe(201);
    expect(await atCap.json()).toMatchObject({ byteSize: CAP });
  });

  test("the web upload cap does not apply to the public API", async () => {
    const harness = await harnesses.start({ OPENSTUDY_MAX_UPLOAD_BYTES: "1024" });
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["media:write"]);
    const file = new Uint8Array(8192).fill(1);

    const response = await postMedia(harness, secret, pngForm("big.png", file));

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ byteSize: 8192 });
  });
});

describe("POST /api/v1/media validation", () => {
  const PNG_FILE: RawPart = { name: "file", filename: "cell.png", contentType: "image/png" };
  const MISSING = 'Send the Media Asset as one "file" part with a filename.';
  const UNSUPPORTED = expect.stringContaining("Content-Type must be one of");

  test.each<[string, RawPart[], { pointer: string; detail: unknown }[]]>([
    ["no file part", [], [{ pointer: "/file", detail: MISSING }]],
    [
      "a file part without a filename",
      [{ name: "file", contentType: "image/png" }],
      [{ pointer: "/file", detail: MISSING }],
    ],
    [
      "two file parts",
      [PNG_FILE, { ...PNG_FILE, filename: "other.png" }],
      [{ pointer: "/file", detail: 'Send exactly one "file" part.' }],
    ],
    [
      "an unknown part",
      [PNG_FILE, { name: "isStaticTemplateAsset", body: "true" }],
      [
        {
          pointer: "/isStaticTemplateAsset",
          detail: '"isStaticTemplateAsset" is not a part of this request.',
        },
      ],
    ],
    [
      "an unsupported MIME type",
      [{ ...PNG_FILE, contentType: "text/html" }],
      [{ pointer: "/file", detail: UNSUPPORTED }],
    ],
    [
      "a file part without a Content-Type, even with a known extension",
      [{ name: "file", filename: "cell.png" }],
      [{ pointer: "/file", detail: UNSUPPORTED }],
    ],
    [
      "a filename that is only a directory",
      [{ ...PNG_FILE, filename: "../" }],
      [{ pointer: "/file", detail: "The file part's filename must be a non-empty filename." }],
    ],
    [
      "an empty file",
      [{ ...PNG_FILE, body: "" }],
      [{ pointer: "/file", detail: "The file must not be empty." }],
    ],
  ])("%s is a 422 that stores nothing", async (_label, parts, errors) => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["media:write"]);

    const response = await postMedia(harness, secret, multipartBody(parts), MULTIPART_HEADERS);

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ code: "validation_failed", errors });
    expect(await listMediaIds(harness, alice)).toEqual([]);
  });

  test("a body that is not multipart/form-data is a 422 naming the Content-Type header", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["media:write"]);

    for (const contentType of ["application/json", "multipart/form-data", "image/png"]) {
      const response = await postMedia(harness, secret, PNG_BYTES, {
        "content-type": contentType,
      });
      expect(response.status).toBe(422);
      expect(await response.json()).toMatchObject({
        code: "validation_failed",
        errors: [{ parameter: "Content-Type" }],
      });
    }
  });

  test("a truncated multipart body is a 422", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["media:write"]);
    const complete = multipartBody([PNG_FILE]);

    const response = await postMedia(
      harness,
      secret,
      complete.subarray(0, complete.byteLength - 10),
      MULTIPART_HEADERS,
    );

    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({
      code: "validation_failed",
      errors: [{ pointer: "", detail: "The request body is not well-formed multipart/form-data." }],
    });
  });

  test("the part's declared Content-Type is used, with the web upload's aliases", async () => {
    const harness = await harnesses.start();
    const alice = await harness.seedUser();
    const { secret } = harness.mintToken(alice, ["media:write"]);

    const response = await postMedia(
      harness,
      secret,
      multipartBody([{ name: "file", filename: "lecture.bin", contentType: "audio/mp3" }]),
      MULTIPART_HEADERS,
    );

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({
      originalFilename: "lecture.bin",
      mimeType: "audio/mpeg",
    });
  });
});
