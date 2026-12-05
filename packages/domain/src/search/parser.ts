import type { ReviewRating } from "../models";
import {
  type ParsedSearchQuery,
  SEARCH_HAS_MEDIA_KINDS,
  SEARCH_IS_STATES,
  SEARCH_PROP_NAMES,
  type SearchComparisonOp,
  type SearchDiagnostic,
  type SearchDiagnosticCode,
  type SearchDiagnosticSpan,
  type SearchExpr,
  type SearchHasMediaKind,
  type SearchIsState,
  type SearchPredicate,
  type SearchPropName,
} from "./types";

const IS_STATE_SET = new Set<string>(SEARCH_IS_STATES);
const HAS_KIND_SET = new Set<string>(SEARCH_HAS_MEDIA_KINDS);
const PROP_NAME_SET = new Set<string>(SEARCH_PROP_NAMES);
const KNOWN_QUALIFIERS = new Set([
  "deck",
  "tag",
  "note",
  "card",
  "field",
  "is",
  "has",
  "prop",
  "added",
  "rated",
  "flag",
]);

interface RawToken {
  readonly kind: "lparen" | "rparen" | "minus" | "or" | "and" | "term";
  readonly start: number;
  readonly end: number;
  readonly raw: string;
  readonly quoted?: boolean;
  readonly unquotedValue?: string;
}

function isWhitespace(ch: string | undefined): boolean {
  return ch !== undefined && /\s/.test(ch);
}

interface LexResult {
  readonly tokens: RawToken[];
  readonly diagnostics: SearchDiagnostic[];
}

function readQuotedSegment(
  input: string,
  startQuoteIdx: number,
  diagnostics: SearchDiagnostic[],
): { readonly value: string; readonly nextIndex: number; readonly terminated: boolean } {
  let i = startQuoteIdx + 1;
  let value = "";
  while (i < input.length) {
    const ch = input[i];
    if (ch === "\\" && i + 1 < input.length) {
      const next = input[i + 1];
      if (next === '"' || next === "\\") {
        value += next;
        i += 2;
        continue;
      }
    }
    if (ch === '"') {
      return { value, nextIndex: i + 1, terminated: true };
    }
    value += ch;
    i += 1;
  }
  diagnostics.push({
    code: "UNTERMINATED_QUOTE",
    message: "Unterminated quoted string. Add a closing double quote.",
    span: { start: startQuoteIdx, end: input.length },
    raw: input.slice(startQuoteIdx),
  });
  return { value, nextIndex: input.length, terminated: false };
}

function lexSearchQuery(input: string): LexResult {
  const tokens: RawToken[] = [];
  const diagnostics: SearchDiagnostic[] = [];
  let i = 0;
  const len = input.length;

  while (i < len) {
    while (i < len && isWhitespace(input[i])) {
      i += 1;
    }
    if (i >= len) {
      break;
    }

    const ch = input[i];
    if (ch === "(") {
      tokens.push({ kind: "lparen", start: i, end: i + 1, raw: "(" });
      i += 1;
      continue;
    }
    if (ch === ")") {
      tokens.push({ kind: "rparen", start: i, end: i + 1, raw: ")" });
      i += 1;
      continue;
    }
    if (ch === "-") {
      tokens.push({ kind: "minus", start: i, end: i + 1, raw: "-" });
      i += 1;
      continue;
    }
    if (ch === '"') {
      const start = i;
      const seg = readQuotedSegment(input, i, diagnostics);
      i = seg.nextIndex;
      tokens.push({
        kind: "term",
        start,
        end: i,
        raw: input.slice(start, i),
        quoted: true,
        unquotedValue: seg.value,
      });
      continue;
    }

    // Read a compound term, keeping embedded quoted parts like deck:"Cell Biology" or field:"Back Extra":"ATP" together
    const start = i;
    while (i < len) {
      const c = input[i];
      if (isWhitespace(c) || c === "(" || c === ")") {
        break;
      }
      if (c === '"') {
        const seg = readQuotedSegment(input, i, diagnostics);
        i = seg.nextIndex;
      } else {
        i += 1;
      }
    }

    const raw = input.slice(start, i);
    if (raw === "OR") {
      tokens.push({ kind: "or", start, end: i, raw });
    } else if (raw === "AND") {
      tokens.push({ kind: "and", start, end: i, raw });
    } else {
      tokens.push({ kind: "term", start, end: i, raw, quoted: false });
    }
  }

  return { tokens, diagnostics };
}

