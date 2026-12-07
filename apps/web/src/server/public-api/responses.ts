import { createHash } from "node:crypto";
import { canonicalStringify } from "@openstudy/db";

/**
 * Strong ETag of a resource's public projection: base64url SHA-256 of its canonical JSON.
 * Write operations recompute it inside their transaction to evaluate `If-Match`, so no
 * per-row version column is needed.
 */
export function computeStrongEtag(projection: unknown): string {
  const digest = createHash("sha256").update(canonicalStringify(projection), "utf8");
  return `"${digest.digest("base64url")}"`;
}

export interface JsonResponseInit {
  readonly status?: number;
  readonly headers?: Readonly<Record<string, string>>;
}

export function jsonResponse(body: unknown, init: JsonResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");
  return new Response(JSON.stringify(body), { status: init.status ?? 200, headers });
}

/** A single resource with its strong ETag (item reads, and mutations that return the resource). */
export function resourceResponse(projection: unknown, init: JsonResponseInit = {}): Response {
  return jsonResponse(projection, {
    status: init.status,
    headers: { ...init.headers, etag: computeStrongEtag(projection) },
  });
}

/** The bodiless `204` a successful delete returns. */
export function noContentResponse(): Response {
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}
