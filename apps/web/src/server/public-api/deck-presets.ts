import type { OpenStudyDatabase } from "@openstudy/db";
import type { DeckPresetConfig } from "@openstudy/domain";
import {
  documentJson,
  documentProblems,
  documentResource,
  idPathParameter,
  type PublicApiSchemaGroup,
  schemaRef,
} from "./openapi";
import type { PublicApiOperation } from "./operation";
import {
  keysetAfter,
  type ListQuery,
  type ListQuerySpec,
  PAGINATION_PARAMETERS,
  pageSchema,
  readListQuery,
} from "./pagination";
import { notFoundProblem, validationFailedProblem } from "./problem";
import { jsonResponse, resourceResponse } from "./responses";

/**
 * The documented public representation of a Deck Preset: the study configuration that
 * Decks reference by `deckPresetId`. Deck Presets are read-only in `/api/v1`.
 */
export interface DeckPresetProjection {
  readonly id: string;
  readonly name: string;
  readonly isDefault: boolean;
  readonly config: DeckPresetConfig;
  readonly createdAt: string;
  readonly updatedAt: string;
}

interface DeckPresetRow {
  readonly id: string;
  readonly name: string;
  readonly is_default: number;
  readonly config_json: string;
  readonly created_at: number;
  readonly updated_at: number;
}

const DECK_PRESET_COLUMNS = "id, name, is_default, config_json, created_at, updated_at";

/**
 * Picks the documented members of a stored configuration, so a member added to
 * `DeckPresetConfig` is published only once it is documented here.
 */
function toConfigProjection(configJson: string): DeckPresetConfig {
  const config = JSON.parse(configJson) as DeckPresetConfig;
  return {
    fsrsWeights: config.fsrsWeights,
    desiredRetention: config.desiredRetention,
    maximumInterval: config.maximumInterval,
    enableShortTerm: config.enableShortTerm,
    newPerDay: config.newPerDay,
    reviewsPerDay: config.reviewsPerDay,
    newCardsIgnoreReviewLimit: config.newCardsIgnoreReviewLimit,
    learningStepsMinutes: config.learningStepsMinutes,
    relearningStepsMinutes: config.relearningStepsMinutes,
    learnAheadMinutes: config.learnAheadMinutes,
    newCardMix: config.newCardMix,
    newSortOrder: config.newSortOrder,
    reviewSortOrder: config.reviewSortOrder,
    buryNewSiblings: config.buryNewSiblings,
    buryReviewSiblings: config.buryReviewSiblings,
    buryInterdayLearningSiblings: config.buryInterdayLearningSiblings,
    leechThreshold: config.leechThreshold,
    leechAction: config.leechAction,
    maxAnswerSeconds: config.maxAnswerSeconds,
    easyDays: {
      sun: config.easyDays.sun,
      mon: config.easyDays.mon,
      tue: config.easyDays.tue,
      wed: config.easyDays.wed,
      thu: config.easyDays.thu,
      fri: config.easyDays.fri,
      sat: config.easyDays.sat,
    },
  };
}

