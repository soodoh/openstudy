import { computeDeckTrashImpact } from "@openstudy/db";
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
import { readDeckProjection } from "./decks";
import { documentProblems, idPathParameter } from "./openapi";
import type { PublicApiContext, PublicApiOperation } from "./operation";
import { insufficientScopeProblem, notFoundProblem, PublicApiProblem } from "./problem";

/** `409`: the Default Deck, or a subtree containing it, cannot move to Trash. */
export function defaultDeckProtectedProblem(): PublicApiProblem {
  return new PublicApiProblem("default_deck_protected", {
    detail:
      "This Deck is the Collection's Default Deck or contains it, so it cannot be moved to Trash.",
  });
}

/** The records a Deck subtree trash would move, or `409` when it holds the Default Deck. */
function deckTrashImpact(context: PublicApiContext, deckId: string): ConfirmationImpact {
  const impact = computeDeckTrashImpact(context.database, context.collectionId, deckId);
  if (impact.containsDefaultDeck) throw defaultDeckProtectedProblem();
  return { decks: impact.deckIds, notes: impact.noteIds, cards: impact.cardIds };
}

/** `decks:delete` always; `cards:delete` and `notes:delete` only when such records move. */
function deckTrashScopes(impact: ConfirmationImpact): readonly ApiScope[] {
  return [
    "decks:delete",
    ...(impact.cards.length > 0 ? (["cards:delete"] as const) : []),
    ...(impact.notes.length > 0 ? (["notes:delete"] as const) : []),
  ];
}

/** `DELETE /decks/{id}`: moves a Deck subtree to Trash after confirmation. */
export const deckTrashOperations: readonly PublicApiOperation[] = [
  {
    operationId: "trashDeck",
    method: "DELETE",
    path: "/decks/{id}",
    requiredScopes: ["decks:delete"],
    openapi: {
      summary: "Move a Deck subtree to Trash",
      description: [
        "Moves the Deck, its active descendant Decks, and every active Card whose Home Deck is in that subtree to Trash together (descendant Decks and Cards already in Trash stay as they are). A Note moves to Trash only when none of its Cards stays active in another Deck; a Note with a surviving sibling Card elsewhere stays active and is not in the impact. Nothing is partially trashed. It takes two requests:",
        "1. Without `OpenStudy-Confirmation`, the response is `409 confirmation_required`: `impact` lists the Deck, Card, and Note IDs that would move, with `etag` and a `confirmationToken` that expires at `expiresAt`. Nothing is written. An empty Deck has the same two steps; its impact lists only Decks.",
        "2. Repeat the request with `If-Match: <etag>` and `OpenStudy-Confirmation: <confirmationToken>` to move exactly that impact to Trash (`204`).",
        "Scopes depend on the impact: `decks:delete` always, plus `cards:delete` when Cards move and `notes:delete` when Notes move. They are checked before the preview is shown (`403`) and again on confirmation.",
        "The token is single use and works only for the same personal access token and Deck. If the Deck or its impact changed since the preview (for example, a Card was added to the subtree), confirmation is refused (`412` for a stale `If-Match`, otherwise `409 confirmation_invalid`) and nothing is written; request a fresh preview. The Collection's Default Deck, and any Deck whose subtree contains it, cannot be trashed (`409 default_deck_protected`). A Deck in Trash or a Filtered Deck ID is `404`, the same as a missing one.",
      ].join("\n\n"),
      tags: ["Decks"],
      parameters: [
        idPathParameter("id", "The Deck ID."),
        cascadeIfMatchParameter,
        confirmationHeaderParameter,
      ],
      responses: {
        204: { description: "The Deck subtree and the listed Cards and Notes are in Trash." },
        ...documentProblems(
          insufficientScopeProblem(["decks:delete", "cards:delete", "notes:delete"]),
          notFoundProblem(),
          ...confirmationProblems({
            decks: ["0d6c2f4a-8b1e-4c3d-9a5f-7e2b1c0d9e8f", "1e7d3a5b-9c2f-4d4e-8b6a-0f3c2d1e0a9b"],
            notes: ["3a9d5c1e-2b4f-4e6a-8c0d-1e2f3a4b5c6d"],
            cards: ["4b5c6d7e-8f90-4a1b-9c2d-3e4f5a6b7c8d", "5c6d7e8f-9a0b-4c1d-8e2f-3a4b5c6d7e8f"],
          }),
          defaultDeckProtectedProblem(),
          preconditionFailedProblem(),
          preconditionRequiredProblem(),
        ),
      },
    },
    handle(context) {
      const deckId = context.params.id ?? "";
      runCascadeConfirmation(context, {
        action: "trashDeck",
        read: () => readDeckProjection(context.database, context.collectionId, deckId),
        impact: (deck) => deckTrashImpact(context, deck.id),
        requiredScopes: deckTrashScopes,
        write: (deck, { operationId }) => {
          const result = executePublicApiCommand(
            context,
            { type: "deck.trash", payload: { id: deck.id } },
            operationId,
          );
          if (!result.ok) throw new Error(`deck.trash failed with ${result.code}.`);
        },
      });
      return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
    },
  },
];
