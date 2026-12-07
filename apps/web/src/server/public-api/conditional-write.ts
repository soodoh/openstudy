import type { OpenStudyDatabase } from "@openstudy/db";
import type { OpenApiParameter } from "./openapi-types";
import { notFoundProblem, PublicApiProblem } from "./problem";
import { computeStrongEtag } from "./responses";

/**
 * The entity tags a client sent in `If-Match`. Every `PATCH` and `DELETE` requires one;
 * read it with `requireIfMatch` before parsing the body, then pass it to
 * `runConditionalWrite`.
 */
export interface IfMatchCondition {
  readonly entityTags: readonly string[];
}

/** `428`: the request is a conditional write sent without `If-Match`. */
export function preconditionRequiredProblem(): PublicApiProblem {
  return new PublicApiProblem("precondition_required", {
    detail:
      "This request must be conditional. Send If-Match with the strong ETag from your latest read of the resource.",
  });
}

/** `412`: `If-Match` names no current strong ETag; nothing was written. */
export function preconditionFailedProblem(): PublicApiProblem {
  return new PublicApiProblem("precondition_failed", {
    detail:
      "The resource changed since the ETag in If-Match was issued. Read it again and retry with the new ETag.",
  });
}

/**
 * Reads `If-Match` or throws `428`. `*` is refused with `428` too: it would match any
 * current representation and so would not protect against lost updates. A list of tags
 * is accepted; weak (`W/`) or malformed tags never match (strong comparison), so they
 * end in `412` rather than `428`.
 */
export function requireIfMatch(request: Request): IfMatchCondition {
  const header = request.headers.get("if-match");
  if (header === null) throw preconditionRequiredProblem();
  const entityTags = header
    .split(",")
    .map((tag) => tag.trim())
    .filter((tag) => tag.length > 0);
  if (entityTags.length === 0 || entityTags.includes("*")) throw preconditionRequiredProblem();
  return { entityTags };
}

/** Strong comparison (RFC 9110 §8.8.3.2): a weak tag never matches. */
export function ifMatchSatisfied(condition: IfMatchCondition, currentEtag: string): boolean {
  return condition.entityTags.some((tag) => !tag.startsWith("W/") && tag === currentEtag);
}

export interface ConditionalWriteOptions<Projection, Result> {
  readonly ifMatch: IfMatchCondition;
  /**
   * Reads the target's current public projection, or null for the shared `404`. Must be
   * synchronous (it runs inside the write transaction) and must be the same projection
   * the read operation hashes into its ETag.
   */
  readonly read: () => Projection | null;
  /**
   * Applies the change once the precondition holds; runs in the same transaction, so a
   * thrown `PublicApiProblem` rolls back every step. Domain commands run through
   * `executeCollectionCommand` nest as savepoints.
   */
  readonly write: (current: Projection) => Result;
}

/**
 * Reads the target of a conditional request (`404` when `read` gives null) and, when
 * `ifMatch` is given, compares it with the target's current strong ETag (`412`). Call it
 * inside the transaction that acts on the target.
 */
export function readConditionalTarget<Projection>(
  read: () => Projection | null,
  ifMatch: IfMatchCondition | null,
): Projection {
  const current = read();
  if (current === null) throw notFoundProblem();
  if (ifMatch && !ifMatchSatisfied(ifMatch, computeStrongEtag(current))) {
    throw preconditionFailedProblem();
  }
  return current;
}

/**
 * The shared conditional-write rule for every `PATCH` and `DELETE`: in one immediate
 * transaction, read the target (`404`), compare `If-Match` with its current strong ETag
 * (`412`), then write. A change committed between the client's read and this write is
 * therefore always detected and never silently overwritten.
 */
export function runConditionalWrite<Projection, Result>(
  database: OpenStudyDatabase,
  options: ConditionalWriteOptions<Projection, Result>,
): Result {
  return database.sqlite
    .transaction((): Result => options.write(readConditionalTarget(options.read, options.ifMatch)))
    .immediate();
}

/** The `If-Match` header parameter for a conditional operation's OpenAPI doc. */
export const ifMatchParameter: OpenApiParameter = {
  name: "If-Match",
  in: "header",
  required: true,
  description:
    "The strong ETag from your latest read of this resource. Missing (or `*`) is `428 precondition_required`; a tag that is not the current ETag is `412 precondition_failed` and nothing is written. Weak tags never match.",
  schema: { type: "string", minLength: 1 },
};

/** The `428` and `412` problems every conditional operation documents. */
export function conditionalWriteProblems(): readonly PublicApiProblem[] {
  return [preconditionRequiredProblem(), preconditionFailedProblem()];
}
