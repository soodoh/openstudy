import type {
  BrowserCardColumnKey,
  BrowserInspectorPosition,
  BrowserNoteColumnKey,
  BrowserPreferences,
  BrowserSortDirection,
  CleanupPreferences,
  CollectionUiPreferences,
  DeckPresetConfig,
  EasyDaysWeights,
  FilteredDeckCramDelays,
  FilteredDeckSortOrder,
  NoteFieldKind,
  StandardBuiltInNoteTypeKind,
  StudyPreferences,
} from "./models";

export const DEFAULT_TIMEZONE = "UTC";
export const DEFAULT_TIMEZONE_AUTOMATIC = true;
export const DEFAULT_DAY_ROLLOVER_HOUR = 4;
export const DEFAULT_TRASH_RETENTION_DAYS = 30;
export const DEFAULT_UNUSED_MEDIA_CLEANUP_ENABLED = true;
export const DEFAULT_UNUSED_MEDIA_CLEANUP_HOUR = 0;
export const DEFAULT_UNUSED_MEDIA_GRACE_HOURS = 24;
export const DEFAULT_CLEANUP_PREFERENCES: CleanupPreferences = Object.freeze({
  trashRetentionDays: DEFAULT_TRASH_RETENTION_DAYS,
  unusedMediaCleanupEnabled: DEFAULT_UNUSED_MEDIA_CLEANUP_ENABLED,
  unusedMediaCleanupHour: DEFAULT_UNUSED_MEDIA_CLEANUP_HOUR,
  unusedMediaGraceHours: DEFAULT_UNUSED_MEDIA_GRACE_HOURS,
});

export const BROWSER_CARD_COLUMN_KEYS: readonly BrowserCardColumnKey[] = Object.freeze([
  "sortField",
  "templateName",
  "homeDeck",
  "due",
  "state",
  "intervalStability",
  "lapses",
  "tags",
  "difficulty",
  "retrievability",
  "reps",
  "noteType",
  "createdAt",
  "updatedAt",
]);

export const DEFAULT_BROWSER_CARD_VISIBLE_COLUMNS: readonly BrowserCardColumnKey[] = Object.freeze([
  "sortField",
  "templateName",
  "homeDeck",
  "due",
  "state",
  "intervalStability",
  "lapses",
  "tags",
]);

export const BROWSER_NOTE_COLUMN_KEYS: readonly BrowserNoteColumnKey[] = Object.freeze([
  "sortField",
  "noteType",
  "cardCount",
  "tags",
  "updatedAt",
  "homeDecks",
  "createdAt",
]);

export const DEFAULT_BROWSER_NOTE_VISIBLE_COLUMNS: readonly BrowserNoteColumnKey[] = Object.freeze([
  "sortField",
  "noteType",
  "cardCount",
  "tags",
  "updatedAt",
]);

export const DEFAULT_BROWSER_PREFERENCES: BrowserPreferences = Object.freeze({
  cardsVisibleColumns: DEFAULT_BROWSER_CARD_VISIBLE_COLUMNS,
  notesVisibleColumns: DEFAULT_BROWSER_NOTE_VISIBLE_COLUMNS,
  cardsSortBy: "due",
  cardsSortDirection: "asc",
  notesSortBy: "updatedAt",
  notesSortDirection: "desc",
  inspectorPosition: "right",
});

export const DEFAULT_STUDY_PREFERENCES: StudyPreferences = Object.freeze({
  showRemainingCounts: true,
  showNextIntervals: true,
  showReviewTimer: false,
  swipeGesturesEnabled: false,
  wakeLockEnabled: true,
});

export const DEFAULT_COLLECTION_UI_PREFERENCES: CollectionUiPreferences = Object.freeze({
  browser: DEFAULT_BROWSER_PREFERENCES,
  study: DEFAULT_STUDY_PREFERENCES,
});