function unquoteValue(raw: string): string {
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
    let out = "";
    for (let i = 1; i < raw.length - 1; i += 1) {
      const ch = raw[i];
      if (ch === "\\" && i + 1 < raw.length - 1) {
        const next = raw[i + 1];
        if (next === '"' || next === "\\") {
          out += next;
          i += 1;
          continue;
        }
      }
      out += ch;
    }
    return out;
  }
  // If unterminated quote was already reported by lexer, strip leading quote
  if (raw.startsWith('"')) {
    return raw.slice(1);
  }
  return raw;
}

/**
 * Splits `rest` after `field:` into `<fieldName>:<searchText>`, respecting quotes around either segment.
 */
function parseFieldRest(
  rest: string,
): { readonly fieldName: string; readonly value: string } | null {
  if (!rest) {
    return null;
  }

  let fieldName = "";
  let colonIndex = -1;

  if (rest.startsWith('"')) {
    let i = 1;
    let closed = false;
    while (i < rest.length) {
      const ch = rest[i];
      if (ch === "\\" && i + 1 < rest.length && (rest[i + 1] === '"' || rest[i + 1] === "\\")) {
        fieldName += rest[i + 1];
        i += 2;
        continue;
      }
      if (ch === '"') {
        closed = true;
        i += 1;
        break;
      }
      fieldName += ch;
      i += 1;
    }
    if (!closed || rest[i] !== ":") {
      return null;
    }
    colonIndex = i;
  } else {
    colonIndex = rest.indexOf(":");
    if (colonIndex === -1) {
      return null;
    }
    fieldName = rest.slice(0, colonIndex);
  }

  const trimmedFieldName = fieldName.trim();
  const rawValue = rest.slice(colonIndex + 1);
  const value = unquoteValue(rawValue).trim();
  if (!trimmedFieldName || !value) {
    return null;
  }

  return { fieldName: trimmedFieldName, value };
}

function parsePropRest(rest: string): {
  readonly property: SearchPropName;
  readonly operator: SearchComparisonOp;
  readonly value: number;
} | null {
  const match = /^([a-zA-Z]+)(<=|>=|<|>|=)(-?\d+(?:\.\d+)?)$/.exec(rest.trim());
  if (!match) {
    return null;
  }
  const propName = (match[1] ?? "").toLowerCase();
  const operator = match[2] as SearchComparisonOp;
  const num = Number(match[3]);
  if (!PROP_NAME_SET.has(propName) || !Number.isFinite(num)) {
    return null;
  }
  return {
    property: propName as SearchPropName,
    operator,
    value: num,
  };
}

function parsePositiveIntegerDays(rest: string): number | null {
  const trimmed = rest.trim();
  if (!/^\d+$/.test(trimmed)) {
    return null;
  }
  const value = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(value) || value < 1) {
    return null;
  }
  return value;
}

function pushDiag(
  diagnostics: SearchDiagnostic[],
  code: SearchDiagnosticCode,
  message: string,
  span: SearchDiagnosticSpan,
  raw: string,
): void {
  diagnostics.push({ code, message, span, raw });
}