function toDeckPresetProjection(row: DeckPresetRow): DeckPresetProjection {
  return {
    id: row.id,
    name: row.name,
    isDefault: row.is_default === 1,
    config: toConfigProjection(row.config_json),
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

/** Reads a Deck Preset in the Collection, or null when it is missing or in another Collection. */
export function readDeckPresetProjection(
  database: OpenStudyDatabase,
  collectionId: string,
  deckPresetId: string,
): DeckPresetProjection | null {
  const row = database.sqlite
    .query<DeckPresetRow, [string, string]>(
      `SELECT ${DECK_PRESET_COLUMNS} FROM deck_presets WHERE id = ? AND collection_id = ? LIMIT 1`,
    )
    .get(deckPresetId, collectionId);
  return row ? toDeckPresetProjection(row) : null;
}

const DECK_PRESET_EXAMPLE: DeckPresetProjection = {
  id: "5d6e7f80-91a2-4b3c-8d4e-5f6a7b8c9d0e",
  name: "Default",
  isDefault: true,
  config: {
    fsrsWeights: [
      0.212, 1.2931, 2.3065, 8.2956, 6.4133, 0.8334, 3.0194, 0.001, 1.8722, 0.1666, 0.796, 1.4835,
      0.0614, 0.2629, 1.6483, 0.6014, 1.8729, 0.5425, 0.0912, 0.0658, 0.1542,
    ],
    desiredRetention: 0.9,
    maximumInterval: 36500,
    enableShortTerm: true,
    newPerDay: 20,
    reviewsPerDay: 200,
    newCardsIgnoreReviewLimit: false,
    learningStepsMinutes: [1, 10],
    relearningStepsMinutes: [10],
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
    easyDays: { sun: 1, mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1 },
  },
  createdAt: "2026-03-04T05:06:07.000Z",
  updatedAt: "2026-03-04T05:06:07.000Z",
};

const READ_ONLY_NOTE =
  "Deck Presets are read-only in `/api/v1`: `POST`, `PATCH`, `PUT`, and `DELETE` on Deck Preset paths return `405 method_not_allowed` with `Allow: GET`. Manage Deck Presets in the OpenStudy app.";

const nonNegativeInteger = { type: "integer", minimum: 0 } as const;
const minuteSteps = {
  type: "array",
  items: { type: "number", exclusiveMinimum: 0 },
  description: "Step durations in minutes.",
} as const;
const easyDayWeight = { type: "number", minimum: 0, maximum: 1 } as const;

/** `components.schemas` for Deck Preset operations; registered in `operations.ts`. */
export const deckPresetSchemas: PublicApiSchemaGroup = {
  DeckPresetPage: pageSchema("DeckPreset", "Deck Presets"),
  DeckPreset: {
    type: "object",
    description:
      "A Deck Preset: study configuration shared by the Decks whose `deckPresetId` names it.",
    additionalProperties: false,
    required: ["id", "name", "isDefault", "config", "createdAt", "updatedAt"],
    properties: {
      id: { type: "string", description: "Opaque, stable Deck Preset ID." },
      name: { type: "string" },
      isDefault: {
        type: "boolean",
        description: "Whether this is the Collection's default Deck Preset for new Decks.",
      },
      config: schemaRef("DeckPresetConfig"),
      createdAt: { type: "string", format: "date-time" },
      updatedAt: { type: "string", format: "date-time" },
    },
  },
  DeckPresetConfig: {
    type: "object",
    description: "Daily limits, learning steps, FSRS scheduling, ordering, burying, and leeches.",
    additionalProperties: false,
    required: [
      "fsrsWeights",
      "desiredRetention",
      "maximumInterval",
      "enableShortTerm",
      "newPerDay",
      "reviewsPerDay",
      "newCardsIgnoreReviewLimit",
      "learningStepsMinutes",
      "relearningStepsMinutes",
      "learnAheadMinutes",
      "newCardMix",
      "newSortOrder",
      "reviewSortOrder",
      "buryNewSiblings",
      "buryReviewSiblings",
      "buryInterdayLearningSiblings",
      "leechThreshold",
      "leechAction",
      "maxAnswerSeconds",
      "easyDays",
    ],
    properties: {
      fsrsWeights: {
        type: "array",
        description: "FSRS model parameters (17, 19, or 21 values).",
        items: { type: "number", minimum: 0 },
        minItems: 17,
        maxItems: 21,
      },
      desiredRetention: { type: "number", minimum: 0.7, maximum: 0.99 },
      maximumInterval: {
        type: "integer",
        minimum: 1,
        maximum: 36500,
        description: "Longest review interval, in days.",
      },
      enableShortTerm: {
        type: "boolean",
        description: "Whether FSRS schedules same-day (short-term) reviews.",
      },
      newPerDay: { ...nonNegativeInteger, description: "New Cards per Study Day." },
      reviewsPerDay: { ...nonNegativeInteger, description: "Reviews per Study Day." },
      newCardsIgnoreReviewLimit: { type: "boolean" },
      learningStepsMinutes: minuteSteps,
      relearningStepsMinutes: minuteSteps,
      learnAheadMinutes: { type: "number", minimum: 0 },
      newCardMix: { type: "string", enum: ["after_reviews", "before_reviews", "mix"] },
      newSortOrder: { type: "string", enum: ["sequential", "random"] },
      reviewSortOrder: {
        type: "string",
        enum: [
          "due_then_random",
          "due_then_descending_retrievability",
          "due_then_ascending_retrievability",
          "ascending_intervals",
          "descending_intervals",
          "random",
        ],
      },
      buryNewSiblings: { type: "boolean" },
      buryReviewSiblings: { type: "boolean" },
      buryInterdayLearningSiblings: { type: "boolean" },
      leechThreshold: {
        ...nonNegativeInteger,
        description: "Lapses before a Card is treated as a leech.",
      },
      leechAction: { type: "string", enum: ["suspend", "tag_only"] },
      maxAnswerSeconds: { type: "integer", minimum: 1, maximum: 3600 },
      easyDays: {
        type: "object",
        description: "Per-weekday review load weights, from 0 (skip) to 1 (normal).",
        additionalProperties: false,
        required: ["sun", "mon", "tue", "wed", "thu", "fri", "sat"],
        properties: {
          sun: easyDayWeight,
          mon: easyDayWeight,
          tue: easyDayWeight,
          wed: easyDayWeight,
          thu: easyDayWeight,
          fri: easyDayWeight,
          sat: easyDayWeight,
        },
      },
    },
  },
};

/** `GET /deck-presets` takes no filters: Collections hold few Deck Presets. */
const DECK_PRESET_LIST_QUERY: ListQuerySpec<null> = {
  resource: "deck-presets",
  filterParameters: [],
  parseFilters: () => null,
};

function listDeckPresetRows(
  database: OpenStudyDatabase,
  collectionId: string,
  query: ListQuery<null>,
): DeckPresetRow[] {
  const after = keysetAfter(query.after);
  return database.sqlite
    .query<DeckPresetRow, (string | number)[]>(
      `SELECT ${DECK_PRESET_COLUMNS} FROM deck_presets
       WHERE collection_id = ? AND ${after.sql}
       ORDER BY created_at, id LIMIT ?`,
    )
    .all(collectionId, ...after.params, query.limit + 1);
}

const deckPresetIdParameter = idPathParameter("id", "The Deck Preset ID.");

export const deckPresetOperations: readonly PublicApiOperation[] = [
  {
    operationId: "listDeckPresets",
    method: "GET",
    path: "/deck-presets",
    requiredScopes: ["deck-presets:read"],
    openapi: {
      summary: "List Deck Presets",
      description: `Lists the Collection's Deck Presets, oldest first, each with its full configuration. ${READ_ONLY_NOTE}`,
      tags: ["Deck Presets"],
      parameters: [...PAGINATION_PARAMETERS],
      responses: {
        ...documentJson({
          description: "One page of Deck Presets.",
          schema: schemaRef("DeckPresetPage"),
          example: { items: [DECK_PRESET_EXAMPLE], nextCursor: null },
        }),
        ...documentProblems(
          validationFailedProblem([
            { parameter: "limit", detail: "Must be an integer from 1 to 100." },
          ]),
        ),
      },
    },
    handle({ database, collectionId, request, config }) {
      const query = readListQuery(
        { request, collectionId, signingKey: config.secrets.getAppSigningKey() },
        DECK_PRESET_LIST_QUERY,
      );
      const rows = listDeckPresetRows(database, collectionId, query);
      return jsonResponse(
        query.page(
          rows,
          (row) => ({ createdAt: row.created_at, id: row.id }),
          toDeckPresetProjection,
        ),
      );
    },
  },
  {
    operationId: "getDeckPreset",
    method: "GET",
    path: "/deck-presets/{id}",
    requiredScopes: ["deck-presets:read"],
    openapi: {
      summary: "Get a Deck Preset",
      description: READ_ONLY_NOTE,
      tags: ["Deck Presets"],
      parameters: [deckPresetIdParameter],
      responses: {
        ...documentResource({
          description: "The Deck Preset.",
          schema: schemaRef("DeckPreset"),
          example: DECK_PRESET_EXAMPLE,
        }),
        ...documentProblems(notFoundProblem()),
      },
    },
    handle({ database, collectionId, params }) {
      const deckPreset = readDeckPresetProjection(database, collectionId, params.id ?? "");
      if (!deckPreset) throw notFoundProblem();
      return resourceResponse(deckPreset);
    },
  },
];
