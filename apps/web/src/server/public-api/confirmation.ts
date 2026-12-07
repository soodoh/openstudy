import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { canonicalStringify } from "@openstudy/db";
import { type ApiScope, type DomainCommand, missingApiScopes } from "@openstudy/domain";
import { readActivePersonalAccessTokenScopes } from "../personal-access-tokens";
import { runPublicApiCommand } from "./commands";
import { readConditionalTarget, requireIfMatch, runConditionalWrite } from "./conditional-write";
import type { OpenApiParameter } from "./openapi-types";
import type { PublicApiContext } from "./operation";
import { insufficientScopeProblem, PublicApiProblem, unauthorizedProblem } from "./problem";
import { computeStrongEtag, noContentResponse } from "./responses";

/**
 * Cascade confirmation for `/api/v1` changes that move related records to Trash (#116
 * Note trash, #117 orphaning Note edits, #118 Deck subtree trash).
 *
 * 1. Without the confirmation header, the request is a preview: after every required
 *    scope is checked (`403` first), it answers `409 confirmation_required` with the
 *    exact `impact`, the target's ETag, and a short-lived token. Nothing is written.
 * 2. The client repeats the same request with `If-Match` and the token in the
 *    `OpenStudy-Confirmation` header. In one immediate transaction the target (`404`),
 *    `If-Match` (`412`), the live PAT and its scopes (`401`/`403`), and the token's
 *    binding (PAT, Collection, method, operation, path parameters, change, current
 *    ETag, and recomputed impact; else `409 confirmation_invalid`) are rechecked before
 *    the write runs.
 *
 * Tokens are stateless HMACs under the Instance app signing key. Single use comes from
 * the Collection's command receipt ledger: the token's nonce is the `operationId` of the
 * confirmed command, so a token whose receipt exists is refused.
 */

export const CONFIRMATION_HEADER = "OpenStudy-Confirmation";
export const CONFIRMATION_TTL_MS = 5 * 60 * 1000;

/** The IDs of every record a confirmed change moves to Trash, by resource. */
export interface ConfirmationImpact {
  readonly decks: readonly string[];
  readonly notes: readonly string[];
  readonly cards: readonly string[];
}

/** Handed to a confirmed write. */
export interface ConfirmedWrite {
  /**
   * The `operationId` the write must give its domain command (the third argument of
   * `executePublicApiCommand`). Its receipt is what makes the token single use; a write
   * that commits without recording it fails with a `500` and is rolled back.
   */
  readonly operationId: string;
}

export interface CascadeConfirmationSpec<Projection, Result> {
  /** The operation being confirmed (its `operationId`, e.g. `"trashNote"`). */
  readonly action: string;
  /**
   * The requested change beyond method and path (e.g. a `PATCH` body), as JSON. A token
   * confirms only an identical change. Omit for a `DELETE`.
   */
  readonly change?: unknown;
  /**
   * Reads the target's public projection (null for the shared `404`); synchronous and
   * the same projection its `GET` hashes into the ETag.
   */
  readonly read: () => Projection | null;
  /** The records the change would move to Trash right now; synchronous, writes nothing. */
  readonly impact: (current: Projection) => ConfirmationImpact;
  /**
   * Every scope the change needs for this impact, including the operation's static
   * ones. Checked before a preview is shown and rechecked live on confirmation.
   */
  readonly requiredScopes: (impact: ConfirmationImpact) => readonly ApiScope[];
  /** Applies the change once confirmed, inside the same transaction. */
  readonly write: (current: Projection, confirmed: ConfirmedWrite) => Result;
}

interface ConfirmationToken {
  readonly nonce: string;
  readonly expiresAt: number;
  readonly payload: string;
  readonly signature: string;
}

const TOKEN_VERSION = "c1";
const TOKEN_DOMAIN = "openstudy:api-confirmation:v1\0";
const MAX_TOKEN_LENGTH = 512;
const SIGNATURE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

