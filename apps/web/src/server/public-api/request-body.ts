import { PublicApiProblem, validationFailedProblem } from "./problem";

/** The `413` for a request body over the configured cap. */
export function payloadTooLargeProblem(maxBytes: number): PublicApiProblem {
  return new PublicApiProblem("payload_too_large", {
    detail: `The request body exceeds the ${maxBytes}-byte limit.`,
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
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * Reads a JSON object request body, bounded by `OPENSTUDY_MAX_API_BODY_BYTES` as it is
 * read (`413`). A missing, malformed, or non-object body is a `422` pointing at `""`.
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

/** `422` errors for body members outside `allowed` (read-only or unknown fields). */
export function unknownMemberErrors(
  body: Readonly<Record<string, unknown>>,
  allowed: readonly string[],
): { pointer: string; detail: string }[] {
  return Object.keys(body)
    .filter((key) => !allowed.includes(key))
    .map((key) => ({
      pointer: `/${key.replaceAll("~", "~0").replaceAll("/", "~1")}`,
      detail: `Unknown or read-only field "${key}".`,
    }));
}
