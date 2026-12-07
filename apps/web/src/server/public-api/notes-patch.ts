import { sanitizeNoteFields } from "@openstudy/card-runtime";
import { findMissingNoteMediaAssetIds, getNoteTypeById } from "@openstudy/db";
import {
  type ApiScope,
  type NoteType,
  normalizeTag,
  type OrphanConfirmationImpact,
} from "@openstudy/domain";
import { executePublicApiCommand } from "./commands";
import {
  conditionalWriteProblems,
  ifMatchParameter,
  requireIfMatch,
  runConditionalWrite,
} from "./conditional-write";
import {
  type CascadeConfirmationSpec,
  CONFIRMATION_HEADER,
  type ConfirmationImpact,
  confirmationHeaderParameter,
  confirmationPreviewProblem,
  confirmationProblems,
  runCascadeConfirmation,
} from "./confirmation";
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
  insufficientScopeProblem,
  notFoundProblem,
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
const MISSING_MEDIA = "References a Media Asset that is not in this Collection.";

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
 * What applying a patch did. An edit that would orphan Cards without
 * `confirmOrphanCards` writes nothing (the command's savepoint rolls back) and reports
 * the Cards it would move to Trash.
 */
export type NotePatchOutcome =
  | { readonly kind: "applied" }
  | { readonly kind: "orphans_cards"; readonly impact: OrphanConfirmationImpact };

/** How `applyNotePatch` runs `note.update`. */
export interface NotePatchOptions {
  /** Moves the Cards the edit stops generating to Trash as Orphaned Cards. */
  readonly confirmOrphanCards?: boolean;
  /** The command's `operationId` (a confirmed write passes `ConfirmedWrite.operationId`). */
  readonly operationId?: string;
}

/**
 * A `/fields/<name>` error for each patched field that adds a reference to a Media Asset
 * not stored in the Collection (missing and other-Collection assets are identical).
 * References the Note already has are never rechecked, matching `note.update`.
 */
function addedMissingMediaErrors(
  context: PublicApiContext,
  noteType: NoteType,
  current: NoteProjection,
  patched: Readonly<Record<string, string>>,
): PublicApiValidationError[] {
  const sanitized = sanitizeNoteFields(noteType, patched);
  const previous = { noteType, fields: current.fields };
  return Object.keys(patched)
    .filter(
      (name) =>
        findMissingNoteMediaAssetIds(
          context.database,
          context.collectionId,
          noteType,
          { [name]: sanitized[name] ?? "" },
          previous,
        ).length > 0,
    )
    .map((name) => ({ pointer: fieldPointer(name), detail: MISSING_MEDIA }));
}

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
  options: NotePatchOptions = {},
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
    if (noteType) {
      const missingMedia = addedMissingMediaErrors(context, noteType, current, patch.fields);
      if (missingMedia.length > 0) throw validationFailedProblem(missingMedia);
    }
    fields = { ...current.fields, ...patch.fields };
  }
  const result = executePublicApiCommand(
    context,
    {
      type: "note.update",
      payload: {
        id: current.id,
        ...(fields !== undefined ? { fields } : {}),
        ...(patch.tags !== undefined ? { tags: patch.tags } : {}),
        ...(options.confirmOrphanCards ? { confirmOrphanCards: true } : {}),
      },
    },
    options.operationId,
  );
  if (result.ok) return { kind: "applied" };
  if (result.code === "ORPHAN_CONFIRMATION_REQUIRED" && result.impact) {
    return { kind: "orphans_cards", impact: result.impact };
  }
  if (result.code === "INVARIANT_VIOLATION" || result.code === "INVALID_COMMAND") {
    throw validationFailedProblem([{ pointer: memberPointer("fields"), detail: INVALID_FIELDS }]);
  }
  throw new Error(`note.update failed with ${result.code}.`);
}

const ORPHAN_SCOPES: readonly ApiScope[] = ["notes:write", "cards:delete"];

/** The cascade-confirmation impact of an edit: the active Cards it would orphan. */
function orphanImpact(outcome: NotePatchOutcome): ConfirmationImpact {
  const cards =
    outcome.kind === "orphans_cards" ? outcome.impact.affectedCards.map((card) => card.cardId) : [];
  return { decks: [], notes: [], cards };
}

const DRY_RUN = Symbol("note patch dry run");

/** What the patch would orphan right now; runs it in a savepoint that always rolls back. */
function dryRunOrphanImpact(
  context: PublicApiContext,
  current: NoteProjection,
  patch: NotePatch,
): ConfirmationImpact {
  let outcome: NotePatchOutcome = { kind: "applied" };
  try {
    context.database.sqlite.transaction(() => {
      outcome = applyNotePatch(context, current, patch);
      throw DRY_RUN;
    })();
  } catch (error) {
    if (error !== DRY_RUN) throw error;
  }
  return orphanImpact(outcome);
}

