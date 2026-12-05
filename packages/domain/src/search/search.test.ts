import { describe, expect, test } from "bun:test";
import { createInitialSchedulingState, type SchedulingState } from "../models";
import {
  addSearchFilterChip,
  evaluateSearchQuery,
  extractSearchFilterChips,
  normalizeSearchText,
  parseSearchQuery,
  removeSearchFilterChip,
  type SearchableCardDocument,
  type SearchDiagnosticCode,
  type SearchEvaluationContext,
  serializeSearchPredicate,
  setExclusiveSearchFilterChip,
  toggleSearchFilterChip,
} from "./index";

function makeDoc(
  overrides: Partial<Omit<SearchableCardDocument, "scheduling" | "media">> & {
    scheduling?: Partial<SchedulingState>;
    media?: Partial<SearchableCardDocument["media"]>;
  } = {},
): SearchableCardDocument {
  const { scheduling, media, ...rest } = overrides;
  return {
    cardId: "card-1",
    noteId: "note-1",
    deckPath: "Science::Biology",
    noteTypeName: "Basic",
    templateName: "Card 1",
    fields: {
      Front: "<b>Mitochondria</b> &amp; ATP synthesis",
      Back: "Powerhouse of the cell",
    },
    tags: ["science::biology", "exam"],
    scheduling: {
      ...createInitialSchedulingState(1),
      ...scheduling,
    },
    media: {
      hasMedia: false,
      hasAudio: false,
      hasImage: false,
      ...media,
    },
    createdStudyDay: "2026-07-08",
    ratedStudyDays: [],
    ...rest,
  };
}

const EVAL_CTX: SearchEvaluationContext = {
  currentStudyDay: "2026-07-10",
  now: Date.UTC(2026, 6, 10, 14, 0, 0),
};

describe("@openstudy/domain structured search — normalization", () => {
  test("strips HTML tags, comments, cloze wrappers, sound tags, decodes entities, and lowercases", () => {
    expect(normalizeSearchText("<b>Mitochondria</b> &amp; ATP")).toBe("mitochondria & atp");
    expect(normalizeSearchText("<!-- hidden -->Hello<br/>World&nbsp;1")).toBe("hello world 1");
    expect(
      normalizeSearchText("{{c1::Photosynthesis::plant process}} occurs in chloroplasts"),
    ).toBe("photosynthesis plant process occurs in chloroplasts");
    expect(normalizeSearchText("Listen [sound:openstudy-media://asset-123] carefully")).toBe(
      "listen carefully",
    );
  });
});

