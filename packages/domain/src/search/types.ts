import type { ReviewRating, SchedulingState, StudyDay } from "../models";

export interface SearchDiagnosticSpan {
  readonly start: number;
  readonly end: number;
}

export type SearchDiagnosticCode =
  | "UNSUPPORTED_FLAG_TOKEN"
  | "UNTERMINATED_QUOTE"
  | "UNEXPECTED_RPAREN"
  | "UNCLOSED_LPAREN"
  | "EMPTY_GROUP"
  | "DANGLING_OPERATOR"
  | "UNKNOWN_QUALIFIER"
  | "INVALID_TOKEN_VALUE"
  | "INVALID_FIELD_SYNTAX"
  | "INVALID_IS_VALUE"
  | "INVALID_HAS_VALUE"
  | "INVALID_PROP_SYNTAX"
  | "INVALID_DAYS_VALUE";

export interface SearchDiagnostic {
  readonly code: SearchDiagnosticCode;
  readonly message: string;
  readonly span: SearchDiagnosticSpan;
  readonly raw: string;
}

export type SearchIsState =
  | "new"
  | "learn"
  | "review"
  | "due"
  | "suspended"
  | "buried"
  | "leech"
  | "filtered";

export const SEARCH_IS_STATES: readonly SearchIsState[] = [
  "new",
  "learn",
  "review",
  "due",
  "suspended",
  "buried",
  "leech",
  "filtered",
];

export type SearchHasMediaKind = "media" | "audio" | "image";

export const SEARCH_HAS_MEDIA_KINDS: readonly SearchHasMediaKind[] = ["media", "audio", "image"];

export type SearchPropName = "lapses" | "ivl" | "reps" | "d" | "s" | "due";

export const SEARCH_PROP_NAMES: readonly SearchPropName[] = [
  "lapses",
  "ivl",
  "reps",
  "d",
  "s",
  "due",
];

export type SearchComparisonOp = "=" | "<" | "<=" | ">" | ">=";

export type SearchPredicate =
  | { readonly type: "text"; readonly value: string; readonly quoted: boolean }
  | { readonly type: "deck"; readonly path: string; readonly exact: boolean }
  | { readonly type: "tag"; readonly tag: string }
  | { readonly type: "tag_none" }
  | { readonly type: "note_type"; readonly name: string }
  | { readonly type: "card_template"; readonly name: string }
  | { readonly type: "field"; readonly fieldName: string; readonly value: string }
  | { readonly type: "is"; readonly state: SearchIsState }
  | { readonly type: "has"; readonly mediaKind: SearchHasMediaKind }
  | {
      readonly type: "prop";
      readonly property: SearchPropName;
      readonly operator: SearchComparisonOp;
      readonly value: number;
    }
  | { readonly type: "added"; readonly days: number }
  | { readonly type: "rated"; readonly days: number; readonly rating?: ReviewRating };

export type SearchExpr =
  | {
      readonly kind: "and";
      readonly children: readonly SearchExpr[];
      readonly span: SearchDiagnosticSpan;
    }
  | {
      readonly kind: "or";
      readonly children: readonly SearchExpr[];
      readonly span: SearchDiagnosticSpan;
    }
  | {
      readonly kind: "not";
      readonly child: SearchExpr;
      readonly span: SearchDiagnosticSpan;
    }
  | {
      readonly kind: "group";
      readonly child: SearchExpr;
      readonly span: SearchDiagnosticSpan;
    }
  | {
      readonly kind: "predicate";
      readonly predicate: SearchPredicate;
      readonly span: SearchDiagnosticSpan;
    };

export interface ParsedSearchQuery {
  readonly raw: string;
  readonly ast: SearchExpr | null;
  readonly diagnostics: readonly SearchDiagnostic[];
}

export type SearchFilterChip =
  | {
      readonly id: string;
      readonly kind: "predicate";
      readonly negated: boolean;
      readonly predicate: SearchPredicate;
      readonly label: string;
      readonly token: string;
      readonly span: SearchDiagnosticSpan;
    }
  | {
      readonly id: string;
      readonly kind: "expression";
      readonly negated: boolean;
      readonly raw: string;
      readonly label: string;
      readonly token: string;
      readonly span: SearchDiagnosticSpan;
    };

export interface SearchableMediaFlags {
  readonly hasMedia: boolean;
  readonly hasAudio: boolean;
  readonly hasImage: boolean;
}

export interface SearchableRatedEvent {
  readonly studyDay: StudyDay;
  readonly rating: ReviewRating | null;
}

export interface SearchableNoteDocument {
  readonly noteTypeName: string;
  /**
   * Raw or plain-text Note field values keyed by field name.
   * Normalized on demand or pre-normalized via `normalizedFields` if provided.
   */
  readonly fields: Readonly<Record<string, string>>;
  readonly normalizedFields?: Readonly<Record<string, string>>;
  readonly tags: readonly string[];
  readonly media: SearchableMediaFlags;
}

export interface SearchableCardDocument extends SearchableNoteDocument {
  readonly cardId: string;
  readonly noteId: string;
  readonly deckPath: string;
  readonly templateName: string;
  readonly scheduling: SchedulingState;
  readonly createdStudyDay: StudyDay;
  readonly ratedStudyDays: readonly StudyDay[];
  readonly ratedEvents?: readonly SearchableRatedEvent[];
}

export interface SearchEvaluationContext {
  readonly currentStudyDay: StudyDay;
  readonly now: number;
}
