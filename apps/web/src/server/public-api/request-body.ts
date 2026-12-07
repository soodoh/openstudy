import type { PublicApiContext } from "./operation";
import {
  PublicApiProblem,
  type PublicApiValidationError,
  validationFailedProblem,
} from "./problem";

export function payloadTooLargeProblem(maxBytes: number): PublicApiProblem {
  return new PublicApiProblem("payload_too_large", {
    detail: `The request body exceeds the ${maxBytes}-byte limit for JSON bodies.`,
  });
}

async function readBoundedText(request: Request, maxBytes: number): Promise<string> {
  const declared = Number(request.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > maxBytes) throw payloadTooLargeProblem(maxBytes);
  if (!request.body) return "";
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel();
      throw payloadTooLargeProblem(maxBytes);
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

/**
 * Reads a JSON object request body, bounded by `OPENSTUDY_MAX_API_BODY_BYTES` (`413`).
 * Anything that is not a JSON object is `422 validation_failed` at the empty pointer.
 */
export async function readJsonObjectBody(
  context: Pick<PublicApiContext, "request" | "config">,
): Promise<Record<string, unknown>> {
  const text = await readBoundedText(context.request, context.config.limits.maxApiBodyBytes);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw validationFailedProblem([{ pointer: "", detail: "The body must be a JSON object." }]);
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw validationFailedProblem([{ pointer: "", detail: "The body must be a JSON object." }]);
  }
  return parsed as Record<string, unknown>;
}

/** RFC 6901 pointer to a top-level body member. */
export function memberPointer(name: string): string {
  return `/${name.replaceAll("~", "~0").replaceAll("/", "~1")}`;
}

/**
 * Rejects body members a write does not accept: `readOnly` ones (projection fields such
 * as `id` or `createdAt`, which are never assignable) and anything undocumented.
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