function sortedIds(ids: readonly string[]): string[] {
  return [...ids].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/** Everything a token is bound to besides its own nonce and expiry. */
function confirmationBinding(
  context: PublicApiContext,
  spec: CascadeConfirmationSpec<unknown, unknown>,
  etag: string,
  impact: ConfirmationImpact,
): string {
  return canonicalStringify({
    collectionId: context.collectionId,
    tokenId: context.principal.tokenId,
    method: context.request.method,
    action: spec.action,
    params: context.params,
    change: spec.change ?? null,
    etag,
    impact: {
      decks: sortedIds(impact.decks),
      notes: sortedIds(impact.notes),
      cards: sortedIds(impact.cards),
    },
  });
}

function sign(context: PublicApiContext, binding: string, payload: string): string {
  return createHmac("sha256", context.config.secrets.getAppSigningKey())
    .update(TOKEN_DOMAIN)
    .update(`${binding}\0`)
    .update(payload)
    .digest("base64url");
}

function issueToken(
  context: PublicApiContext,
  binding: string,
): { readonly token: string; readonly expiresAt: number } {
  const expiresAt = context.now + CONFIRMATION_TTL_MS;
  const payload = Buffer.from(JSON.stringify([randomUUID(), expiresAt])).toString("base64url");
  return {
    token: `${TOKEN_VERSION}.${payload}.${sign(context, binding, payload)}`,
    expiresAt,
  };
}

function decodeToken(raw: string): ConfirmationToken | null {
  if (raw.length > MAX_TOKEN_LENGTH) return null;
  const [version, payload, signature, ...rest] = raw.trim().split(".");
  if (version !== TOKEN_VERSION || !payload || !signature || rest.length > 0) return null;
  if (!SIGNATURE_PATTERN.test(signature)) return null;
  try {
    const decoded: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (!Array.isArray(decoded) || decoded.length !== 2) return null;
    const [nonce, expiresAt] = decoded as unknown[];
    if (typeof nonce !== "string" || nonce.length === 0 || !Number.isSafeInteger(expiresAt)) {
      return null;
    }
    return { nonce, expiresAt: expiresAt as number, payload, signature };
  } catch {
    return null;
  }
}

function signatureMatches(
  context: PublicApiContext,
  binding: string,
  token: ConfirmationToken,
): boolean {
  const expected = sign(context, binding, token.payload);
  return timingSafeEqual(Buffer.from(token.signature), Buffer.from(expected));
}

function receiptExists(context: PublicApiContext, operationId: string): boolean {
  return (
    context.database.sqlite
      .query<{ found: number }, [string, string]>(
        "SELECT 1 AS found FROM command_receipts WHERE collection_id = ? AND operation_id = ? LIMIT 1",
      )
      .get(context.collectionId, operationId) !== null
  );
}

/** `409`: the change needs confirmation; nothing was written. */
export function confirmationRequiredProblem(init: {
  readonly impact: ConfirmationImpact;
  readonly confirmationToken: string;
  readonly expiresAt: number;
  readonly etag: string;
}): PublicApiProblem {
  return new PublicApiProblem("confirmation_required", {
    detail: `This change moves records to Trash. Review impact, then repeat the request with If-Match and the ${CONFIRMATION_HEADER} header to confirm.`,
    extensions: {
      impact: {
        decks: [...init.impact.decks],
        notes: [...init.impact.notes],
        cards: [...init.impact.cards],
      },
      confirmationToken: init.confirmationToken,
      expiresAt: new Date(init.expiresAt).toISOString(),
      etag: init.etag,
    },
  });
}

/** `409`: the confirmation token cannot confirm this request; nothing was written. */
export function confirmationInvalidProblem(): PublicApiProblem {
  return new PublicApiProblem("confirmation_invalid", {
    detail: `The ${CONFIRMATION_HEADER} token is invalid, expired, already used, or no longer matches this change and its impact. Repeat the request without it for a fresh preview.`,
  });
}

function requireLiveScopes(context: PublicApiContext, required: readonly ApiScope[]): void {
  const granted = readActivePersonalAccessTokenScopes(
    context.database,
    context.principal.tokenId,
    context.now,
  );
  if (granted === null) throw unauthorizedProblem(true);
  const missing = missingApiScopes(granted, required);
  if (missing.length > 0) throw insufficientScopeProblem(missing);
}

/**
 * The preview for `current` and its `impact`, computed by the caller inside its own
 * transaction: checks the impact's scopes (`403` first), then returns the `409
 * confirmation_required` problem (with a token bound exactly as `runCascadeConfirmation`
 * verifies it) for the caller to throw. For an operation that learns it cascades only
 * while applying the change (#117: a Note edit that would orphan Cards); the caller must
 * have written nothing, and confirms through `runCascadeConfirmation` with the same spec.
 */
export function confirmationPreviewProblem<Projection>(
  context: PublicApiContext,
  spec: CascadeConfirmationSpec<Projection, unknown>,
  current: Projection,
  impact: ConfirmationImpact,
): PublicApiProblem {
  context.requireScopes(spec.requiredScopes(impact));
  const etag = computeStrongEtag(current);
  const binding = confirmationBinding(
    context,
    spec as CascadeConfirmationSpec<unknown, unknown>,
    etag,
    impact,
  );
  const { token, expiresAt } = issueToken(context, binding);
  return confirmationRequiredProblem({ impact, confirmationToken: token, expiresAt, etag });
}

function preview<Projection>(
  context: PublicApiContext,
  spec: CascadeConfirmationSpec<Projection, unknown>,
): never {
  // `If-Match` is optional on a preview; when sent, a stale tag is still `412`.
  const ifMatch = context.request.headers.has("if-match") ? requireIfMatch(context.request) : null;
  const problem = context.database.sqlite
    .transaction((): PublicApiProblem => {
      const current = readConditionalTarget(spec.read, ifMatch);
      return confirmationPreviewProblem(context, spec, current, spec.impact(current));
    })
    .deferred();
  throw problem;
}

/**
 * Runs a change that moves related records to Trash: a preview (`409
 * confirmation_required`) when the request has no `OpenStudy-Confirmation` header, else
 * the confirmed write, which returns `write`'s result. See the module comment for the
 * checks and their order.
 */
export function runCascadeConfirmation<Projection, Result>(
  context: PublicApiContext,
  spec: CascadeConfirmationSpec<Projection, Result>,
): Result {
  const header = context.request.headers.get(CONFIRMATION_HEADER);
  if (header === null) return preview(context, spec);

  const ifMatch = requireIfMatch(context.request);
  const token = decodeToken(header);
  if (token === null || token.expiresAt <= context.now) throw confirmationInvalidProblem();

  return runConditionalWrite(context.database, {
    ifMatch,
    read: spec.read,
    write: (current) => {
      const impact = spec.impact(current);
      requireLiveScopes(context, spec.requiredScopes(impact));
      const binding = confirmationBinding(
        context,
        spec as CascadeConfirmationSpec<unknown, unknown>,
        computeStrongEtag(current),
        impact,
      );
      if (!signatureMatches(context, binding, token) || receiptExists(context, token.nonce)) {
        throw confirmationInvalidProblem();
      }
      const result = spec.write(current, { operationId: token.nonce });
      if (!receiptExists(context, token.nonce)) {
        throw new Error(
          `${spec.action} committed without a receipt for its confirmation; pass ConfirmedWrite.operationId to its command.`,
        );
      }
      return result;
    },
  });
}

/**
 * A cascading `DELETE` (Note trash, Deck subtree trash): `runCascadeConfirmation` whose
 * confirmed write runs `command(current)` with the confirmation's `operationId`, then
 * answers `204`. Every request-caused failure must already be ruled out by `read` and
 * `impact`, so a refused command is a `500`.
 */
export function runCascadeTrash<Projection>(
  context: PublicApiContext,
  spec: Omit<CascadeConfirmationSpec<Projection, void>, "write"> & {
    readonly command: (current: Projection) => DomainCommand;
  },
): Response {
  const { command, ...confirmation } = spec;
  runCascadeConfirmation(context, {
    ...confirmation,
    write: (current, { operationId }) =>
      runPublicApiCommand(context, command(current), operationId),
  });
  return noContentResponse();
}

/** The confirmation header parameter for a cascading operation's OpenAPI doc. */
export const confirmationHeaderParameter: OpenApiParameter = {
  name: CONFIRMATION_HEADER,
  in: "header",
  required: false,
  description: `The \`confirmationToken\` from this request's \`409 confirmation_required\` preview. Without it the request is only a preview. The token expires ${CONFIRMATION_TTL_MS / 60_000} minutes after the preview, works once, and only for the same personal access token, target, and change while the target and its impact are unchanged; otherwise \`409 confirmation_invalid\`.`,
  schema: { type: "string", minLength: 1 },
};

/** `If-Match` for a cascading operation: optional on the preview, required to confirm. */
export const cascadeIfMatchParameter: OpenApiParameter = {
  name: "If-Match",
  in: "header",
  required: false,
  description:
    "The target's strong ETag (the preview returns it as `etag`). Required with `OpenStudy-Confirmation` (missing or `*` is `428 precondition_required`); optional on a preview. A tag that is not the current ETag is `412 precondition_failed` and nothing is written. Weak tags never match.",
  schema: { type: "string", minLength: 1 },
};

const EXAMPLE_ETAG = '"AbCdEfGhIjKlMnOpQrStUvWxYz0123456789_-AbCdE"';

/** The `409` problems a cascading operation documents, with an example impact. */
export function confirmationProblems(impact: ConfirmationImpact): readonly PublicApiProblem[] {
  return [
    confirmationRequiredProblem({
      impact,
      confirmationToken:
        "c1.WyI1ZjBjM2U4YS0xYjJjLTRkNWUtOGY5YS0wYjFjMmQzZTRmNWEiLDE3NzI2MDA2NjcwMDBd.ZXhhbXBsZS1vbmx5LW5vdC1hLXJlYWwtc2lnbmF0dXI",
      expiresAt: Date.parse("2026-03-04T05:11:07.000Z"),
      etag: EXAMPLE_ETAG,
    }),
    confirmationInvalidProblem(),
  ];
}