describe("@openstudy/domain structured search — parser & diagnostics", () => {
  test("parses empty and whitespace queries as null AST with zero diagnostics", () => {
    const empty = parseSearchQuery("");
    expect(empty.ast).toBeNull();
    expect(empty.diagnostics).toEqual([]);

    const spaces = parseSearchQuery("   \t\n  ");
    expect(spaces.ast).toBeNull();
    expect(spaces.diagnostics).toEqual([]);
  });

  test("parses every v1 structured token accurately", () => {
    const query = [
      'deck:"Science::Biology"',
      'deck:exact:"Science"',
      "tag:science::bio",
      "tag:none",
      'note:"Basic (and reversed card)"',
      'card:"Card 1"',
      'field:Front:"cell wall"',
      'field:"Back Extra":ATP',
      "is:new",
      "is:learn",
      "is:review",
      "is:due",
      "is:suspended",
      "is:buried",
      "is:leech",
      "is:filtered",
      "has:media",
      "has:audio",
      "has:image",
      "prop:lapses>=3",
      "prop:ivl>21",
      "prop:reps=0",
      "prop:d<=6.5",
      "prop:s<12.25",
      "added:7",
      "rated:1",
      "mito",
      '"exact phrase"',
    ].join(" ");

    const parsed = parseSearchQuery(query);
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.ast?.kind).toBe("and");
    if (parsed.ast?.kind !== "and") {
      throw new Error("Expected AND node");
    }
    expect(parsed.ast.children).toHaveLength(28);
    expect(
      parsed.ast.children.map((child) =>
        child.kind === "predicate" ? child.predicate : child.kind,
      ),
    ).toEqual([
      { type: "deck", path: "Science::Biology", exact: false },
      { type: "deck", path: "Science", exact: true },
      { type: "tag", tag: "science::bio" },
      { type: "tag_none" },
      { type: "note_type", name: "Basic (and reversed card)" },
      { type: "card_template", name: "Card 1" },
      { type: "field", fieldName: "Front", value: "cell wall" },
      { type: "field", fieldName: "Back Extra", value: "ATP" },
      { type: "is", state: "new" },
      { type: "is", state: "learn" },
      { type: "is", state: "review" },
      { type: "is", state: "due" },
      { type: "is", state: "suspended" },
      { type: "is", state: "buried" },
      { type: "is", state: "leech" },
      { type: "is", state: "filtered" },
      { type: "has", mediaKind: "media" },
      { type: "has", mediaKind: "audio" },
      { type: "has", mediaKind: "image" },
      { type: "prop", property: "lapses", operator: ">=", value: 3 },
      { type: "prop", property: "ivl", operator: ">", value: 21 },
      { type: "prop", property: "reps", operator: "=", value: 0 },
      { type: "prop", property: "d", operator: "<=", value: 6.5 },
      { type: "prop", property: "s", operator: "<", value: 12.25 },
      { type: "added", days: 7 },
      { type: "rated", days: 1 },
      { type: "text", value: "mito", quoted: false },
      { type: "text", value: "exact phrase", quoted: true },
    ]);
  });

  test("handles boolean AND, OR, grouping (), and - negation precedence", () => {
    const parsed = parseSearchQuery('(deck:Bio OR deck:Chem) -is:suspended "cell membrane"');
    expect(parsed.diagnostics).toEqual([]);
    expect(parsed.ast?.kind).toBe("and");
    if (parsed.ast?.kind !== "and") {
      throw new Error("Expected AND");
    }
    expect(parsed.ast.children).toHaveLength(3);
    expect(parsed.ast.children[0]?.kind).toBe("group");
    expect(parsed.ast.children[1]?.kind).toBe("not");
    expect(parsed.ast.children[2]?.kind).toBe("predicate");

    // Lowercase 'or' and 'and' are plain text terms, not boolean operators
    const textOr = parseSearchQuery("bread and butter or jam");
    expect(textOr.diagnostics).toEqual([]);
    expect(textOr.ast?.kind).toBe("and");
    if (textOr.ast?.kind === "and") {
      expect(textOr.ast.children).toHaveLength(5);
    }

    // Explicit AND binds tighter than OR: a b OR c d => (a AND b) OR (c AND d)
    const precedence = parseSearchQuery("a AND b OR c d");
    expect(precedence.diagnostics).toEqual([]);
    expect(precedence.ast?.kind).toBe("or");
  });

  test("explicitly rejects flag: with structured inline diagnostic and exact span", () => {
    const query = "deck:Science flag:1 is:due";
    const parsed = parseSearchQuery(query);
    expect(parsed.diagnostics).toHaveLength(1);
    const diag = parsed.diagnostics[0];
    expect(diag?.code).toBe("UNSUPPORTED_FLAG_TOKEN");
    expect(diag?.raw).toBe("flag:1");
    expect(query.slice(diag?.span.start, diag?.span.end)).toBe("flag:1");
    expect(diag?.message).toMatch(/flag:/i);

    const negFlag = parseSearchQuery("-flag:red");
    expect(negFlag.diagnostics).toHaveLength(1);
    expect(negFlag.diagnostics[0]?.code).toBe("UNSUPPORTED_FLAG_TOKEN");
  });

  test("surfaces structured diagnostics with error spans for malformed syntax and invalid tokens", () => {
    const cases: ReadonlyArray<{ query: string; expectedCode: SearchDiagnosticCode }> = [
      { query: 'deck:"unterminated', expectedCode: "UNTERMINATED_QUOTE" },
      { query: "(deck:Science is:due", expectedCode: "UNCLOSED_LPAREN" },
      { query: "deck:Science)", expectedCode: "UNEXPECTED_RPAREN" },
      { query: "()", expectedCode: "EMPTY_GROUP" },
      { query: "OR is:due", expectedCode: "DANGLING_OPERATOR" },
      { query: "is:due OR", expectedCode: "DANGLING_OPERATOR" },
      { query: "is:due OR OR is:new", expectedCode: "DANGLING_OPERATOR" },
      { query: "-", expectedCode: "DANGLING_OPERATOR" },
      { query: "is:unknown", expectedCode: "INVALID_IS_VALUE" },
      { query: "has:video", expectedCode: "INVALID_HAS_VALUE" },
      { query: "prop:lapses", expectedCode: "INVALID_PROP_SYNTAX" },
      { query: "prop:foo>2", expectedCode: "INVALID_PROP_SYNTAX" },
      { query: "prop:ivl>=abc", expectedCode: "INVALID_PROP_SYNTAX" },
      { query: "added:0", expectedCode: "INVALID_DAYS_VALUE" },
      { query: "rated:abc", expectedCode: "INVALID_DAYS_VALUE" },
      { query: "field:Front", expectedCode: "INVALID_FIELD_SYNTAX" },
      { query: "field:Front:", expectedCode: "INVALID_FIELD_SYNTAX" },
      { query: "deck:", expectedCode: "INVALID_TOKEN_VALUE" },
      { query: "deck:exact:", expectedCode: "INVALID_TOKEN_VALUE" },
      { query: "tag:", expectedCode: "INVALID_TOKEN_VALUE" },
      { query: "note:", expectedCode: "INVALID_TOKEN_VALUE" },
      { query: "card:", expectedCode: "INVALID_TOKEN_VALUE" },
      { query: "unknownqual:value", expectedCode: "UNKNOWN_QUALIFIER" },
    ];

    for (const c of cases) {
      const parsed = parseSearchQuery(c.query);
      expect(parsed.diagnostics.length).toBeGreaterThan(0);
      expect(parsed.diagnostics[0]?.code).toBe(c.expectedCode);
      const span = parsed.diagnostics[0]?.span;
      expect(span).toBeDefined();
      if (span) {
        expect(span.start).toBeGreaterThanOrEqual(0);
        expect(span.end).toBeGreaterThan(span.start);
        expect(span.end).toBeLessThanOrEqual(c.query.length);
      }
    }

    // Quoted strings with colons or numeric times like 12:30 are plain text, NOT unknown qualifiers
    expect(parseSearchQuery('"foo:bar"').diagnostics).toEqual([]);
    expect(parseSearchQuery("12:30").diagnostics).toEqual([]);
  });
});