export const FILTERED_DECK_SORT_ORDERS: readonly FilteredDeckSortOrder[] = Object.freeze([
  "order_due",
  "oldest_seen_first",
  "random",
  "increasing_intervals",
  "decreasing_intervals",
  "most_lapses",
  "order_added",
  "latest_added_first",
  "relative_overdueness",
]);

export const DEFAULT_FILTERED_DECK_LIMIT = 100;
export const DEFAULT_FILTERED_DECK_ORDER: FilteredDeckSortOrder = "order_due";
export const DEFAULT_FILTERED_DECK_CRAM_DELAYS: FilteredDeckCramDelays = Object.freeze({
  againMinutes: 1,
  hardMinutes: 6,
  goodMinutes: 10,
});

const CARD_COL_SET = new Set<string>(BROWSER_CARD_COLUMN_KEYS);
const NOTE_COL_SET = new Set<string>(BROWSER_NOTE_COLUMN_KEYS);

function sanitizeColumnSelection<T extends string>(
  raw: unknown,
  allowed: ReadonlySet<string>,
  fallback: readonly T[],
): readonly T[] {
  if (!Array.isArray(raw)) {
    return fallback;
  }
  const seen = new Set<string>();
  const out: T[] = [];
  for (const item of raw) {
    if (typeof item === "string" && allowed.has(item) && !seen.has(item)) {
      seen.add(item);
      out.push(item as T);
    }
  }
  return out.length > 0 ? out : fallback;
}

function sanitizeSortDirection(raw: unknown, fallback: BrowserSortDirection): BrowserSortDirection {
  return raw === "asc" || raw === "desc" ? raw : fallback;
}

function sanitizeInspectorPosition(
  raw: unknown,
  fallback: BrowserInspectorPosition,
): BrowserInspectorPosition {
  return raw === "right" || raw === "bottom" ? raw : fallback;
}

function sanitizeBoolean(raw: unknown, fallback: boolean): boolean {
  return typeof raw === "boolean" ? raw : fallback;
}

/**
 * Hydrates persisted `ui_preferences_json` safely into canonical `CollectionUiPreferences`
 * with defaults for any missing or unrecognized fields.
 */
export function normalizeCollectionUiPreferences(raw: unknown): CollectionUiPreferences {
  const obj = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const rawBrowser =
    obj.browser && typeof obj.browser === "object" ? (obj.browser as Record<string, unknown>) : {};
  const rawStudy =
    obj.study && typeof obj.study === "object" ? (obj.study as Record<string, unknown>) : {};

  const cardsSortBy =
    typeof rawBrowser.cardsSortBy === "string" && CARD_COL_SET.has(rawBrowser.cardsSortBy)
      ? (rawBrowser.cardsSortBy as BrowserCardColumnKey)
      : DEFAULT_BROWSER_PREFERENCES.cardsSortBy;
  const notesSortBy =
    typeof rawBrowser.notesSortBy === "string" && NOTE_COL_SET.has(rawBrowser.notesSortBy)
      ? (rawBrowser.notesSortBy as BrowserNoteColumnKey)
      : DEFAULT_BROWSER_PREFERENCES.notesSortBy;

  return {
    browser: {
      cardsVisibleColumns: sanitizeColumnSelection<BrowserCardColumnKey>(
        rawBrowser.cardsVisibleColumns,
        CARD_COL_SET,
        DEFAULT_BROWSER_PREFERENCES.cardsVisibleColumns,
      ),
      notesVisibleColumns: sanitizeColumnSelection<BrowserNoteColumnKey>(
        rawBrowser.notesVisibleColumns,
        NOTE_COL_SET,
        DEFAULT_BROWSER_PREFERENCES.notesVisibleColumns,
      ),
      cardsSortBy,
      cardsSortDirection: sanitizeSortDirection(
        rawBrowser.cardsSortDirection,
        DEFAULT_BROWSER_PREFERENCES.cardsSortDirection,
      ),
      notesSortBy,
      notesSortDirection: sanitizeSortDirection(
        rawBrowser.notesSortDirection,
        DEFAULT_BROWSER_PREFERENCES.notesSortDirection,
      ),
      inspectorPosition: sanitizeInspectorPosition(
        rawBrowser.inspectorPosition,
        DEFAULT_BROWSER_PREFERENCES.inspectorPosition,
      ),
    },
    study: {
      showRemainingCounts: sanitizeBoolean(
        rawStudy.showRemainingCounts,
        DEFAULT_STUDY_PREFERENCES.showRemainingCounts,
      ),
      showNextIntervals: sanitizeBoolean(
        rawStudy.showNextIntervals,
        DEFAULT_STUDY_PREFERENCES.showNextIntervals,
      ),
      showReviewTimer: sanitizeBoolean(
        rawStudy.showReviewTimer,
        DEFAULT_STUDY_PREFERENCES.showReviewTimer,
      ),
      swipeGesturesEnabled: sanitizeBoolean(
        rawStudy.swipeGesturesEnabled,
        DEFAULT_STUDY_PREFERENCES.swipeGesturesEnabled,
      ),
      wakeLockEnabled: sanitizeBoolean(
        rawStudy.wakeLockEnabled,
        DEFAULT_STUDY_PREFERENCES.wakeLockEnabled,
      ),
    },
  };
}
export const DEFAULT_DECK_NAME = "Default";
export const DEFAULT_DECK_PRESET_NAME = "Default";