function parseTermToPredicate(
  token: RawToken,
  diagnostics: SearchDiagnostic[],
): SearchPredicate | null {
  const span: SearchDiagnosticSpan = { start: token.start, end: token.end };

  if (token.quoted) {
    const value = token.unquotedValue ?? unquoteValue(token.raw);
    return { type: "text", value, quoted: true };
  }

  const raw = token.raw;
  const qualifierMatch = /^([a-zA-Z][a-zA-Z0-9_]*):([\s\S]*)$/.exec(raw);
  if (!qualifierMatch) {
    return { type: "text", value: raw, quoted: false };
  }

  const qualifier = (qualifierMatch[1] ?? "").toLowerCase();
  const rest = qualifierMatch[2] ?? "";

  if (qualifier === "flag") {
    pushDiag(
      diagnostics,
      "UNSUPPORTED_FLAG_TOKEN",
      'The "flag:" search filter is not supported in OpenStudy. Use Tags (e.g. tag:important) instead.',
      span,
      raw,
    );
    return null;
  }

  if (!KNOWN_QUALIFIERS.has(qualifier)) {
    pushDiag(
      diagnostics,
      "UNKNOWN_QUALIFIER",
      `Unknown search qualifier "${qualifierMatch[1]}:". Quote "${raw}" if you want to search literal text.`,
      span,
      raw,
    );
    return null;
  }

  switch (qualifier) {
    case "deck": {
      if (rest.toLowerCase().startsWith("exact:")) {
        const path = unquoteValue(rest.slice("exact:".length)).trim();
        if (!path) {
          pushDiag(
            diagnostics,
            "INVALID_TOKEN_VALUE",
            'Expected a Deck path after "deck:exact:".',
            span,
            raw,
          );
          return null;
        }
        return { type: "deck", path, exact: true };
      }
      const path = unquoteValue(rest).trim();
      if (!path) {
        pushDiag(
          diagnostics,
          "INVALID_TOKEN_VALUE",
          'Expected a Deck name or path after "deck:".',
          span,
          raw,
        );
        return null;
      }
      return { type: "deck", path, exact: false };
    }

    case "tag": {
      const value = unquoteValue(rest).trim();
      if (!value) {
        pushDiag(
          diagnostics,
          "INVALID_TOKEN_VALUE",
          'Expected a Tag name or "none" after "tag:".',
          span,
          raw,
        );
        return null;
      }
      if (value.toLowerCase() === "none") {
        return { type: "tag_none" };
      }
      return { type: "tag", tag: value };
    }

    case "note": {
      const name = unquoteValue(rest).trim();
      if (!name) {
        pushDiag(
          diagnostics,
          "INVALID_TOKEN_VALUE",
          'Expected a Note Type name after "note:".',
          span,
          raw,
        );
        return null;
      }
      return { type: "note_type", name };
    }

    case "card": {
      const name = unquoteValue(rest).trim();
      if (!name) {
        pushDiag(
          diagnostics,
          "INVALID_TOKEN_VALUE",
          'Expected a Card Template name after "card:".',
          span,
          raw,
        );
        return null;
      }
      return { type: "card_template", name };
    }

    case "field": {
      const parsedField = parseFieldRest(rest);
      if (!parsedField) {
        pushDiag(
          diagnostics,
          "INVALID_FIELD_SYNTAX",
          'Expected "field:<FieldName>:<text>" (quote values with spaces).',
          span,
          raw,
        );
        return null;
      }
      return { type: "field", fieldName: parsedField.fieldName, value: parsedField.value };
    }

    case "is": {
      const state = unquoteValue(rest).trim().toLowerCase();
      if (!IS_STATE_SET.has(state)) {
        pushDiag(
          diagnostics,
          "INVALID_IS_VALUE",
          `Invalid "is:" state "${rest}". Expected one of: ${SEARCH_IS_STATES.join(", ")}.`,
          span,
          raw,
        );
        return null;
      }
      return { type: "is", state: state as SearchIsState };
    }

    case "has": {
      const kind = unquoteValue(rest).trim().toLowerCase();
      if (!HAS_KIND_SET.has(kind)) {
        pushDiag(
          diagnostics,
          "INVALID_HAS_VALUE",
          `Invalid "has:" filter "${rest}". Expected one of: ${SEARCH_HAS_MEDIA_KINDS.join(", ")}.`,
          span,
          raw,
        );
        return null;
      }
      return { type: "has", mediaKind: kind as SearchHasMediaKind };
    }

    case "prop": {
      const parsedProp = parsePropRest(unquoteValue(rest));
      if (!parsedProp) {
        pushDiag(
          diagnostics,
          "INVALID_PROP_SYNTAX",
          `Invalid "prop:" filter "${raw}". Expected prop:<${SEARCH_PROP_NAMES.join("|")}><=|<=|>=|<|>><number>.`,
          span,
          raw,
        );
        return null;
      }
      return {
        type: "prop",
        property: parsedProp.property,
        operator: parsedProp.operator,
        value: parsedProp.value,
      };
    }

    case "added": {
      const days = parsePositiveIntegerDays(unquoteValue(rest));
      if (days === null) {
        pushDiag(
          diagnostics,
          "INVALID_DAYS_VALUE",
          'Expected a positive whole number of Study Days after "added:" (e.g. added:7).',
          span,
          raw,
        );
        return null;
      }
      return { type: "added", days };
    }

    case "rated": {
      const cleaned = unquoteValue(rest).trim();
      const colonIdx = cleaned.indexOf(":");
      if (colonIdx === -1) {
        const days = parsePositiveIntegerDays(cleaned);
        if (days === null) {
          pushDiag(
            diagnostics,
            "INVALID_DAYS_VALUE",
            'Expected a positive whole number of Study Days after "rated:" (e.g. rated:1 or rated:1:1).',
            span,
            raw,
          );
          return null;
        }
        return { type: "rated", days };
      }
      const daysPart = cleaned.slice(0, colonIdx);
      const ratingPart = cleaned.slice(colonIdx + 1);
      const days = parsePositiveIntegerDays(daysPart);
      if (days === null || !/^[1-4]$/.test(ratingPart)) {
        pushDiag(
          diagnostics,
          "INVALID_DAYS_VALUE",
          "Expected rated:<days> or rated:<days>:<1|2|3|4> (e.g. rated:1 or rated:3:1).",
          span,
          raw,
        );
        return null;
      }
      return {
        type: "rated",
        days,
        rating: Number(ratingPart) as ReviewRating,
      };
    }

    default:
      return null;
  }
}

