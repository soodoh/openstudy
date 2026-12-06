import {
  canonicalizeTagKey,
  formatDeckPath,
  HIERARCHY_DELIMITER,
  isTagMatchOrDescendant,
  splitHierarchyPath,
} from "../hierarchy";
import { diffStudyDayCalendar, normalizeSearchText } from "./normalize";
import { parseSearchQuery } from "./parser";
import type {
  SearchableCardDocument,
  SearchableNoteDocument,
  SearchComparisonOp,
  SearchEvaluationContext,
  SearchExpr,
  SearchHasMediaKind,
  SearchIsState,
  SearchPredicate,
  SearchPropName,
} from "./types";

function normalizeDeckPathKey(path: string): string {
  return formatDeckPath(splitHierarchyPath(path)).toLowerCase();
}

function compareNumber(actual: number, operator: SearchComparisonOp, expected: number): boolean {
  switch (operator) {
    case "=":
      return actual === expected;
    case "<":
      return actual < expected;
    case "<=":
      return actual <= expected;
    case ">":
      return actual > expected;
    case ">=":
      return actual >= expected;
    default: {
      const exhaustive: never = operator;
      return exhaustive;
    }
  }
}

function isCardCurrentlyBuried(doc: SearchableCardDocument, ctx: SearchEvaluationContext): boolean {
  const until = doc.scheduling.buriedUntilDay;
  return until !== null && until >= ctx.currentStudyDay;
}

function evaluateIsState(
  state: Exclude<SearchIsState, "leech">,
  doc: SearchableCardDocument,
  ctx: SearchEvaluationContext,
): boolean {
  const { scheduling } = doc;
  switch (state) {
    case "new":
      return scheduling.state === "new";
    case "learn":
      return scheduling.state === "learning" || scheduling.state === "relearning";
    case "review":
      return scheduling.state === "review";
    case "due": {
      if (scheduling.suspended || isCardCurrentlyBuried(doc, ctx)) {
        return false;
      }
      if (scheduling.state === "review") {
        return scheduling.dueDay !== null && scheduling.dueDay <= ctx.currentStudyDay;
      }
      if (scheduling.state === "learning" || scheduling.state === "relearning") {
        if (scheduling.dueDay !== null) {
          return scheduling.dueDay <= ctx.currentStudyDay;
        }
        if (scheduling.dueAt !== null) {
          return scheduling.dueAt <= ctx.now;
        }
      }
      return false;
    }
    case "suspended":
      return scheduling.suspended;
    case "buried":
      return isCardCurrentlyBuried(doc, ctx);
    case "filtered":
      return scheduling.filteredDeckId !== null;
    default: {
      const exhaustive: never = state;
      return exhaustive;
    }
  }
}

function evaluateHasMedia(kind: SearchHasMediaKind, doc: SearchableNoteDocument): boolean {
  switch (kind) {
    case "media":
      return doc.media.hasMedia;
    case "audio":
      return doc.media.hasAudio;
    case "image":
      return doc.media.hasImage;
    default: {
      const exhaustive: never = kind;
      return exhaustive;
    }
  }
}

function getPropValue(
  property: SearchPropName,
  doc: SearchableCardDocument,
  ctx: SearchEvaluationContext,
): number | null {
  switch (property) {
    case "lapses":
      return doc.scheduling.lapses;
    case "ivl":
      return doc.scheduling.scheduledDays ?? 0;
    case "reps":
      return doc.scheduling.reps;
    case "d":
      return doc.scheduling.difficulty;
    case "s":
      return doc.scheduling.stability;
    case "due": {
      if (doc.scheduling.state === "new") {
        return null;
      }
      if (doc.scheduling.dueDay !== null) {
        return diffStudyDayCalendar(ctx.currentStudyDay, doc.scheduling.dueDay);
      }
      if (doc.scheduling.dueAt !== null) {
        return 0;
      }
      return null;
    }
    default: {
      const exhaustive: never = property;
      return exhaustive;
    }
  }
}

function getNormalizedFieldEntries(doc: SearchableNoteDocument): Readonly<Record<string, string>> {
  if (doc.normalizedFields) {
    return doc.normalizedFields;
  }
  const normalized: Record<string, string> = {};
  for (const [key, value] of Object.entries(doc.fields)) {
    normalized[key] = normalizeSearchText(value);
  }
  return normalized;
}

