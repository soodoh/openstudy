import {
  DEFAULT_FILTERED_DECK_CRAM_DELAYS,
  type FilteredDeck,
  type FilteredDeckSortOrder,
  parseSearchQuery,
  type SearchExpr,
  validateFilteredDeckCramDelays,
  validateFilteredDeckFilters,
} from "@openstudy/domain";
import type { AnkiCard, AnkiDeck, AnkiFilteredDeck } from "./types";

export const ANKI_FILTERED_DECK_ORDER: Readonly<Record<FilteredDeckSortOrder, number>> = {
  oldest_seen_first: 0,
  random: 1,
  increasing_intervals: 2,
  decreasing_intervals: 3,
  most_lapses: 4,
  order_added: 5,
  order_due: 6,
  latest_added_first: 7,
  relative_overdueness: 10,
};
const FILTER_ORDER_BY_ANKI_VALUE = new Map(
  (Object.keys(ANKI_FILTERED_DECK_ORDER) as FilteredDeckSortOrder[]).map((order) => [
    ANKI_FILTERED_DECK_ORDER[order],
    order,
  ]),
);

function supportsAnkiSearch(expr: SearchExpr): boolean {
  switch (expr.kind) {
    case "and":
    case "or":
      return expr.children.every(supportsAnkiSearch);
    case "not":
    case "group":
      return supportsAnkiSearch(expr.child);
    case "predicate": {
      const predicate = expr.predicate;
      switch (predicate.type) {
        case "deck":
          return (
            !predicate.exact && !["current", "filtered"].includes(predicate.path.toLowerCase())
          );
        case "text":
          return predicate.quoted || !predicate.value.includes(":");
        case "is":
          return ["new", "learn", "suspended", "buried"].includes(predicate.state);
        case "tag":
        case "tag_none":
        case "note_type":
          return true;
        case "card_template":
          return !/^\d+$/.test(predicate.name);
        case "field":
        case "has":
        case "prop":
        case "added":
        case "rated":
          return false;
      }
    }
  }
}

type FilteredDeckDefinition = Pick<FilteredDeck, "name" | "filters" | "reschedule" | "cramDelays">;
type FilteredDeckMapping =
  | { ok: true; definition: FilteredDeckDefinition; issues: string[] }
  | { ok: false; reason: string };

export function mapAnkiFilteredDeck(source: AnkiFilteredDeck): FilteredDeckMapping {
  const name = source.name.trim().normalize("NFC");
  if (!name || name.length > 160)
    return { ok: false, reason: "Unsupported Filtered Deck name; definition skipped" };
  const filters = [];
  for (const { search, limit, order } of source.searchTerms) {
    // Bound the recursive search parser before inspecting untrusted archive text.
    if (search.length > 4096 || (search.match(/\(/g)?.length ?? 0) > 64 || /-{64}/.test(search))
      return {
        ok: false,
        reason: "Filtered Deck search exceeds supported bounds; definition skipped",
      };
    const parsed = parseSearchQuery(search);
    if (
      parsed.diagnostics.length > 0 ||
      /[\\*_]/.test(search) ||
      (parsed.ast && !supportsAnkiSearch(parsed.ast))
    )
      return { ok: false, reason: "Unsupported Anki search syntax; definition skipped" };
    const mappedOrder = FILTER_ORDER_BY_ANKI_VALUE.get(order);
    if (!mappedOrder)
      return { ok: false, reason: "Unsupported Filtered Deck sort order; definition skipped" };
    filters.push({ search, limit, order: mappedOrder });
  }
  if (!validateFilteredDeckFilters(filters).ok)
    return {
      ok: false,
      reason: "Unsupported Filtered Deck filter count or Card limit; definition skipped",
    };

  const issues: string[] = [];
  const defaults = DEFAULT_FILTERED_DECK_CRAM_DELAYS;
  let cramDelays = defaults;
  if (!source.reschedule) {
    const projected = {
      againMinutes: source.previewAgainSecs
        ? source.previewAgainSecs / 60
        : source.previewDelay || defaults.againMinutes,
      hardMinutes: source.previewHardSecs ? source.previewHardSecs / 60 : defaults.hardMinutes,
      goodMinutes: source.previewGoodSecs ? source.previewGoodSecs / 60 : defaults.goodMinutes,
    };
    if (validateFilteredDeckCramDelays(projected).ok) cramDelays = projected;
    else issues.push("Invalid Filtered Deck repeat delays; using OpenStudy defaults");
    if (source.legacyDelays.length > 0)
      issues.push("Legacy Filtered Deck learning steps were not imported");
  }
  return {
    ok: true,
    definition: { name, filters, reschedule: source.reschedule, cramDelays },
    issues,
  };
}

export function resolveAnkiCardHomeDeck(
  card: Pick<AnkiCard, "deckId" | "originalDeckId">,
  decksById: ReadonlyMap<number, AnkiDeck>,
): number | null {
  const current = decksById.get(card.deckId);
  if (current?.kind === "normal" && card.originalDeckId === 0) return current.id;
  if (current?.kind !== "filtered" || card.originalDeckId === 0) return null;
  const home = decksById.get(card.originalDeckId);
  return home?.kind === "normal" ? home.id : null;
}