export function parseSearchQuery(query: string): ParsedSearchQuery {
  const { tokens, diagnostics } = lexSearchQuery(query);
  if (tokens.length === 0) {
    return { raw: query, ast: null, diagnostics };
  }

  let cursor = 0;

  const peek = (): RawToken | undefined => tokens[cursor];
  const consume = (): RawToken | undefined => {
    const tok = tokens[cursor];
    cursor += 1;
    return tok;
  };

  function parseOr(): SearchExpr | null {
    const left = parseAnd();
    const branches: SearchExpr[] = [];
    if (left) {
      branches.push(left);
    }

    while (peek()?.kind === "or") {
      const orTok = consume();
      if (!orTok) {
        break;
      }
      if (branches.length === 0) {
        pushDiag(
          diagnostics,
          "DANGLING_OPERATOR",
          'Unexpected "OR" without a left-hand search expression.',
          { start: orTok.start, end: orTok.end },
          orTok.raw,
        );
      }
      const next = peek();
      if (!next || next.kind === "rparen" || next.kind === "or" || next.kind === "and") {
        pushDiag(
          diagnostics,
          "DANGLING_OPERATOR",
          'Expected a search expression after "OR".',
          { start: orTok.start, end: orTok.end },
          orTok.raw,
        );
        continue;
      }
      const right = parseAnd();
      if (right) {
        branches.push(right);
      }
    }

    if (branches.length === 0) {
      return null;
    }
    const first = branches[0];
    const last = branches[branches.length - 1];
    if (!first || !last || branches.length === 1) {
      return first ?? null;
    }
    return {
      kind: "or",
      children: branches,
      span: { start: first.span.start, end: last.span.end },
    };
  }

  function parseAnd(): SearchExpr | null {
    const factors: SearchExpr[] = [];

    while (cursor < tokens.length) {
      const tok = peek();
      if (!tok || tok.kind === "rparen" || tok.kind === "or") {
        break;
      }
      if (tok.kind === "and") {
        const andTok = consume();
        if (!andTok) {
          break;
        }
        if (factors.length === 0) {
          pushDiag(
            diagnostics,
            "DANGLING_OPERATOR",
            'Unexpected "AND" without a left-hand search expression.',
            { start: andTok.start, end: andTok.end },
            andTok.raw,
          );
        }
        const afterAnd = peek();
        if (
          !afterAnd ||
          afterAnd.kind === "rparen" ||
          afterAnd.kind === "or" ||
          afterAnd.kind === "and"
        ) {
          pushDiag(
            diagnostics,
            "DANGLING_OPERATOR",
            'Expected a search expression after "AND".',
            { start: andTok.start, end: andTok.end },
            andTok.raw,
          );
        }
        continue;
      }

      const expr = parseUnary();
      if (expr) {
        factors.push(expr);
      }
    }

    if (factors.length === 0) {
      return null;
    }
    const first = factors[0];
    const last = factors[factors.length - 1];
    if (!first || !last || factors.length === 1) {
      return first ?? null;
    }
    return {
      kind: "and",
      children: factors,
      span: { start: first.span.start, end: last.span.end },
    };
  }

  function parseUnary(): SearchExpr | null {
    const tok = peek();
    if (!tok) {
      return null;
    }

    if (tok.kind === "minus") {
      const minusTok = consume();
      if (!minusTok) {
        return null;
      }
      const next = peek();
      // Minus must attach directly to the following token or parenthesized group (not separated by whitespace)
      if (
        !next ||
        next.start > minusTok.end ||
        next.kind === "rparen" ||
        next.kind === "or" ||
        next.kind === "and"
      ) {
        pushDiag(
          diagnostics,
          "DANGLING_OPERATOR",
          'Negation "-" must be immediately followed by a term or parenthesized group.',
          { start: minusTok.start, end: minusTok.end },
          minusTok.raw,
        );
        return null;
      }
      const child = parseUnary();
      if (!child) {
        return null;
      }
      return {
        kind: "not",
        child,
        span: { start: minusTok.start, end: child.span.end },
      };
    }

    return parsePrimary();
  }

  function parsePrimary(): SearchExpr | null {
    const tok = peek();
    if (!tok) {
      return null;
    }

    if (tok.kind === "lparen") {
      const openTok = consume();
      if (!openTok) {
        return null;
      }
      if (peek()?.kind === "rparen") {
        const closeTok = consume();
        if (!closeTok) {
          return null;
        }
        pushDiag(
          diagnostics,
          "EMPTY_GROUP",
          'Empty parentheses "()" are not valid in a search query.',
          { start: openTok.start, end: closeTok.end },
          query.slice(openTok.start, closeTok.end),
        );
        return null;
      }
      const inner = parseOr();
      if (peek()?.kind === "rparen") {
        const closeTok = consume();
        if (!inner || !closeTok) {
          return null;
        }
        return {
          kind: "group",
          child: inner,
          span: { start: openTok.start, end: closeTok.end },
        };
      }
      pushDiag(
        diagnostics,
        "UNCLOSED_LPAREN",
        'Unclosed "(" in search query. Add a matching ")".',
        { start: openTok.start, end: openTok.end },
        openTok.raw,
      );
      if (!inner) {
        return null;
      }
      return {
        kind: "group",
        child: inner,
        span: { start: openTok.start, end: inner.span.end },
      };
    }

    if (tok.kind === "term") {
      consume();
      const predicate = parseTermToPredicate(tok, diagnostics);
      if (!predicate) {
        return null;
      }
      return {
        kind: "predicate",
        predicate,
        span: { start: tok.start, end: tok.end },
      };
    }

    return null;
  }

  const root = parseOr();

  // Consume any stray closing parentheses or trailing tokens and emit diagnostics
  while (cursor < tokens.length) {
    const extra = consume();
    if (!extra) {
      break;
    }
    if (extra.kind === "rparen") {
      pushDiag(
        diagnostics,
        "UNEXPECTED_RPAREN",
        'Unexpected ")" without a matching "(".',
        { start: extra.start, end: extra.end },
        extra.raw,
      );
    } else if (extra.kind === "or" || extra.kind === "and") {
      pushDiag(
        diagnostics,
        "DANGLING_OPERATOR",
        `Unexpected "${extra.raw}" operator.`,
        { start: extra.start, end: extra.end },
        extra.raw,
      );
    } else {
      // Parse remaining tokens so all invalid tokens get diagnostics
      cursor -= 1;
      parseOr();
    }
  }

  return { raw: query, ast: root, diagnostics };
}
