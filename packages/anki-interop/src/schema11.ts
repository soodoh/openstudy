import {
  array,
  boolean,
  finite,
  integer,
  json,
  legacyInteger,
  MalformedRecord,
  nonemptyText,
  object,
  oneOf,
  parseRecord,
  type RecordFields,
  text,
} from "./read-records";
import type {
  AnkiDayLimit,
  AnkiDeck,
  AnkiDeckConfig,
  AnkiNotetype,
  AnkiNotetypeField,
  AnkiNotetypeTemplate,
  AnkiReadDiagnostic,
} from "./types";

const STOCK_KINDS = [
  "unknown",
  "basic",
  "basic_and_reversed",
  "basic_optional_reversed",
  "basic_typing",
  "cloze",
  "image_occlusion",
] as const;

function identity(row: RecordFields) {
  return {
    id: legacyInteger(row.id, "id"),
    name: nonemptyText(row.name, "name"),
    modifiedSecs: legacyInteger(row.mod, "mod"),
  };
}

function optionalId(value: unknown): bigint | null {
  if (value == null) return null;
  const id = typeof value === "bigint" ? value : BigInt(integer(value, "id"));
  if (id !== BigInt.asIntN(64, id))
    throw new MalformedRecord("id must fit a signed 64-bit integer");
  return id;
}

function field(value: unknown, index: number): AnkiNotetypeField {
  const row = object(value, "field");
  return {
    ordinal: integer(row.ord ?? index, "ord"),
    name: nonemptyText(row.name, "name"),
    sticky: boolean(row.sticky, "sticky"),
    rtl: boolean(row.rtl, "rtl"),
    fontName: text(row.font, "font"),
    fontSize: integer(row.size, "size"),
    description: text(row.description ?? "", "description"),
    plainText: boolean(row.plainText ?? false, "plainText"),
    collapsed: boolean(row.collapsed ?? false, "collapsed"),
    excludeFromSearch: boolean(row.excludeFromSearch ?? false, "excludeFromSearch"),
    id: optionalId(row.id),
    tag: row.tag == null ? null : integer(row.tag, "tag"),
    preventDeletion: boolean(row.preventDeletion ?? false, "preventDeletion"),
  };
}

function template(value: unknown, index: number, modifiedSecs: number): AnkiNotetypeTemplate {
  const row = object(value, "template");
  return {
    ordinal: integer(row.ord ?? index, "ord"),
    name: nonemptyText(row.name, "name"),
    modifiedSecs,
    questionFormat: text(row.qfmt, "qfmt"),
    answerFormat: text(row.afmt ?? "", "afmt"),
    browserQuestionFormat: text(row.bqfmt ?? "", "bqfmt"),
    browserAnswerFormat: text(row.bafmt ?? "", "bafmt"),
    targetDeckId: row.did == null || row.did === 0 ? null : legacyInteger(row.did, "did"),
    browserFontName: text(row.bfont ?? "", "bfont"),
    browserFontSize: integer(row.bsize ?? 0, "bsize"),
    id: optionalId(row.id),
  };
}

function children<T extends { ordinal: number }>(
  raw: unknown,
  parent: number,
  diagnose: AnkiReadDiagnostic[],
  kind: "field" | "template",
  parse: (value: unknown, index: number) => T,
): T[] {
  const records: T[] = [];
  const seen = new Set<number>();
  array(raw, kind).forEach((value, index) => {
    const record = parseRecord(
      diagnose,
      { entityKind: kind, code: kind === "field" ? "MALFORMED_FIELD" : "MALFORMED_TEMPLATE" },
      `${parent}:${index}`,
      () => {
        const record = parse(value, index);
        if (record.ordinal < 0 || seen.has(record.ordinal))
          throw new MalformedRecord("Invalid or duplicate ordinal");
        seen.add(record.ordinal);
        return record;
      },
    );
    if (record) records.push(record);
  });
  return records.sort((a, b) => a.ordinal - b.ordinal);
}