/**
 * Canonical FSRS-6 default parameters (21 weights).
 */
export const FSRS_6_DEFAULT_WEIGHTS: readonly number[] = Object.freeze([
  0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796, 1.4835,
  0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542,
]);

export const DEFAULT_EASY_DAYS_WEIGHTS: EasyDaysWeights = Object.freeze({
  sun: 1.0,
  mon: 1.0,
  tue: 1.0,
  wed: 1.0,
  thu: 1.0,
  fri: 1.0,
  sat: 1.0,
});

export const DEFAULT_DECK_PRESET_CONFIG: DeckPresetConfig = Object.freeze({
  fsrsWeights: FSRS_6_DEFAULT_WEIGHTS,
  desiredRetention: 0.9,
  maximumInterval: 36500,
  enableShortTerm: true,
  newPerDay: 20,
  reviewsPerDay: 200,
  newCardsIgnoreReviewLimit: false,
  learningStepsMinutes: Object.freeze([1, 10]),
  relearningStepsMinutes: Object.freeze([10]),
  learnAheadMinutes: 20,
  newCardMix: "after_reviews",
  newSortOrder: "sequential",
  reviewSortOrder: "due_then_random",
  buryNewSiblings: true,
  buryReviewSiblings: true,
  buryInterdayLearningSiblings: false,
  leechThreshold: 8,
  leechAction: "suspend",
  maxAnswerSeconds: 60,
  easyDays: DEFAULT_EASY_DAYS_WEIGHTS,
});

export const DEFAULT_STANDARD_CARD_CSS = [
  ".card {",
  "  font-family: system-ui, -apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif;",
  "  font-size: 20px;",
  "  line-height: 1.5;",
  "  text-align: center;",
  "}",
].join("\n");

export const DEFAULT_CLOZE_CARD_CSS = [
  DEFAULT_STANDARD_CARD_CSS,
  ".cloze {",
  "  font-weight: 700;",
  "  color: #2563eb;",
  "}",
  ".nightMode .cloze {",
  "  color: #60a5fa;",
  "}",
].join("\n");

export const DEFAULT_IMAGE_OCCLUSION_CARD_CSS = [
  DEFAULT_STANDARD_CARD_CSS,
  ".io-header {",
  "  font-weight: 600;",
  "  margin-bottom: 12px;",
  "}",
  ".io-extra {",
  "  margin-top: 12px;",
  "}",
  ".io-comments {",
  "  margin-top: 8px;",
  "  font-size: 0.9em;",
  "  opacity: 0.85;",
  "}",
].join("\n");