function evaluatePredicate(
  predicate: SearchPredicate,
  doc: SearchableNoteDocument | SearchableCardDocument,
  ctx: SearchEvaluationContext,
): boolean | null {
  switch (predicate.type) {
    case "text": {
      const needle = normalizeSearchText(predicate.value);
      if (!needle) {
        return true;
      }
      const fields = getNormalizedFieldEntries(doc);
      for (const fieldText of Object.values(fields)) {
        if (fieldText.includes(needle)) {
          return true;
        }
      }
      return false;
    }

    case "deck": {
      if (!("cardId" in doc)) return null;
      const docDeckKey = normalizeDeckPathKey(doc.deckPath);
      const targetKey = normalizeDeckPathKey(predicate.path);
      if (!targetKey) {
        return false;
      }
      if (predicate.exact) {
        return docDeckKey === targetKey;
      }
      return (
        docDeckKey === targetKey || docDeckKey.startsWith(`${targetKey}${HIERARCHY_DELIMITER}`)
      );
    }

    case "tag":
      return doc.tags.some((tag) => isTagMatchOrDescendant(tag, predicate.tag));

    case "tag_none":
      return doc.tags.length === 0;

    case "note_type":
      return doc.noteTypeName.trim().toLowerCase() === predicate.name.trim().toLowerCase();

    case "card_template":
      return "cardId" in doc
        ? doc.templateName.trim().toLowerCase() === predicate.name.trim().toLowerCase()
        : null;

    case "field": {
      const targetFieldLower = predicate.fieldName.trim().toLowerCase();
      const needle = normalizeSearchText(predicate.value);
      if (!needle) {
        return true;
      }
      const fields = getNormalizedFieldEntries(doc);
      for (const [fieldName, fieldText] of Object.entries(fields)) {
        if (fieldName.trim().toLowerCase() === targetFieldLower) {
          return fieldText.includes(needle);
        }
      }
      return false;
    }

    case "is":
      if (predicate.state === "leech")
        return doc.tags.some((tag) => canonicalizeTagKey(tag) === "leech");
      return "cardId" in doc ? evaluateIsState(predicate.state, doc, ctx) : null;

    case "has":
      return evaluateHasMedia(predicate.mediaKind, doc);

    case "prop": {
      if (!("cardId" in doc)) return null;
      const actual = getPropValue(predicate.property, doc, ctx);
      if (actual === null || !Number.isFinite(actual)) {
        return false;
      }
      return compareNumber(actual, predicate.operator, predicate.value);
    }

    case "added": {
      if (!("cardId" in doc)) return null;
      const diff = diffStudyDayCalendar(doc.createdStudyDay, ctx.currentStudyDay);
      return diff !== null && diff >= 0 && diff < predicate.days;
    }

    case "rated": {
      if (!("cardId" in doc)) return null;
      if (predicate.rating !== undefined) {
        if (!doc.ratedEvents) {
          return false;
        }
        return doc.ratedEvents.some((ev) => {
          if (ev.rating !== predicate.rating) {
            return false;
          }
          const diff = diffStudyDayCalendar(ev.studyDay, ctx.currentStudyDay);
          return diff !== null && diff >= 0 && diff < predicate.days;
        });
      }
      return doc.ratedStudyDays.some((day) => {
        const diff = diffStudyDayCalendar(day, ctx.currentStudyDay);
        return diff !== null && diff >= 0 && diff < predicate.days;
      });
    }

    default: {
      const exhaustive: never = predicate;
      return exhaustive;
    }
  }
}

// Card-only predicates are indeterminate on a cardless Note, even under negation.
function matchSearchExpr(
  expr: SearchExpr | null,
  doc: SearchableNoteDocument | SearchableCardDocument,
  ctx: SearchEvaluationContext,
): boolean | null {
  if (!expr) {
    return true;
  }
  switch (expr.kind) {
    case "and":
    case "or": {
      const decisive = expr.kind === "or";
      let indeterminate = false;
      for (const child of expr.children) {
        const match = matchSearchExpr(child, doc, ctx);
        if (match === decisive) return decisive;
        if (match === null) indeterminate = true;
      }
      return indeterminate ? null : !decisive;
    }
    case "not": {
      const match = matchSearchExpr(expr.child, doc, ctx);
      return match === null ? null : !match;
    }
    case "group":
      return matchSearchExpr(expr.child, doc, ctx);
    case "predicate":
      return evaluatePredicate(expr.predicate, doc, ctx);
    default: {
      const exhaustive: never = expr;
      return exhaustive;
    }
  }
}

export function evaluateSearchExpr(
  expr: SearchExpr | null,
  doc: SearchableNoteDocument | SearchableCardDocument,
  ctx: SearchEvaluationContext,
): boolean {
  return matchSearchExpr(expr, doc, ctx) === true;
}

/**
 * Convenience helper that parses and evaluates a search query against a Card document.
 * Returns `false` if the query contains syntax diagnostics.
 */
export function evaluateSearchQuery(
  query: string,
  doc: SearchableCardDocument,
  ctx: SearchEvaluationContext,
): boolean {
  const parsed = parseSearchQuery(query);
  if (parsed.diagnostics.length > 0) {
    return false;
  }
  return evaluateSearchExpr(parsed.ast, doc, ctx);
}
