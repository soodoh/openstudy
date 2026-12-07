import { getNoteTypeById } from "@openstudy/db";
import { normalizeTag, type OrphanConfirmationImpact } from "@openstudy/domain";
import { executePublicApiCommand } from "./commands";
import {
  conditionalWriteProblems,
  ifMatchParameter,
  requireIfMatch,
  runConditionalWrite,
} from "./conditional-write";
import { NOTE_EXAMPLE, type NoteProjection, readNoteProjection } from "./notes";
import {
  documentProblems,
  documentResource,
  idPathParameter,
  type PublicApiSchemaGroup,
  schemaRef,
} from "./openapi";
import type { PublicApiContext, PublicApiOperation } from "./operation";
import {
  notFoundProblem,
  PublicApiProblem,
  type PublicApiValidationError,
  validationFailedProblem,
} from "./problem";
import {
  memberPointer,
  payloadTooLargeProblem,
  readJsonObjectBody,
  unacceptedMemberErrors,
} from "./request-body";
import { resourceResponse } from "./responses";

/** The documented mutable Note members. Everything else in the projection is read-only. */
export interface NotePatch {
  /** Field values to replace, by field name; fields not named keep their values. */
  readonly fields?: Readonly<Record<string, string>>;
  /** The Note's complete new Tag list. */
  readonly tags?: readonly string[];
}

const NOTE_PATCH_FIELDS = ["fields", "tags"] as const;
const NOTE_READ_ONLY_FIELDS = ["id", "noteTypeId", "cardIds", "createdAt", "updatedAt"] as const;

const TAG_RULE = "Must be a Tag name; levels are separated by `::` and contain no spaces.";
const UNKNOWN_FIELD = "Not a field of this Note's Note Type.";
const INVALID_FIELDS = "These field values are not valid for this Note's Note Type.";

function fieldPointer(name: string): string {
  return `${memberPointer("fields")}${memberPointer(name)}`;
}

function parseFieldsMember(value: unknown, errors: PublicApiValidationError[]) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    errors.push({
      pointer: memberPointer("fields"),
      detail: "Must be an object of field values keyed by field name.",
    });
    return undefined;
  }
  const entries = Object.entries(value);
  if (entries.length === 0) {
    errors.push({ pointer: memberPointer("fields"), detail: "Name at least one field." });
    return undefined;
  }
  const fields: Record<string, string> = {};
  for (const [name, fieldValue] of entries) {
    if (typeof fieldValue === "string") fields[name] = fieldValue;
    else errors.push({ pointer: fieldPointer(name), detail: "Must be a string." });
  }
  return fields;
}

function parseTagsMember(value: unknown, errors: PublicApiValidationError[]) {
  if (!Array.isArray(value)) {
    errors.push({ pointer: memberPointer("tags"), detail: "Must be an array of Tag names." });
    return undefined;
  }
  value.forEach((tag, index) => {
    if (typeof tag !== "string" || normalizeTag(tag) === null) {
      errors.push({ pointer: `${memberPointer("tags")}/${index}`, detail: TAG_RULE });
    }
  });
  return value as string[];
}

/** Validates a `PATCH /notes/{id}` body (`422` naming each invalid member). */
export function parseNotePatch(body: Readonly<Record<string, unknown>>): NotePatch {
  const errors = unacceptedMemberErrors(body, NOTE_PATCH_FIELDS, NOTE_READ_ONLY_FIELDS);
  const patch: { fields?: Record<string, string>; tags?: string[] } = {};
  if (Object.hasOwn(body, "fields")) patch.fields = parseFieldsMember(body.fields, errors);
  if (Object.hasOwn(body, "tags")) patch.tags = parseTagsMember(body.tags, errors);
  if (errors.length === 0 && Object.keys(patch).length === 0) {
    errors.push({
      pointer: "",
      detail: `Provide at least one of ${NOTE_PATCH_FIELDS.join(", ")}.`,
    });
  }
  if (errors.length > 0) throw validationFailedProblem(errors);
  return patch;
}

/**
 * What applying a patch did. An edit that would orphan Cards writes nothing (the
 * command's savepoint rolls back) and reports the Cards it would move to Trash.
 */
export type NotePatchOutcome =
  | { readonly kind: "applied" }
  | { readonly kind: "orphans_cards"; readonly impact: OrphanConfirmationImpact };

/**
 * Applies a parsed patch inside the conditional-write transaction with the web app's
 * `note.update` command, so field sanitizing, Tag normalization, and Card reconciliation
 * (ADR-0005) are shared. Named fields are merged over the current values; the Note Type
 * never changes. New Cards get their Home Deck from the shared authoring rules (a Card
 * Template's Deck override, else the Home Deck of the Note's active Cards, else the
 * Default Deck). Throws `422` for a field the Note Type does not have or values it
 * rejects.
 */
export function applyNotePatch(
  context: PublicApiContext,
  current: NoteProjection,
  patch: NotePatch,
): NotePatchOutcome {
  let fields: Record<string, string> | undefined;
  if (patch.fields !== undefined) {
    const noteType = getNoteTypeById(context.database, context.collectionId, current.noteTypeId);
    const names = new Set(noteType?.fields.map((field) => field.name));
    const unknown = Object.keys(patch.fields).filter((name) => !names.has(name));
    if (unknown.length > 0) {
      throw validationFailedProblem(
        unknown.map((name) => ({ pointer: fieldPointer(name), detail: UNKNOWN_FIELD })),
      );
    }
    fields = { ...current.fields, ...patch.fields };
  }
  const result = executePublicApiCommand(context, {
    type: "note.update",
    payload: {
      id: current.id,
      ...(fields !== undefined ? { fields } : {}),
      ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
    },
  });
  if (result.ok) return { kind: "applied" };
  if (result.code === "ORPHAN_CONFIRMATION_REQUIRED" && result.impact) {
    return { kind: "orphans_cards", impact: result.impact };
  }
  if (result.code === "INVARIANT_VIOLATION" || result.code === "INVALID_COMMAND") {
    throw validationFailedProblem([{ pointer: memberPointer("fields"), detail: INVALID_FIELDS }]);
  }
  throw new Error(`note.update failed with ${result.code}.`);
}

