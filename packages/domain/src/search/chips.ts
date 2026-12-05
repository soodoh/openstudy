import { RATING_LABELS } from "../models";
import { parseSearchQuery } from "./parser";
import type { SearchExpr, SearchFilterChip, SearchIsState, SearchPredicate } from "./types";

const NEEDS_QUOTING_PATTERN = /[\s()"\\]/;

const IS_STATE_LABELS: Readonly<Record<SearchIsState, string>> = {
  new: "New",
  learn: "Learning",
  review: "Review",
  due: "Due",
  suspended: "Suspended",
  buried: "Buried",
  leech: "Leech",
  filtered: "Filtered",
};

function quoteIfNeeded(value: string, forceQuote = false): string {
  if (!forceQuote && value.length > 0 && !NEEDS_QUOTING_PATTERN.test(value)) {
    return value;
  }
  const escaped = value.replaceAll("\\", "\\\\").replaceAll('"', '\\"');
  return `"${escaped}"`;
}

export function serializeSearchPredicate(predicate: SearchPredicate, negated = false): string {
  const prefix = negated ? "-" : "";
  switch (predicate.type) {
    case "text":
      return `${prefix}${quoteIfNeeded(predicate.value, predicate.quoted)}`;
    case "deck":
      return predicate.exact
        ? `${prefix}deck:exact:${quoteIfNeeded(predicate.path)}`
        : `${prefix}deck:${quoteIfNeeded(predicate.path)}`;
    case "tag":
      return `${prefix}tag:${quoteIfNeeded(predicate.tag)}`;
    case "tag_none":
      return `${prefix}tag:none`;
    case "note_type":
      return `${prefix}note:${quoteIfNeeded(predicate.name)}`;
    case "card_template":
      return `${prefix}card:${quoteIfNeeded(predicate.name)}`;
    case "field": {
      const fieldPart =
        predicate.fieldName.includes(":") || NEEDS_QUOTING_PATTERN.test(predicate.fieldName)
          ? quoteIfNeeded(predicate.fieldName, true)
          : predicate.fieldName;
      return `${prefix}field:${fieldPart}:${quoteIfNeeded(predicate.value)}`;
    }
    case "is":
      return `${prefix}is:${predicate.state}`;
    case "has":
      return `${prefix}has:${predicate.mediaKind}`;
    case "prop":
      return `${prefix}prop:${predicate.property}${predicate.operator}${predicate.value}`;
    case "added":
      return `${prefix}added:${predicate.days}`;
    case "rated":
      return predicate.rating !== undefined
        ? `${prefix}rated:${predicate.days}:${predicate.rating}`
        : `${prefix}rated:${predicate.days}`;
    default: {
      const exhaustive: never = predicate;
      return exhaustive;
    }
  }
}

export function formatSearchPredicateLabel(predicate: SearchPredicate, negated = false): string {
  const notPrefix = negated ? "NOT " : "";
  switch (predicate.type) {
    case "text":
      return `${notPrefix}"${predicate.value}"`;
    case "deck":
      return `${notPrefix}${predicate.exact ? "Deck (exact)" : "Deck"}: ${predicate.path}`;
    case "tag":
      return `${notPrefix}Tag: ${predicate.tag}`;
    case "tag_none":
      return `${notPrefix}Untagged`;
    case "note_type":
      return `${notPrefix}Note Type: ${predicate.name}`;
    case "card_template":
      return `${notPrefix}Card: ${predicate.name}`;
    case "field":
      return `${notPrefix}${predicate.fieldName}: ${predicate.value}`;
    case "is":
      return `${notPrefix}State: ${IS_STATE_LABELS[predicate.state]}`;
    case "has":
      return `${notPrefix}Has: ${predicate.mediaKind}`;
    case "prop":
      return `${notPrefix}${predicate.property} ${predicate.operator} ${predicate.value}`;
    case "added":
      return `${notPrefix}Added: ${predicate.days}d`;
    case "rated":
      return predicate.rating !== undefined
        ? `${notPrefix}Rated ${RATING_LABELS[predicate.rating]}: ${predicate.days}d`
        : `${notPrefix}Rated: ${predicate.days}d`;
    default: {
      const exhaustive: never = predicate;
      return exhaustive;
    }
  }
}

function exprToChip(rawQuery: string, expr: SearchExpr, index: number): SearchFilterChip {
  if (expr.kind === "predicate") {
    const token = serializeSearchPredicate(expr.predicate, false);
    return {
      id: `chip-${index}-${expr.span.start}-${expr.span.end}`,
      kind: "predicate",
      negated: false,
      predicate: expr.predicate,
      label: formatSearchPredicateLabel(expr.predicate, false),
      token,
      span: expr.span,
    };
  }
  if (expr.kind === "not" && expr.child.kind === "predicate") {
    const token = serializeSearchPredicate(expr.child.predicate, true);
    return {
      id: `chip-${index}-${expr.span.start}-${expr.span.end}`,
      kind: "predicate",
      negated: true,
      predicate: expr.child.predicate,
      label: formatSearchPredicateLabel(expr.child.predicate, true),
      token,
      span: expr.span,
    };
  }

  const slice = rawQuery.slice(expr.span.start, expr.span.end).trim();
  const negated = expr.kind === "not";
  return {
    id: `chip-${index}-${expr.span.start}-${expr.span.end}`,
    kind: "expression",
    negated,
    raw: slice,
    label: slice,
    token: slice,
    span: expr.span,
  };
}

/**
 * Extracts top-level removable Filter Chips from a raw query string.
 */
export function extractSearchFilterChips(query: string): SearchFilterChip[] {
  const parsed = parseSearchQuery(query);
  if (!parsed.ast) {
    return [];
  }
  const topLevelNodes: readonly SearchExpr[] =
    parsed.ast.kind === "and" ? parsed.ast.children : [parsed.ast];

  return topLevelNodes.map((node, index) => exprToChip(query, node, index));
}

function canonicalPredicateKey(predicate: SearchPredicate, negated: boolean): string {
  return serializeSearchPredicate(predicate, negated).toLowerCase();
}

function removeSpanFromQuery(query: string, start: number, end: number): string {
  const before = query.slice(0, start);
  const after = query.slice(end);

  // Clean up any adjacent explicit `AND` left dangling by chip removal
  const cleanedBefore = before.replace(/\s+AND\s*$/, "");
  const cleanedAfter = cleanedBefore === before ? after.replace(/^\s*AND\s+/, "") : after;

  return `${cleanedBefore.trimEnd()} ${cleanedAfter.trimStart()}`.trim();
}

export function removeSearchFilterChip(query: string, chipId: string): string {
  const chips = extractSearchFilterChips(query);
  const target = chips.find((chip) => chip.id === chipId);
  if (!target) {
    return query;
  }
  return removeSpanFromQuery(query, target.span.start, target.span.end);
}

export function addSearchFilterChip(
  query: string,
  input: { readonly predicate: SearchPredicate; readonly negated?: boolean },
): string {
  const negated = input.negated ?? false;
  const serialized = serializeSearchPredicate(input.predicate, negated);
  const targetKey = serialized.toLowerCase();

  const parsed = parseSearchQuery(query);
  const existingChips = extractSearchFilterChips(query);
  const alreadyPresent = existingChips.some(
    (chip) =>
      chip.kind === "predicate" &&
      canonicalPredicateKey(chip.predicate, chip.negated) === targetKey,
  );
  if (alreadyPresent) {
    return query;
  }

  const trimmed = query.trim();
  if (!trimmed) {
    return serialized;
  }

  // If the current top-level expression is an ungrouped OR, wrap it in parentheses before appending AND term
  if (parsed.ast?.kind === "or") {
    return `(${trimmed}) ${serialized}`;
  }

  return `${trimmed} ${serialized}`;
}

export function toggleSearchFilterChip(
  query: string,
  input: { readonly predicate: SearchPredicate; readonly negated?: boolean },
): string {
  const negated = input.negated ?? false;
  const targetKey = canonicalPredicateKey(input.predicate, negated);
  const existingChips = extractSearchFilterChips(query);
  const match = existingChips.find(
    (chip) =>
      chip.kind === "predicate" &&
      canonicalPredicateKey(chip.predicate, chip.negated) === targetKey,
  );
  if (match) {
    return removeSpanFromQuery(query, match.span.start, match.span.end);
  }
  return addSearchFilterChip(query, input);
}

/**
 * Replaces any existing positive top-level chip of the same predicate type (e.g. `deck` or `note_type`),
 * or removes it if the exact same predicate is already active. Used by sidebar Deck & Note Type selectors.
 */
export function setExclusiveSearchFilterChip(query: string, predicate: SearchPredicate): string {
  const targetKey = canonicalPredicateKey(predicate, false);
  const existingChips = extractSearchFilterChips(query);

  const exactMatch = existingChips.find(
    (chip) =>
      chip.kind === "predicate" &&
      !chip.negated &&
      canonicalPredicateKey(chip.predicate, false) === targetKey,
  );
  if (exactMatch) {
    return removeSpanFromQuery(query, exactMatch.span.start, exactMatch.span.end);
  }

  // Remove existing positive chips of the same predicate.type from right to left so spans remain valid
  const sameType = existingChips
    .filter(
      (chip) =>
        chip.kind === "predicate" && !chip.negated && chip.predicate.type === predicate.type,
    )
    .sort((a, b) => b.span.start - a.span.start);

  let nextQuery = query;
  for (const chip of sameType) {
    nextQuery = removeSpanFromQuery(nextQuery, chip.span.start, chip.span.end);
  }

  return addSearchFilterChip(nextQuery, { predicate, negated: false });
}
