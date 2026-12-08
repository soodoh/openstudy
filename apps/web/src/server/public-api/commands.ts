import type { DomainCommand, DomainCommandErrorCode, DomainCommandResult } from "@openstudy/domain";
import type { CollectionContext } from "../collection-context";

/** Domain failures caused by the request content; the caller maps them (usually to `422`). */
const REQUEST_FAILURE_CODES: ReadonlySet<DomainCommandErrorCode> = new Set([
  "INVALID_COMMAND",
  "ENTITY_NOT_FOUND",
  "ENTITY_ALREADY_EXISTS",
  "INVARIANT_VIOLATION",
  "ORPHAN_CONFIRMATION_REQUIRED",
]);

export type PublicApiCommandFailure = Extract<DomainCommandResult, { ok: false }>;

/** Whether the request content caused this domain failure (see `REQUEST_FAILURE_CODES`). */
export function isRequestFailure(failure: PublicApiCommandFailure): boolean {
  return REQUEST_FAILURE_CODES.has(failure.code);
}

/**
 * Runs one domain command for the PAT's User in their Collection, at the request time.
 * Inside `runConditionalWrite` it nests as a savepoint. Returns the domain failure when
 * the request content caused it, so the operation can map it to an API problem (domain
 * messages may name internal paths; do not echo them). Any other failure (Collection or
 * ownership, idempotency) is unexpected here and throws, becoming the generic `500`.
 */
export function executePublicApiCommand(
  context: CollectionContext,
  command: DomainCommand,
  operationId?: string,
): { readonly ok: true } | PublicApiCommandFailure {
  const result = context.run(command, { operationId });
  if (result.ok) return { ok: true };
  if (isRequestFailure(result)) return result;
  throw new Error(`Domain command ${command.type} failed with ${result.code}.`);
}

/**
 * Runs a command whose request-caused failures were already ruled out (its target and
 * references were checked in the same transaction), so any failure is unexpected and
 * throws, becoming the generic `500`.
 */
export function runPublicApiCommand(
  context: CollectionContext,
  command: DomainCommand,
  operationId?: string,
): void {
  const result = executePublicApiCommand(context, command, operationId);
  if (!result.ok) throw new Error(`Domain command ${command.type} failed with ${result.code}.`);
}
