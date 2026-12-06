import {
  buildSearchableFieldMaps,
  computeNoteMediaFlags,
  resolveCardTemplateName,
} from "@openstudy/card-runtime";
import {
  buildDeckTree,
  type Card,
  type CollectionSnapshot,
  evaluateSearchExpr,
  getDeckAncestorIds,
  isOfflineEditableField,
  parseSearchQuery,
  resolveDeckPath,
  type SearchableCardDocument,
  type SearchExpr,
  type SearchPredicate,
} from "@openstudy/domain";
import { getStudyDay } from "@openstudy/scheduler";

const needsReviewHistory = {
  text: false,
  deck: false,
  tag: false,
  tag_none: false,
  note_type: false,
  card_template: false,
  field: false,
  is: false,
  has: false,
  prop: false,
  added: false,
  rated: true,
} satisfies Record<SearchPredicate["type"], boolean>;

function usesReviewHistory(expr: SearchExpr): boolean {
  switch (expr.kind) {
    case "and":
    case "or":
      return expr.children.some(usesReviewHistory);
    case "not":
    case "group":
      return usesReviewHistory(expr.child);
    case "predicate":
      return needsReviewHistory[expr.predicate.type];
    default: {
      const exhaustive: never = expr;
      return exhaustive;
    }
  }
}

export function createOfflineBrowser(snapshot: CollectionSnapshot) {
  const deckTree = buildDeckTree(snapshot.decks);
  const decksById = new Map(
    snapshot.decks.filter((deck) => deck.trashedAt === null).map((deck) => [deck.id, deck]),
  );
  const deckPaths = new Map(
    [...decksById.keys()].map((id) => [id, resolveDeckPath(id, decksById)]),
  );
  const deckScopes = new Map(
    [...decksById.keys()].map((id) => [id, new Set([id, ...getDeckAncestorIds(id, decksById)])]),
  );
  const noteTypes = new Map(snapshot.noteTypes.map((type) => [type.id, type]));
  const mimeTypes = new Map(snapshot.mediaAssets.map((asset) => [asset.id, asset.mimeType]));
  const cardsByNoteId = new Map<string, Card[]>();
  for (const card of snapshot.cards) {
    if (card.trashedAt !== null || !deckPaths.has(card.deckId)) continue;
    const cards = cardsByNoteId.get(card.noteId);
    if (cards) cards.push(card);
    else cardsByNoteId.set(card.noteId, [card]);
  }
  const entries = snapshot.notes
    .flatMap((note) => {
      const type = noteTypes.get(note.noteTypeId);
      const cards = cardsByNoteId.get(note.id) ?? [];
      if (note.trashedAt !== null || !type) return [];
      const { plainFields, normalizedFields, sortFieldDisplay } = buildSearchableFieldMaps(
        type,
        note.fields,
      );
      const media = computeNoteMediaFlags(type, note.fields, mimeTypes);
      return [
        {
          id: note.id,
          title: sortFieldDisplay,
          typeKind: type.kind,
          fields: plainFields,
          editableFields: Object.fromEntries(
            type.fields.flatMap(({ name, kind }) =>
              isOfflineEditableField(kind) && Object.hasOwn(note.fields, name)
                ? [[name, note.fields[name]]]
                : [],
            ),
          ),
          tags: note.tags,
          cards: cards.map((card) => ({
            id: card.id,
            deckId: card.deckId,
            doc: {
              cardId: card.id,
              noteId: note.id,
              deckPath: deckPaths.get(card.deckId) ?? "",
              templateName: resolveCardTemplateName(type, card.generationKey),
              noteTypeName: type.name,
              fields: plainFields,
              normalizedFields,
              tags: note.tags,
              scheduling: card.scheduling,
              media,
              ratedStudyDays: [],
              createdStudyDay: getStudyDay(card.createdAt, snapshot.collection),
            } satisfies SearchableCardDocument,
          })),
        },
      ];
    })
    .sort((a, b) => a.title.localeCompare(b.title));

  return {
    deckTree,
    deckPaths,
    search(query: string, deckId?: string) {
      const parsed = parseSearchQuery(query);
      const diagnostics = parsed.diagnostics.map(({ message }) => message);
      if (parsed.ast && usesReviewHistory(parsed.ast))
        diagnostics.push("rated: is unavailable offline because it requires Review history.");
      if (diagnostics.length > 0) return { ok: false, diagnostics } as const;
      const now = Date.now();
      const context = { now, currentStudyDay: getStudyDay(now, snapshot.collection) };
      return {
        ok: true,
        notes: entries.filter(
          (note) =>
            (!deckId && !parsed.ast) ||
            note.cards.some(
              (card) =>
                (!deckId || deckScopes.get(card.deckId)?.has(deckId)) &&
                evaluateSearchExpr(parsed.ast, card.doc, context),
            ),
        ),
      } as const;
    },
  };
}