/** `409`: the edit would orphan Cards, and this operation does not confirm that. */
export function orphanConfirmationRequiredProblem(affectedCount: number): PublicApiProblem {
  return new PublicApiProblem("orphan_confirmation_required", {
    detail: `This edit would move ${affectedCount} ${affectedCount === 1 ? "Card" : "Cards"} to Trash as Orphaned Cards. Nothing was written. Change the edit so every existing Card is still generated.`,
  });
}

/** `components.schemas` for Note writes; registered in `operations.ts`. */
export const notePatchSchemas: PublicApiSchemaGroup = {
  NotePatch: {
    type: "object",
    description:
      "A partial update of a Note's field values and Tags. Omitted members are unchanged. Any other member, including the read-only `id`, `noteTypeId`, `cardIds`, `createdAt`, and `updatedAt`, is `422`: the Note Type cannot be changed and Cards are generated, never assigned.",
    additionalProperties: false,
    minProperties: 1,
    properties: {
      fields: {
        type: "object",
        description:
          "Field values (HTML) to replace, keyed by the Note Type's field names. Fields not named keep their values. A name the Note Type does not have is `422`. HTML is sanitized as in the web app.",
        minProperties: 1,
        additionalProperties: { type: "string" },
      },
      tags: {
        type: "array",
        description:
          "The Note's complete new Tag list (it replaces the current Tags; `[]` removes them all). Hierarchical Tags use `::` between levels; levels contain no spaces.",
        items: { type: "string", minLength: 1 },
      },
    },
  },
};

const PATCHED_EXAMPLE: NoteProjection = {
  ...NOTE_EXAMPLE,
  fields: { ...NOTE_EXAMPLE.fields, Back: "Tokyo (東京)" },
  updatedAt: "2026-03-05T08:09:10.000Z",
};

export const notePatchOperations: readonly PublicApiOperation[] = [
  {
    operationId: "patchNote",
    method: "PATCH",
    path: "/notes/{id}",
    requiredScopes: ["notes:write"],
    openapi: {
      summary: "Update a Note",
      description:
        "Partially updates a Note's field values and Tags with the same rules as the web app, all or nothing. Editing never converts the Note Type. When new field values generate a new Card, it is created in the Note's established Home Deck (a Card Template's Deck override wins; otherwise the Home Deck of the Note's active Cards, or the Default Deck when it has none); Orphaned Cards whose cloze or template is restored become active again with their Scheduling State intact. An edit that would stop generating an existing Card (creating an Orphaned Card) is refused with `409 orphan_confirmation_required` and nothing is written. `If-Match` must carry the Note's current strong ETag; it is compared inside the write transaction, so a change made since your read (including a Card moved to Trash) is `412` and is never overwritten.\n\nChecks run in this order: `If-Match` present (`428`), body (`413`, `422`), Note exists (`404`), ETag current (`412`), field names and domain rules (`422`), orphaned Cards (`409`).",
      tags: ["Notes"],
      parameters: [idPathParameter("id", "The Note ID."), ifMatchParameter],
      requestBody: {
        required: true,
        content: {
          "application/json": {
            schema: schemaRef("NotePatch"),
            examples: {
              fields: { value: { fields: { Back: "Tokyo (東京)" } } },
              tags: { value: { tags: ["Capitals", "geo::asia::east"] } },
            },
          },
        },
      },
      responses: {
        ...documentResource({
          description: "The updated Note, with its new ETag.",
          schema: schemaRef("Note"),
          example: PATCHED_EXAMPLE,
        }),
        ...documentProblems(
          notFoundProblem(),
          orphanConfirmationRequiredProblem(1),
          ...conditionalWriteProblems(),
          payloadTooLargeProblem(2_097_152),
          validationFailedProblem([
            { pointer: "/noteTypeId", detail: '"noteTypeId" is read-only.' },
          ]),
          validationFailedProblem([{ pointer: "/fields/Extra", detail: UNKNOWN_FIELD }]),
          validationFailedProblem([{ pointer: "/tags/0", detail: TAG_RULE }]),
        ),
      },
    },
    async handle(context) {
      const ifMatch = requireIfMatch(context.request);
      const patch = parseNotePatch(
        await readJsonObjectBody(context.request, context.config.limits.maxApiBodyBytes),
      );
      const noteId = context.params.id ?? "";
      const read = () => readNoteProjection(context.database, context.collectionId, noteId);
      const updated = runConditionalWrite(context.database, {
        ifMatch,
        read,
        write: (current) => {
          const outcome = applyNotePatch(context, current, patch);
          if (outcome.kind === "orphans_cards") {
            throw orphanConfirmationRequiredProblem(outcome.impact.affectedCount);
          }
          return read();
        },
      });
      if (!updated) throw new Error("The patched Note could not be read back.");
      return resourceResponse(updated);
    },
  },
];