export interface BuiltInNoteFieldSpec {
  readonly name: string;
  readonly kind: NoteFieldKind;
  readonly sticky: boolean;
  readonly rtl: boolean;
  readonly isSortField?: boolean;
}

export interface BuiltInCardTemplateSpec {
  readonly name: string;
  readonly frontTemplate: string;
  readonly backTemplate: string;
}

export interface StandardBuiltInNoteTypeSpec {
  readonly builtInKind: StandardBuiltInNoteTypeKind;
  readonly name: string;
  readonly kind: "standard";
  readonly css: string;
  readonly fields: readonly BuiltInNoteFieldSpec[];
  readonly cardTemplates: readonly BuiltInCardTemplateSpec[];
}

export interface ClozeBuiltInNoteTypeSpec {
  readonly builtInKind: "cloze";
  readonly name: string;
  readonly kind: "cloze";
  readonly css: string;
  readonly fields: readonly BuiltInNoteFieldSpec[];
  readonly cardTemplates: readonly BuiltInCardTemplateSpec[];
}

export interface ImageOcclusionBuiltInNoteTypeSpec {
  readonly builtInKind: "image_occlusion";
  readonly name: string;
  readonly kind: "image_occlusion";
  readonly css: string;
  readonly fields: readonly BuiltInNoteFieldSpec[];
  readonly cardTemplates: readonly BuiltInCardTemplateSpec[];
}

export type SeededBuiltInNoteTypeSpec =
  | StandardBuiltInNoteTypeSpec
  | ClozeBuiltInNoteTypeSpec
  | ImageOcclusionBuiltInNoteTypeSpec;
export type SeededBuiltInNoteTypeKind = StandardBuiltInNoteTypeKind | "cloze" | "image_occlusion";

/**
 * Per-User Standard built-in Note Type blueprints.
 */
export const STANDARD_BUILTIN_NOTE_TYPES: readonly StandardBuiltInNoteTypeSpec[] = Object.freeze([
  {
    builtInKind: "basic",
    name: "Basic",
    kind: "standard",
    css: DEFAULT_STANDARD_CARD_CSS,
    fields: [
      { name: "Front", kind: "rich_text", sticky: false, rtl: false, isSortField: true },
      { name: "Back", kind: "rich_text", sticky: false, rtl: false },
    ],
    cardTemplates: [
      {
        name: "Card 1",
        frontTemplate: "{{Front}}",
        backTemplate: "{{FrontSide}}\n\n<hr id=answer>\n\n{{Back}}",
      },
    ],
  },
  {
    builtInKind: "basic_reversed",
    name: "Basic (and reversed card)",
    kind: "standard",
    css: DEFAULT_STANDARD_CARD_CSS,
    fields: [
      { name: "Front", kind: "rich_text", sticky: false, rtl: false, isSortField: true },
      { name: "Back", kind: "rich_text", sticky: false, rtl: false },
    ],
    cardTemplates: [
      {
        name: "Card 1",
        frontTemplate: "{{Front}}",
        backTemplate: "{{FrontSide}}\n\n<hr id=answer>\n\n{{Back}}",
      },
      {
        name: "Card 2",
        frontTemplate: "{{Back}}",
        backTemplate: "{{FrontSide}}\n\n<hr id=answer>\n\n{{Front}}",
      },
    ],
  },
  {
    builtInKind: "basic_optional_reversed",
    name: "Basic (optional reversed card)",
    kind: "standard",
    css: DEFAULT_STANDARD_CARD_CSS,
    fields: [
      { name: "Front", kind: "rich_text", sticky: false, rtl: false, isSortField: true },
      { name: "Back", kind: "rich_text", sticky: false, rtl: false },
      { name: "Add Reverse", kind: "plain_text", sticky: false, rtl: false },
    ],
    cardTemplates: [
      {
        name: "Card 1",
        frontTemplate: "{{Front}}",
        backTemplate: "{{FrontSide}}\n\n<hr id=answer>\n\n{{Back}}",
      },
      {
        name: "Card 2",
        frontTemplate: "{{#Add Reverse}}{{Back}}{{/Add Reverse}}",
        backTemplate: "{{FrontSide}}\n\n<hr id=answer>\n\n{{Front}}",
      },
    ],
  },
  {
    builtInKind: "basic_type_in",
    name: "Basic (type in the answer)",
    kind: "standard",
    css: DEFAULT_STANDARD_CARD_CSS,
    fields: [
      { name: "Front", kind: "rich_text", sticky: false, rtl: false, isSortField: true },
      { name: "Back", kind: "plain_text", sticky: false, rtl: false },
    ],
    cardTemplates: [
      {
        name: "Card 1",
        frontTemplate: "{{Front}}\n\n{{type:Back}}",
        backTemplate: "{{Front}}\n\n<hr id=answer>\n\n{{type:Back}}",
      },
    ],
  },
]);

