import { DEFAULT_FILTERED_DECK_CRAM_DELAYS, DEFAULT_FILTERED_DECK_LIMIT } from "./defaults";
import type { FilteredDeckCramDelays, FilteredDeckFilter, FilteredDeckSortOrder } from "./models";
import { serializeSearchPredicate } from "./search";

export const FILTERED_DECK_SORT_ORDER_LABELS: Readonly<Record<FilteredDeckSortOrder, string>> = {
  order_due: "Order due (overdue first)",
  oldest_seen_first: "Oldest seen first",
  random: "Random",
  increasing_intervals: "Increasing intervals",
  decreasing_intervals: "Decreasing intervals",
  most_lapses: "Most lapses",
  order_added: "Order added",
  latest_added_first: "Latest added first",
  relative_overdueness: "Relative overdueness",
};

export type CustomStudyPresetKind =
  | "increase_today_limits"
  | "review_forgotten"
  | "review_ahead"
  | "preview_new"
  | "study_by_state_or_tag";

export const CUSTOM_STUDY_PRESET_KINDS: readonly CustomStudyPresetKind[] = Object.freeze([
  "increase_today_limits",
  "review_forgotten",
  "review_ahead",
  "preview_new",
  "study_by_state_or_tag",
]);

export type CustomStudyCardStateFilter = "all" | "new" | "due" | "review" | "learn";

export type CustomStudyFilteredDeckInput =
  | {
      readonly preset: "review_forgotten";
      readonly deckPath?: string | null;
      readonly days: number;
      readonly limit?: number;
      readonly reschedule?: boolean;
    }
  | {
      readonly preset: "review_ahead";
      readonly deckPath?: string | null;
      readonly days: number;
      readonly limit?: number;
      readonly reschedule?: boolean;
    }
  | {
      readonly preset: "preview_new";
      readonly deckPath?: string | null;
      readonly addedWithinDays?: number;
      readonly limit?: number;
    }
  | {
      readonly preset: "study_by_state_or_tag";
      readonly deckPath?: string | null;
      readonly cardState: CustomStudyCardStateFilter;
      readonly includeTags?: readonly string[];
      readonly excludeTags?: readonly string[];
      readonly limit?: number;
      readonly reschedule?: boolean;
    };

export interface CustomStudyFilteredDeckSpec {
  readonly defaultName: string;
  readonly filters: readonly FilteredDeckFilter[];
  readonly reschedule: boolean;
  readonly cramDelays: FilteredDeckCramDelays;
}

function formatDeckScopeToken(deckPath: string | null | undefined): string | null {
  const trimmed = deckPath?.trim() ?? "";
  if (!trimmed) {
    return null;
  }
  return serializeSearchPredicate({ type: "deck", path: trimmed, exact: false });
}

function clampPositiveInt(value: number | undefined, fallback: number, max = 9999): number {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return fallback;
  }
  const rounded = Math.round(value);
  if (rounded < 1) {
    return 1;
  }
  return Math.min(rounded, max);
}

/**
 * Pure builder translating Custom Study presets 2-5 into a valid structured-search
 * Filtered Deck specification shared across UI preview, creation, and tests.
 */
export function buildCustomStudyFilteredDeckSpec(
  input: CustomStudyFilteredDeckInput,
): CustomStudyFilteredDeckSpec {
  const deckToken = formatDeckScopeToken(input.deckPath);
  const limit = clampPositiveInt(input.limit, DEFAULT_FILTERED_DECK_LIMIT);
  const deckLabel = input.deckPath?.trim()
    ? (input.deckPath.trim().split("::").at(-1) ?? input.deckPath.trim())
    : "Collection";

  switch (input.preset) {
    case "review_forgotten": {
      const days = clampPositiveInt(input.days, 1, 365);
      const parts = [deckToken, `rated:${days}:1`].filter((part): part is string => Boolean(part));
      return {
        defaultName: `Custom Study: ${deckLabel}`,
        filters: [
          {
            search: parts.join(" "),
            limit,
            order: "most_lapses",
          },
        ],
        reschedule: input.reschedule ?? false,
        cramDelays: DEFAULT_FILTERED_DECK_CRAM_DELAYS,
      };
    }

    case "review_ahead": {
      const days = clampPositiveInt(input.days, 1, 365);
      const parts = [deckToken, `prop:due<=${days}`].filter((part): part is string =>
        Boolean(part),
      );
      return {
        defaultName: `Custom Study: ${deckLabel}`,
        filters: [
          {
            search: parts.join(" "),
            limit,
            order: "order_due",
          },
        ],
        reschedule: input.reschedule ?? true,
        cramDelays: DEFAULT_FILTERED_DECK_CRAM_DELAYS,
      };
    }

    case "preview_new": {
      const addedDays =
        typeof input.addedWithinDays === "number" && input.addedWithinDays > 0
          ? clampPositiveInt(input.addedWithinDays, 1, 365)
          : 0;
      const parts = [deckToken, "is:new", addedDays > 0 ? `added:${addedDays}` : null].filter(
        (part): part is string => Boolean(part),
      );
      return {
        defaultName: `Custom Study: ${deckLabel}`,
        filters: [
          {
            search: parts.join(" "),
            limit,
            order: "order_added",
          },
        ],
        reschedule: false,
        cramDelays: DEFAULT_FILTERED_DECK_CRAM_DELAYS,
      };
    }

    case "study_by_state_or_tag": {
      const parts: string[] = [];
      if (deckToken) {
        parts.push(deckToken);
      }
      if (input.cardState !== "all") {
        parts.push(`is:${input.cardState}`);
      }
      const includeTags = (input.includeTags ?? [])
        .map((t) => t.trim())
        .filter((t) => t.length > 0);
      if (includeTags.length === 1 && includeTags[0]) {
        parts.push(serializeSearchPredicate({ type: "tag", tag: includeTags[0] }));
      } else if (includeTags.length > 1) {
        const orClause = includeTags
          .map((tag) => serializeSearchPredicate({ type: "tag", tag }))
          .join(" OR ");
        parts.push(`(${orClause})`);
      }
      const excludeTags = (input.excludeTags ?? [])
        .map((t) => t.trim())
        .filter((t) => t.length > 0);
      for (const tag of excludeTags) {
        parts.push(serializeSearchPredicate({ type: "tag", tag }, true));
      }

      const defaultReschedule = input.cardState === "due";
      return {
        defaultName: `Custom Study: ${deckLabel}`,
        filters: [
          {
            search: parts.join(" "),
            limit,
            order: input.cardState === "new" ? "order_added" : "order_due",
          },
        ],
        reschedule: input.reschedule ?? defaultReschedule,
        cramDelays: DEFAULT_FILTERED_DECK_CRAM_DELAYS,
      };
    }

    default: {
      const exhaustive: never = input;
      return exhaustive;
    }
  }
}