describe("@openstudy/domain structured search — bidirectional Filter Chips", () => {
  test("extracts Filter Chips from raw query, adds/removes/toggles bidirectionally, and preserves OR precedence", () => {
    const initial = 'deck:"Science::Biology" -is:suspended tag:exam mito';
    const chips = extractSearchFilterChips(initial);
    expect(chips).toHaveLength(4);
    expect(chips.map((c) => c.token)).toEqual([
      "deck:Science::Biology",
      "-is:suspended",
      "tag:exam",
      "mito",
    ]);

    // Removing the middle chip preserves all other tokens intact
    const removed = removeSearchFilterChip(initial, chips[1]?.id ?? "");
    expect(removed).toBe('deck:"Science::Biology" tag:exam mito');
    expect(extractSearchFilterChips(removed)).toHaveLength(3);

    // Adding a new chip serializes with quoting when needed and deduplicates
    const added = addSearchFilterChip(removed, {
      predicate: { type: "note_type", name: "Basic (and reversed)" },
    });
    expect(added).toBe('deck:"Science::Biology" tag:exam mito note:"Basic (and reversed)"');
    expect(
      addSearchFilterChip(added, {
        predicate: { type: "note_type", name: "Basic (and reversed)" },
      }),
    ).toBe(added);

    // Toggle adds when absent and removes when present
    const toggledOn = toggleSearchFilterChip("deck:Science", {
      predicate: { type: "is", state: "due" },
    });
    expect(toggledOn).toBe("deck:Science is:due");
    const toggledOff = toggleSearchFilterChip(toggledOn, {
      predicate: { type: "is", state: "due" },
    });
    expect(toggledOff).toBe("deck:Science");

    // Adding a chip to a top-level OR wraps the OR in parentheses to preserve precedence
    const withOr = addSearchFilterChip("is:due OR is:new", {
      predicate: { type: "deck", path: "Science", exact: false },
    });
    expect(withOr).toBe("(is:due OR is:new) deck:Science");

    // Exclusive replacement for sidebar Deck / Note Type clicks
    const replacedDeck = setExclusiveSearchFilterChip("deck:Math is:due", {
      type: "deck",
      path: "Science::Biology",
      exact: false,
    });
    expect(replacedDeck).toBe("is:due deck:Science::Biology");
    // Clicking the already-active Deck toggles it off
    const clearedDeck = setExclusiveSearchFilterChip(replacedDeck, {
      type: "deck",
      path: "Science::Biology",
      exact: false,
    });
    expect(clearedDeck).toBe("is:due");
  });

  test("serializes predicates with escaping and quoting cleanly", () => {
    expect(serializeSearchPredicate({ type: "deck", path: "Cell Biology", exact: false })).toBe(
      'deck:"Cell Biology"',
    );
    expect(serializeSearchPredicate({ type: "deck", path: "Science::Biology", exact: true })).toBe(
      "deck:exact:Science::Biology",
    );
    expect(
      serializeSearchPredicate({ type: "field", fieldName: "Back Extra", value: "ATP synthase" }),
    ).toBe('field:"Back Extra":"ATP synthase"');
    expect(
      serializeSearchPredicate(
        { type: "prop", property: "lapses", operator: ">=", value: 5 },
        true,
      ),
    ).toBe("-prop:lapses>=5");
  });
});