/**
 * Canonical per-User Cloze built-in Note Type blueprint.
 */
export const CLOZE_BUILTIN_NOTE_TYPE: ClozeBuiltInNoteTypeSpec =
  Object.freeze<ClozeBuiltInNoteTypeSpec>({
    builtInKind: "cloze",
    name: "Cloze",
    kind: "cloze",
    css: DEFAULT_CLOZE_CARD_CSS,
    fields: [
      { name: "Text", kind: "cloze_text", sticky: false, rtl: false, isSortField: true },
      { name: "Back Extra", kind: "rich_text", sticky: false, rtl: false },
    ],
    cardTemplates: [
      {
        name: "Cloze",
        frontTemplate: "{{cloze:Text}}",
        backTemplate: "{{cloze:Text}}<br>\n{{Back Extra}}",
      },
    ],
  });

/**
 * Canonical per-User Image Occlusion built-in Note Type blueprint.
 */
export const IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE: ImageOcclusionBuiltInNoteTypeSpec =
  Object.freeze<ImageOcclusionBuiltInNoteTypeSpec>({
    builtInKind: "image_occlusion",
    name: "Image Occlusion",
    kind: "image_occlusion",
    css: DEFAULT_IMAGE_OCCLUSION_CARD_CSS,
    fields: [
      { name: "Occlusion", kind: "image_occlusion", sticky: false, rtl: false },
      { name: "Header", kind: "rich_text", sticky: false, rtl: false, isSortField: true },
      { name: "Back Extra", kind: "rich_text", sticky: false, rtl: false },
      { name: "Comments", kind: "rich_text", sticky: false, rtl: false },
    ],
    cardTemplates: [
      {
        name: "Image Occlusion",
        frontTemplate:
          '{{#Header}}<div class="io-header">{{Header}}</div>{{/Header}}\n{{Occlusion}}',
        backTemplate:
          '{{#Header}}<div class="io-header">{{Header}}</div>{{/Header}}\n{{Occlusion}}\n<hr id=answer>\n{{#Back Extra}}<div class="io-extra">{{Back Extra}}</div>{{/Back Extra}}\n{{#Comments}}<div class="io-comments">{{Comments}}</div>{{/Comments}}',
      },
    ],
  });

/**
 * All per-User built-in Note Types seeded for new and existing Collections.
 */
export const BUILTIN_NOTE_TYPES: readonly SeededBuiltInNoteTypeSpec[] = Object.freeze([
  ...STANDARD_BUILTIN_NOTE_TYPES,
  CLOZE_BUILTIN_NOTE_TYPE,
  IMAGE_OCCLUSION_BUILTIN_NOTE_TYPE,
]);
