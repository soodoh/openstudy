import {
  PublicApiProblem,
  type PublicApiValidationError,
  validationFailedProblem,
} from "./problem";

/** The `413` for a request body over the configured cap. */
export function payloadTooLargeProblem(maxBytes: number): PublicApiProblem {
  return new PublicApiProblem("payload_too_large", {
    detail: `The request body exceeds the ${maxBytes}-byte limit for JSON bodies.`,
  });
}

/**
 * Reads the whole request body, counting bytes as they arrive. Throws `tooLarge()` as
 * soon as a declared `Content-Length` or the bytes read so far exceed `maxBytes`, and
 * cancels the rest of the body, so memory stays bounded by `maxBytes`.
 */
export async function readBoundedBody(
  request: Request,
  maxBytes: number,
  tooLarge: () => PublicApiProblem,
): Promise<Uint8Array> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw tooLarge();
  if (!request.body) return new Uint8Array(0);
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      // Not awaited: the 413 must not wait on the client (a tee'd body's cancel settles
      // only once every branch is cancelled).
      reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

async function readBoundedText(request: Request, maxBytes: number): Promise<string> {
  const bytes = await readBoundedBody(request, maxBytes, () => payloadTooLargeProblem(maxBytes));
  return new TextDecoder().decode(bytes);
}

/**
 * Reads a JSON object request body, bounded by `maxBytes` (normally
 * `config.limits.maxApiBodyBytes`, from `OPENSTUDY_MAX_API_BODY_BYTES`) as it is read
 * (`413`). A missing, malformed, or non-object body is a `422` pointing at `""`.
 */
export async function readJsonObjectBody(
  request: Request,
  maxBytes: number,
): Promise<Record<string, unknown>> {
  const text = await readBoundedText(request, maxBytes);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    parsed = undefined;
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw validationFailedProblem([
      { pointer: "", detail: "The request body must be a JSON object." },
    ]);
  }
  return parsed as Record<string, unknown>;
}

/** RFC 6901 pointer to a top-level body member. */
export function memberPointer(name: string): string {
  return `/${name.replaceAll("~", "~0").replaceAll("/", "~1")}`;
}

/**
 * `422` errors for body members a write does not accept: `readOnly` ones (projection
 * fields such as `id` or `createdAt`, which are never assignable) and anything undocumented.
 */
export function unacceptedMemberErrors(
  body: Readonly<Record<string, unknown>>,
  accepted: readonly string[],
  readOnly: readonly string[],
): PublicApiValidationError[] {
  return Object.keys(body)
    .filter((name) => !accepted.includes(name))
    .map((name) => ({
      pointer: memberPointer(name),
      detail: readOnly.includes(name)
        ? `"${name}" is read-only.`
        : `"${name}" is not a field of this request.`,
    }));
}