describe("@openstudy/domain structured search — evaluator", () => {
  test("evaluates deck subtree vs deck:exact, tag subtree vs tag:none, note:, card:, and field:", () => {
    const bioCell = makeDoc({
      deckPath: "Science::Biology::Cells",
      noteTypeName: "Basic (Reversed)",
      templateName: "Card 2",
      tags: ["science::biology::atp"],
      fields: { Front: "<b>Mitochondria</b>", Back: "Generates ATP" },
    });
    const scienceRoot = makeDoc({
      deckPath: "Science",
      tags: [],
      fields: { Front: "Gravity", Back: "9.8 m/s^2" },
    });

    // deck subtree vs exact
    expect(evaluateSearchQuery("deck:Science", bioCell, EVAL_CTX)).toBe(true);
    expect(evaluateSearchQuery("deck:science::biology", bioCell, EVAL_CTX)).toBe(true);
    expect(evaluateSearchQuery("deck:exact:Science", bioCell, EVAL_CTX)).toBe(false);
    expect(evaluateSearchQuery("deck:exact:Science", scienceRoot, EVAL_CTX)).toBe(true);
    expect(evaluateSearchQuery("deck:Sci", bioCell, EVAL_CTX)).toBe(false);

    // tag subtree vs tag:none
    expect(evaluateSearchQuery("tag:science", bioCell, EVAL_CTX)).toBe(true);
    expect(evaluateSearchQuery("tag:science::biology", bioCell, EVAL_CTX)).toBe(true);
    expect(evaluateSearchQuery("tag:sci", bioCell, EVAL_CTX)).toBe(false);
    expect(evaluateSearchQuery("tag:none", bioCell, EVAL_CTX)).toBe(false);
    expect(evaluateSearchQuery("tag:none", scienceRoot, EVAL_CTX)).toBe(true);

    // note: and card:
    expect(evaluateSearchQuery('note:"Basic (Reversed)"', bioCell, EVAL_CTX)).toBe(true);
    expect(evaluateSearchQuery('note:"Basic"', bioCell, EVAL_CTX)).toBe(false);
    expect(evaluateSearchQuery('card:"Card 2"', bioCell, EVAL_CTX)).toBe(true);
    expect(evaluateSearchQuery('card:"Card 1"', bioCell, EVAL_CTX)).toBe(false);

    // field:<Name>:<text> and plain text substring matching
    expect(evaluateSearchQuery("field:Front:mito", bioCell, EVAL_CTX)).toBe(true);
    expect(evaluateSearchQuery("field:Back:mito", bioCell, EVAL_CTX)).toBe(false);
    expect(evaluateSearchQuery("field:back:atp", bioCell, EVAL_CTX)).toBe(true);
    expect(evaluateSearchQuery("mito", bioCell, EVAL_CTX)).toBe(true);
    expect(evaluateSearchQuery('"generates atp"', bioCell, EVAL_CTX)).toBe(true);
  });

  test("evaluates all is:, has:, prop:, added:, and rated: predicates and boolean combinations", () => {
    const reviewDueCard = makeDoc({
      scheduling: {
        state: "review",
        dueDay: "2026-07-10",
        scheduledDays: 25,
        reps: 12,
        lapses: 3,
        stability: 30.5,
        difficulty: 6.2,
        suspended: false,
        buriedUntilDay: null,
        buryKind: null,
        filteredDeckId: null,
      },
      tags: ["leech", "bio"],
      media: { hasMedia: true, hasAudio: true, hasImage: false },
      createdStudyDay: "2026-07-05", // 5 days ago
      ratedStudyDays: ["2026-07-01", "2026-07-10"], // rated today (0 days ago)
    });

    const newCard = makeDoc({
      scheduling: { state: "new" },
      tags: [],
      media: { hasMedia: true, hasAudio: false, hasImage: true },
      createdStudyDay: "2026-07-10", // today
      ratedStudyDays: [],
    });

    const buriedLearningCard = makeDoc({
      scheduling: {
        state: "relearning",
        dueAt: EVAL_CTX.now - 60_000,
        buriedUntilDay: "2026-07-10",
        buryKind: "manual",
        filteredDeckId: "fd-1",
      },
    });

    const suspendedDueCard = makeDoc({
      scheduling: {
        state: "review",
        dueDay: "2026-07-09",
        suspended: true,
      },
    });

    // is:
    expect(evaluateSearchQuery("is:review is:due is:leech", reviewDueCard, EVAL_CTX)).toBe(true);
    expect(evaluateSearchQuery("is:new", newCard, EVAL_CTX)).toBe(true);
    expect(evaluateSearchQuery("is:due", newCard, EVAL_CTX)).toBe(false);
    expect(
      evaluateSearchQuery("is:learn is:buried is:filtered", buriedLearningCard, EVAL_CTX),
    ).toBe(true);
    // Buried and suspended cards are NOT is:due
    expect(evaluateSearchQuery("is:due", buriedLearningCard, EVAL_CTX)).toBe(false);
    expect(evaluateSearchQuery("is:due", suspendedDueCard, EVAL_CTX)).toBe(false);
    expect(evaluateSearchQuery("is:suspended", suspendedDueCard, EVAL_CTX)).toBe(true);

    // Expired burial is NOT buried
    const expiredBurialCard = makeDoc({
      scheduling: {
        state: "review",
        dueDay: "2026-07-10",
        buriedUntilDay: "2026-07-09",
        buryKind: "sibling",
      },
    });
    expect(evaluateSearchQuery("is:buried", expiredBurialCard, EVAL_CTX)).toBe(false);
    expect(evaluateSearchQuery("is:due", expiredBurialCard, EVAL_CTX)).toBe(true);

    // has:
    expect(evaluateSearchQuery("has:media has:audio -has:image", reviewDueCard, EVAL_CTX)).toBe(
      true,
    );
    expect(evaluateSearchQuery("has:media has:image -has:audio", newCard, EVAL_CTX)).toBe(true);

    // prop:
    expect(
      evaluateSearchQuery(
        "prop:lapses>=3 prop:ivl>21 prop:reps=12 prop:d<=6.5 prop:s>=30",
        reviewDueCard,
        EVAL_CTX,
      ),
    ).toBe(true);
    expect(evaluateSearchQuery("prop:ivl=0 prop:reps=0", newCard, EVAL_CTX)).toBe(true);
    // Uninitialized FSRS d/s on new cards must not match numeric comparisons
    expect(evaluateSearchQuery("prop:d<10", newCard, EVAL_CTX)).toBe(false);
    expect(evaluateSearchQuery("prop:s<10", newCard, EVAL_CTX)).toBe(false);

    // added: and rated:
    expect(evaluateSearchQuery("added:1", newCard, EVAL_CTX)).toBe(true);
    expect(evaluateSearchQuery("added:5", reviewDueCard, EVAL_CTX)).toBe(false); // 5 days ago -> outside [0..4]
    expect(evaluateSearchQuery("added:6", reviewDueCard, EVAL_CTX)).toBe(true); // 5 days ago -> within [0..5]
    expect(evaluateSearchQuery("rated:1", reviewDueCard, EVAL_CTX)).toBe(true);
    expect(evaluateSearchQuery("rated:1", newCard, EVAL_CTX)).toBe(false);

    // Complex boolean grouping & negation
    expect(
      evaluateSearchQuery(
        "(is:new OR (is:review prop:ivl>=21)) -is:suspended",
        reviewDueCard,
        EVAL_CTX,
      ),
    ).toBe(true);
    expect(
      evaluateSearchQuery(
        "(is:new OR (is:review prop:ivl>=21)) -is:suspended",
        suspendedDueCard,
        EVAL_CTX,
      ),
    ).toBe(false);
    expect(evaluateSearchQuery("-(is:suspended OR is:buried)", reviewDueCard, EVAL_CTX)).toBe(true);
    expect(evaluateSearchQuery("-(is:suspended OR is:buried)", buriedLearningCard, EVAL_CTX)).toBe(
      false,
    );
  });

  test("handles edge cases: hyphenated words, escaped quotes, case-insensitive qualifiers, intraday vs interday learning due, and multiple diagnostics", () => {
    const hyphenDoc = makeDoc({
      fields: { Front: 'Anti-inflammatory "co-enzyme" alpha', Back: "Details" },
    });
    expect(evaluateSearchQuery("anti-inflammatory", hyphenDoc, EVAL_CTX)).toBe(true);
    expect(evaluateSearchQuery('field:Front:"\\"co-enzyme\\""', hyphenDoc, EVAL_CTX)).toBe(true);

    // Case-insensitive qualifiers
    expect(
      evaluateSearchQuery(
        'DECK:science TAG:EXAM NOTE:basic CARD:"card 1" IS:NEW ADDED:3',
        hyphenDoc,
        EVAL_CTX,
      ),
    ).toBe(true);

    // Intraday vs interday learning due checks
    const intradayDue = makeDoc({
      scheduling: { state: "learning", dueAt: EVAL_CTX.now - 1000, dueDay: null },
    });
    const intradayFuture = makeDoc({
      scheduling: { state: "learning", dueAt: EVAL_CTX.now + 60_000, dueDay: null },
    });
    const interdayDue = makeDoc({
      scheduling: { state: "learning", dueAt: null, dueDay: "2026-07-10" },
    });
    const interdayFuture = makeDoc({
      scheduling: { state: "learning", dueAt: null, dueDay: "2026-07-11" },
    });
    expect(evaluateSearchQuery("is:due", intradayDue, EVAL_CTX)).toBe(true);
    expect(evaluateSearchQuery("is:due", intradayFuture, EVAL_CTX)).toBe(false);
    expect(evaluateSearchQuery("is:due", interdayDue, EVAL_CTX)).toBe(true);
    expect(evaluateSearchQuery("is:due", interdayFuture, EVAL_CTX)).toBe(false);

    // Multiple diagnostics preserved in a single query
    const multiDiag = parseSearchQuery("flag:1 is:bogus prop:bad");
    expect(multiDiag.diagnostics).toHaveLength(3);
    expect(multiDiag.diagnostics.map((d) => d.code)).toEqual([
      "UNSUPPORTED_FLAG_TOKEN",
      "INVALID_IS_VALUE",
      "INVALID_PROP_SYNTAX",
    ]);

    // Removing a valid chip does NOT silently strip an unrelated invalid token
    const mixedQuery = "deck:Science flag:1 is:due";
    const mixedChips = extractSearchFilterChips(mixedQuery);
    expect(mixedChips).toHaveLength(2);
    expect(removeSearchFilterChip(mixedQuery, mixedChips[0]?.id ?? "")).toBe("flag:1 is:due");

    // Removing a chip adjacent to explicit AND cleans up dangling AND
    const explicitAnd = "deck:Science AND is:due";
    const andChips = extractSearchFilterChips(explicitAnd);
    expect(removeSearchFilterChip(explicitAnd, andChips[0]?.id ?? "")).toBe("is:due");
    expect(removeSearchFilterChip(explicitAnd, andChips[1]?.id ?? "")).toBe("deck:Science");
  });

  test("evaluates prop:due and rated:N:rating for Review Ahead and Review Forgotten queries", () => {
    const dueIn2Days = makeDoc({
      scheduling: { state: "review", dueDay: "2026-07-12", scheduledDays: 5 },
      ratedStudyDays: ["2026-07-09"],
      ratedEvents: [{ studyDay: "2026-07-09", rating: 1 }],
    });
    const dueIn5Days = makeDoc({
      scheduling: { state: "review", dueDay: "2026-07-15", scheduledDays: 10 },
      ratedStudyDays: ["2026-07-09"],
      ratedEvents: [{ studyDay: "2026-07-09", rating: 3 }],
    });
    const brandNew = makeDoc({
      scheduling: { state: "new", dueDay: null, dueAt: null },
      ratedStudyDays: [],
      ratedEvents: [],
    });

    expect(evaluateSearchQuery("prop:due<=3", dueIn2Days, EVAL_CTX)).toBe(true);
    expect(evaluateSearchQuery("prop:due<=3", dueIn5Days, EVAL_CTX)).toBe(false);
    expect(evaluateSearchQuery("prop:due<=3", brandNew, EVAL_CTX)).toBe(false);
    expect(evaluateSearchQuery("prop:due=2", dueIn2Days, EVAL_CTX)).toBe(true);

    expect(evaluateSearchQuery("rated:2:1", dueIn2Days, EVAL_CTX)).toBe(true);
    expect(evaluateSearchQuery("rated:2:1", dueIn5Days, EVAL_CTX)).toBe(false);
    expect(evaluateSearchQuery("rated:2:3", dueIn5Days, EVAL_CTX)).toBe(true);
    expect(evaluateSearchQuery("rated:1:1", dueIn2Days, EVAL_CTX)).toBe(false);

    const invalidRated = parseSearchQuery("rated:2:5");
    expect(invalidRated.diagnostics).toHaveLength(1);
    expect(invalidRated.diagnostics[0]?.code).toBe("INVALID_DAYS_VALUE");
  });
});
