import type { ApiScope } from "@openstudy/domain";
import { executePublicApiCommand } from "./commands";
import { preconditionFailedProblem, preconditionRequiredProblem } from "./conditional-write";
import {
  type ConfirmationImpact,
  cascadeIfMatchParameter,
  confirmationHeaderParameter,
  confirmationProblems,
  runCascadeConfirmation,
} from "./confirmation";
import { readNoteProjection } from "./notes";
import { documentProblems, idPathParameter } from "./openapi";
import type { PublicApiOperation } from "./operation";
import { insufficientScopeProblem, notFoundProblem } from "./problem";

/** `notes:delete` always; `cards:delete` only when active Cards move with the Note. */
function noteTrashScopes(impact: ConfirmationImpact): readonly ApiScope[] {
  return ["notes:delete", ...(impact.cards.length > 0 ? (["cards:delete"] as const) : [])];
}

/** `DELETE /notes/{id}`: moves a Note and its active Cards to Trash after confirmation. */
export const noteTrashOperations: readonly PublicApiOperation[] = [
  {
    operationId: "trashNote",
    method: "DELETE",
    path: "/notes/{id}",
    requiredScopes: ["notes:delete"],
    openapi: {
      summary: "Move a Note to Trash",
      description: [
        "Moves the Note and all of its active Cards to Trash together (Cards already in Trash, including Orphaned Cards, stay as they are). Nothing is partially trashed. It takes two requests:",
        "1. Without `OpenStudy-Confirmation`, the response is `409 confirmation_required`: `impact` lists the Note ID and its active Card IDs, with `etag` and a `confirmationToken` that expires at `expiresAt`. Nothing is written.",
        "2. Repeat the request with `If-Match: <etag>` and `OpenStudy-Confirmation: <confirmationToken>` to move them to Trash (`204`).",
        "Scopes depend on the impact: `notes:delete` always, plus `cards:delete` when active Cards move. They are checked before the preview is shown (`403`) and again on confirmation.",
        "The token is single use and works only for the same personal access token and Note. If the Note changed since the preview (its fields, Tags, or active Cards), confirmation is refused (`412` for a stale `If-Match`, otherwise `409 confirmation_invalid`); request a fresh preview. A Note in Trash is `404`, the same as a missing one.",
      ].join("\n\n"),
      tags: ["Notes"],
      parameters: [
        idPathParameter("id", "The Note ID."),
        cascadeIfMatchParameter,
        confirmationHeaderParameter,
      ],
      responses: {
        204: { description: "The Note and its active Cards are in Trash." },
        ...documentProblems(
          insufficientScopeProblem(["notes:delete", "cards:delete"]),
          notFoundProblem(),
          ...confirmationProblems({
            decks: [],
            notes: ["3a9d5c1e-2b4f-4e6a-8c0d-1e2f3a4b5c6d"],
            cards: ["4b5c6d7e-8f90-4a1b-9c2d-3e4f5a6b7c8d", "5c6d7e8f-9a0b-4c1d-8e2f-3a4b5c6d7e8f"],
          }),
          preconditionFailedProblem(),
          preconditionRequiredProblem(),
        ),
      },
    },
    handle(context) {
      const noteId = context.params.id ?? "";
      runCascadeConfirmation(context, {
        action: "trashNote",
        read: () => readNoteProjection(context.database, context.collectionId, noteId),
        impact: (note) => ({ decks: [], notes: [note.id], cards: note.cardIds }),
        requiredScopes: noteTrashScopes,
        write: (note, { operationId }) => {
          const result = executePublicApiCommand(
            context,
            { type: "note.trash", payload: { id: note.id } },
            operationId,
          );
          if (!result.ok) throw new Error(`note.trash failed with ${result.code}.`);
        },
      });
      return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
    },
  },
];