/**
 * The cascade confirmation of an edit that orphans Cards: the token binds the parsed
 * patch and the orphaned Card IDs, and the confirmed write applies the patch with
 * `confirmOrphanCards`.
 */
function orphaningEdit(
  context: PublicApiContext,
  read: () => NoteProjection | null,
  patch: NotePatch,
): CascadeConfirmationSpec<NoteProjection, NoteProjection | null> {
  return {
    action: "patchNote",
    change: patch,
    read,
    impact: (current) => dryRunOrphanImpact(context, current, patch),
    requiredScopes: () => ORPHAN_SCOPES,
    write: (current, { operationId }) => {
      const outcome = applyNotePatch(context, current, patch, {
        confirmOrphanCards: true,
        operationId,
      });
      if (outcome.kind !== "applied") throw new Error("A confirmed Note edit was not applied.");
      return read();
    },
  };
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
          "Field values (HTML) to replace, keyed by the Note Type's field names. Fields not named keep their values. A name the Note Type does not have is `422`, as is a newly added `openstudy-media://` reference to a Media Asset that is not in this Collection (references the Note already has are kept). HTML is sanitized as in the web app.",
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
      description: [
        "Partially updates a Note's field values and Tags with the same rules as the web app, all or nothing. Editing never converts the Note Type. When new field values generate a new Card, it is created in the Note's established Home Deck (a Card Template's Deck override wins; otherwise the Home Deck of the Note's active Cards, or the Default Deck when it has none); Orphaned Cards whose cloze or template is restored become active again with their Scheduling State intact. `If-Match` must carry the Note's current strong ETag; it is compared inside the write transaction, so a change made since your read (including a Card moved to Trash) is `412` and is never overwritten.",
        "An edit that would stop generating existing Cards moves them to Trash as Orphaned Cards (their Scheduling State is kept), so it needs `cards:delete` (`403` without it) and confirmation. It takes two requests:",
        "1. Without `OpenStudy-Confirmation`, the response is `409 confirmation_required`: `impact.cards` lists the Cards that would be orphaned (`impact.decks` and `impact.notes` are empty), with `etag` and a `confirmationToken` that expires at `expiresAt`. Nothing is written.",
        "2. Repeat the identical request body with `If-Match: <etag>` and `OpenStudy-Confirmation: <confirmationToken>` to apply the edit (`200`).",
        "The token is single use and works only for the same personal access token, Note, and request body while the Note and the Cards the edit orphans are unchanged; otherwise confirmation is refused (`412` for a stale `If-Match`, else `409 confirmation_invalid`). An edit that orphans nothing never needs a token, and sending one with it is `409 confirmation_invalid`.",
        "Checks run in this order: `If-Match` present (`428`), body (`413`, `422`), Note exists (`404`), ETag current (`412`), field names, added Media Asset references, and domain rules (`422`), then for an orphaning edit `cards:delete` (`403`) and the confirmation (`409`).",
      ].join("\n\n"),
      tags: ["Notes"],
      parameters: [
        idPathParameter("id", "The Note ID."),
        ifMatchParameter,
        confirmationHeaderParameter,
      ],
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
          insufficientScopeProblem(["notes:write"]),
          insufficientScopeProblem(["cards:delete"]),
          notFoundProblem(),
          ...confirmationProblems({
            decks: [],
            notes: [],
            cards: ["5c6d7e8f-9a0b-4c1d-8e2f-3a4b5c6d7e8f"],
          }),
          ...conditionalWriteProblems(),
          payloadTooLargeProblem(2_097_152),
          validationFailedProblem([
            { pointer: "/noteTypeId", detail: '"noteTypeId" is read-only.' },
          ]),
          validationFailedProblem([{ pointer: "/fields/Extra", detail: UNKNOWN_FIELD }]),
          validationFailedProblem([{ pointer: "/fields/Back", detail: MISSING_MEDIA }]),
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
      const confirmation = orphaningEdit(context, read, patch);
      // A token always goes through the confirmation runner, so one sent with an edit
      // that no longer orphans anything is refused rather than ignored.
      const updated = context.request.headers.has(CONFIRMATION_HEADER)
        ? runCascadeConfirmation(context, confirmation)
        : runConditionalWrite(context.database, {
            ifMatch,
            read,
            write: (current) => {
              const outcome = applyNotePatch(context, current, patch);
              if (outcome.kind === "orphans_cards") {
                throw confirmationPreviewProblem(
                  context,
                  confirmation,
                  current,
                  orphanImpact(outcome),
                );
              }
              return read();
            },
          });
      if (!updated) throw new Error("The patched Note could not be read back.");
      return resourceResponse(updated);
    },
  },
];