function notetype(row: RecordFields, diagnostics: AnkiReadDiagnostic[]): AnkiNotetype {
  const info = identity(row);
  return {
    ...info,
    kind: oneOf(row.type, [0, 1], "note type kind") === 1 ? "cloze" : "normal",
    sortFieldIndex: integer(row.sortf, "sortf"),
    css: text(row.css, "css"),
    latexPre: text(row.latexPre ?? "", "latexPre"),
    latexPost: text(row.latexPost ?? "", "latexPost"),
    latexSvg: boolean(row.latexsvg ?? false, "latexsvg"),
    originalStockKind:
      STOCK_KINDS[integer(row.originalStockKind ?? 0, "originalStockKind")] ?? "unknown",
    originalId: optionalId(row.originalId),
    requirements: array(row.req ?? [], "req").map((value) => {
      const [ordinal, kind, ordinals] = array(value, "requirement");
      return {
        cardOrdinal: integer(ordinal, "card ordinal"),
        kind: oneOf(kind, ["none", "any", "all"], "requirement kind"),
        fieldOrdinals: array(ordinals, "field ordinals").map((ord) =>
          integer(ord, "field ordinal"),
        ),
      };
    }),
    fields: children(row.flds, info.id, diagnostics, "field", field),
    templates: children(row.tmpls, info.id, diagnostics, "template", (value, index) =>
      template(value, index, info.modifiedSecs),
    ),
  };
}

function today(row: RecordFields, key: string): [number, number] {
  const [day, count] = array(row[key] ?? [0, 0], key);
  return [integer(day, `${key} day`), integer(count, `${key} count`)];
}

function dayLimit(value: unknown, key: string): AnkiDayLimit | null {
  if (value == null) return null;
  const row = object(value, key);
  return { limit: integer(row.limit, "limit"), today: integer(row.today, "today") };
}

function floatArray(value: unknown, name: string): readonly number[] {
  return array(value, name).map((item) => finite(item, name));
}

function deck(row: RecordFields): AnkiDeck {
  const [newDay, newCount] = today(row, "newToday");
  const [reviewDay, reviewCount] = today(row, "revToday");
  const [learnDay, learnCount] = today(row, "lrnToday");
  const [timeDay, millisecondsStudied] = today(row, "timeToday");
  const lastDayStudied = Math.max(newDay, reviewDay, timeDay);
  const base = {
    ...identity({ ...row, mod: row.mod ?? 0 }),
    common: {
      studyCollapsed: boolean(row.collapsed ?? false, "collapsed"),
      browserCollapsed: boolean(row.browserCollapsed ?? false, "browserCollapsed"),
      lastDayStudied,
      newStudied: newDay === lastDayStudied ? newCount : 0,
      reviewStudied: reviewDay === lastDayStudied ? reviewCount : 0,
      learningStudied: learnDay === lastDayStudied ? learnCount : 0,
      millisecondsStudied,
    },
  };
  if (boolean(row.dyn, "dyn")) {
    return {
      ...base,
      kind: "filtered",
      reschedule: boolean(row.resched, "resched"),
      searchTerms: array(row.terms, "terms").map((value) => {
        const [search, limit, order] = array(value, "search term");
        return {
          search: text(search, "search"),
          limit: legacyInteger(limit, "limit"),
          order: integer(order, "order"),
        };
      }),
      legacyDelays: floatArray(row.delays ?? [], "delays"),
      previewDelay: integer(row.previewDelay ?? 0, "previewDelay"),
      previewHardSecs: integer(row.previewHardSecs ?? 0, "previewHardSecs"),
      previewGoodSecs: integer(row.previewGoodSecs ?? 0, "previewGoodSecs"),
      previewAgainSecs: integer(row.previewAgainSecs ?? 0, "previewAgainSecs"),
    };
  }
  return {
    ...base,
    kind: "normal",
    configId: legacyInteger(row.conf, "conf"),
    extendNew: Math.max(0, integer(row.extendNew ?? 0, "extendNew")),
    extendReview: Math.max(0, integer(row.extendRev ?? 0, "extendRev")),
    description: text(row.desc ?? "", "desc"),
    markdownDescription: boolean(row.md ?? false, "md"),
    reviewLimit: row.reviewLimit == null ? null : integer(row.reviewLimit, "reviewLimit"),
    newLimit: row.newLimit == null ? null : integer(row.newLimit, "newLimit"),
    reviewLimitToday: dayLimit(row.reviewLimitToday, "reviewLimitToday"),
    newLimitToday: dayLimit(row.newLimitToday, "newLimitToday"),
    desiredRetention:
      row.desiredRetention == null ? null : integer(row.desiredRetention, "desiredRetention") / 100,
  };
}

