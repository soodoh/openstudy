import { createHmac, timingSafeEqual } from "node:crypto";

export const MEDIA_CAPABILITY_TTL_SECONDS = 15 * 60;
export const MEDIA_CAPABILITY_TTL_MS = MEDIA_CAPABILITY_TTL_SECONDS * 1_000;

const CAPABILITY_DOMAIN_PREFIX = "openstudy:media-cap:v2";

export interface SignMediaCapabilityInput {
  readonly origin: string;
  readonly signingKey: string;
  readonly userId: string;
  /** Browser session the capability belongs to; signing out of it ends the capability. */
  readonly sessionId: string;
  readonly mediaAssetId: string;
  readonly now?: number;
  readonly ttlSeconds?: number;
}

export interface SignedMediaCapability {
  readonly url: string;
  readonly exp: number;
  readonly expiresAt: number;
}

function computeCapabilitySignature(
  signingKey: string,
  userId: string,
  sessionId: string,
  mediaAssetId: string,
  exp: number,
): string {
  const payload = `${CAPABILITY_DOMAIN_PREFIX}\n${userId}\n${sessionId}\n${mediaAssetId}\n${exp}`;
  return createHmac("sha256", signingKey).update(payload, "utf8").digest("base64url");
}

function constantTimeEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.byteLength !== bufB.byteLength) {
    return false;
  }
  return timingSafeEqual(bufA, bufB);
}

/**
 * Mints a 15-minute HMAC-SHA256 signed capability URL scoped to
 * `(userId, sessionId, mediaAssetId, exp)` using the Instance application signing key (ADR-0010).
 */
export function signMediaCapabilityUrl(input: SignMediaCapabilityInput): SignedMediaCapability {
  const nowMs = input.now ?? Date.now();
  const ttlSeconds = input.ttlSeconds ?? MEDIA_CAPABILITY_TTL_SECONDS;
  const exp = Math.floor(nowMs / 1_000) + ttlSeconds;
  const sig = computeCapabilitySignature(
    input.signingKey,
    input.userId,
    input.sessionId,
    input.mediaAssetId,
    exp,
  );
  const baseOrigin = input.origin.replace(/\/+$/, "");
  const params = new URLSearchParams({
    u: input.userId,
    s: input.sessionId,
    exp: String(exp),
    sig,
  });

  return {
    url: `${baseOrigin}/api/media/${encodeURIComponent(input.mediaAssetId)}?${params.toString()}`,
    exp,
    expiresAt: exp * 1_000,
  };
}

export interface VerifyMediaCapabilityInput {
  readonly signingKey: string;
  readonly mediaAssetId: string;
  readonly url: URL;
  readonly now?: number;
}

export type VerifyMediaCapabilityResult =
  | {
      readonly ok: true;
      readonly userId: string;
      readonly sessionId: string;
      readonly mediaAssetId: string;
      readonly exp: number;
    }
  | {
      readonly ok: false;
      readonly reason: "missing_params" | "invalid_signature" | "expired";
    };

export function verifyMediaCapabilityRequest(
  input: VerifyMediaCapabilityInput,
): VerifyMediaCapabilityResult {
  const userId = input.url.searchParams.get("u")?.trim() ?? "";
  const sessionId = input.url.searchParams.get("s")?.trim() ?? "";
  const expRaw = input.url.searchParams.get("exp")?.trim() ?? "";
  const sig = input.url.searchParams.get("sig")?.trim() ?? "";

  if (!userId || !sessionId || !expRaw || !sig) {
    return { ok: false, reason: "missing_params" };
  }

  if (!/^\d+$/.test(expRaw)) {
    return { ok: false, reason: "invalid_signature" };
  }

  const exp = Number(expRaw);
  if (!Number.isSafeInteger(exp) || exp <= 0) {
    return { ok: false, reason: "invalid_signature" };
  }

  const expectedSig = computeCapabilitySignature(
    input.signingKey,
    userId,
    sessionId,
    input.mediaAssetId,
    exp,
  );
  if (!constantTimeEquals(sig, expectedSig)) {
    return { ok: false, reason: "invalid_signature" };
  }

  const nowMs = input.now ?? Date.now();
  if (nowMs >= exp * 1_000) {
    return { ok: false, reason: "expired" };
  }

  return {
    ok: true,
    userId,
    sessionId,
    mediaAssetId: input.mediaAssetId,
    exp,
  };
}

export type ParsedByteRangeResult =
  | { readonly ok: true; readonly start: number; readonly end: number }
  | { readonly ok: false };

const SINGLE_BYTE_RANGE_PATTERN = /^bytes=(\d*)-(\d*)$/i;

/**
 * Parses a single HTTP `Range: bytes=...` header (RFC 9110) against `totalSize`.
 */
export function parseByteRangeHeader(
  rangeHeader: string,
  totalSize: number,
): ParsedByteRangeResult {
  if (!Number.isInteger(totalSize) || totalSize <= 0) {
    return { ok: false };
  }

  const trimmed = rangeHeader.trim();
  const match = SINGLE_BYTE_RANGE_PATTERN.exec(trimmed);
  if (!match) {
    return { ok: false };
  }

  const startRaw = match[1] ?? "";
  const endRaw = match[2] ?? "";
  if (!startRaw && !endRaw) {
    return { ok: false };
  }

  // Suffix range: bytes=-<length>
  if (!startRaw) {
    const suffixLength = Number(endRaw);
    if (!Number.isSafeInteger(suffixLength) || suffixLength <= 0) {
      return { ok: false };
    }
    const start = Math.max(0, totalSize - suffixLength);
    return { ok: true, start, end: totalSize - 1 };
  }

  const start = Number(startRaw);
  if (!Number.isSafeInteger(start) || start < 0 || start >= totalSize) {
    return { ok: false };
  }

  // Open-ended range: bytes=<start>-
  if (!endRaw) {
    return { ok: true, start, end: totalSize - 1 };
  }

  const requestedEnd = Number(endRaw);
  if (!Number.isSafeInteger(requestedEnd) || requestedEnd < start) {
    return { ok: false };
  }

  return {
    ok: true,
    start,
    end: Math.min(requestedEnd, totalSize - 1),
  };
}