function deckConfig(row: RecordFields): AnkiDeckConfig {
  const next = object(row.new, "new");
  const rev = object(row.rev, "rev");
  const lapse = object(row.lapse, "lapse");
  const [good, easy] = array(next.ints, "ints");
  return {
    ...identity(row),
    learnSteps: floatArray(next.delays, "new.delays"),
    relearnSteps: floatArray(lapse.delays, "lapse.delays"),
    fsrsParams4: floatArray(row.fsrsWeights ?? [], "fsrsWeights"),
    fsrsParams5: floatArray(row.fsrsParams5 ?? [], "fsrsParams5"),
    fsrsParams6: floatArray(row.fsrsParams6 ?? [], "fsrsParams6"),
    easyDaysPercentages: floatArray(row.easyDaysPercentages ?? [], "easyDaysPercentages"),
    newPerDay: integer(next.perDay, "new.perDay"),
    reviewsPerDay: integer(rev.perDay, "rev.perDay"),
    initialEase: finite(next.initialFactor, "initialFactor") / 1000,
    easyMultiplier: finite(rev.ease4, "ease4"),
    hardMultiplier: finite(rev.hardFactor ?? 1.2, "hardFactor"),
    lapseMultiplier: finite(lapse.mult, "mult"),
    intervalMultiplier: finite(rev.ivlFct, "ivlFct"),
    maximumReviewInterval: integer(rev.maxIvl, "maxIvl"),
    minimumLapseInterval: integer(lapse.minInt, "minInt"),
    graduatingIntervalGood: integer(good, "good interval"),
    graduatingIntervalEasy: integer(easy, "easy interval"),
    newCardInsertOrder: oneOf(next.order, [0, 1], "new card order") === 0 ? "random" : "due",
    leechAction: oneOf(lapse.leechAction, [0, 1], "leech action") === 0 ? "suspend" : "tag_only",
    leechThreshold: integer(lapse.leechFails, "leechFails"),
    disableAutoplay: !boolean(row.autoplay, "autoplay"),
    capAnswerTimeToSecs: Math.max(0, integer(row.maxTaken, "maxTaken")),
    showTimer: integer(row.timer ?? 0, "timer") !== 0,
    skipQuestionWhenReplayingAnswer: !boolean(row.replayq ?? false, "replayq"),
    buryNew: boolean(next.bury ?? false, "new.bury"),
    buryReviews: boolean(rev.bury ?? false, "rev.bury"),
    buryInterdayLearning: boolean(row.buryInterdayLearning ?? false, "buryInterdayLearning"),
    newMix: integer(row.newMix ?? 0, "newMix"),
    interdayLearningMix: integer(row.interdayLearningMix ?? 0, "interdayLearningMix"),
    newCardSortOrder: integer(row.newSortOrder ?? 0, "newSortOrder"),
    reviewOrder: integer(row.reviewOrder ?? 0, "reviewOrder"),
    newCardGatherPriority: integer(row.newGatherPriority ?? 0, "newGatherPriority"),
    desiredRetention: finite(row.desiredRetention ?? 0, "desiredRetention"),
    historicalRetention: finite(row.sm2Retention ?? 0, "sm2Retention"),
    stopTimerOnAnswer: boolean(row.stopTimerOnAnswer ?? false, "stopTimerOnAnswer"),
    waitForAudio: boolean(row.waitForAudio ?? true, "waitForAudio"),
    ignoreRevlogsBeforeDate: text(row.ignoreRevlogsBeforeDate ?? "", "ignoreRevlogsBeforeDate"),
  };
}

export function readSchema11(col: RecordFields, diagnostics: AnkiReadDiagnostic[]) {
  function readMap<T extends { id: number }>(
    key: string,
    kind: "notetype" | "deck" | "deck_config",
    parse: (row: RecordFields) => T,
  ): T[] {
    const code = {
      notetype: "MALFORMED_NOTETYPE",
      deck: "MALFORMED_DECK",
      deck_config: "MALFORMED_DECK_CONFIG",
    } as const;
    const source = { entityKind: kind, code: code[kind] };
    const entries = parseRecord(diagnostics, source, undefined, () =>
      object(json(text(col[key], key)), key),
    );
    if (!entries) return [];
    const records: T[] = [];
    for (const [id, item] of Object.entries(entries)) {
      const result = parseRecord(diagnostics, source, id, () => {
        const row = object(item, kind);
        if (String(legacyInteger(row.id, "id")) !== id)
          throw new MalformedRecord("Record ID does not match its map key");
        return parse(row);
      });
      if (result) records.push(result);
    }
    return records;
  }
  const config =
    parseRecord(
      diagnostics,
      { entityKind: "collection", code: "MALFORMED_CONFIG" },
      undefined,
      () => object(json(text(col.conf, "conf")), "conf"),
    ) ?? {};
  return {
    config,
    notetypes: readMap("models", "notetype", (row) => notetype(row, diagnostics)),
    decks: readMap("decks", "deck", deck),
    deckConfigs: readMap("dconf", "deck_config", deckConfig),
  };
}
