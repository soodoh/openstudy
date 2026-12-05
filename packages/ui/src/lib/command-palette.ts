import type { ShortcutId } from "./shortcuts";

export type CommandPaletteGroup =
  | "study"
  | "actions"
  | "navigation"
  | "decks"
  | "filtered_decks"
  | "theme";

export interface CommandPaletteGroupMeta {
  readonly group: CommandPaletteGroup;
  readonly label: string;
}

export const COMMAND_PALETTE_GROUPS: readonly CommandPaletteGroupMeta[] = [
  { group: "study", label: "Active Review" },
  { group: "actions", label: "Actions" },
  { group: "navigation", label: "Navigation" },
  { group: "decks", label: "Decks" },
  { group: "filtered_decks", label: "Filtered Decks" },
  { group: "theme", label: "Theme" },
] as const;

export interface CommandPaletteItem {
  readonly id: string;
  readonly group: CommandPaletteGroup;
  readonly label: string;
  readonly subtitle?: string;
  readonly badge?: string;
  readonly keywords?: readonly string[];
  readonly shortcutId?: ShortcutId;
  readonly disabled?: boolean;
  readonly onSelect: () => void;
}

const GROUP_ORDER: Readonly<Record<CommandPaletteGroup, number>> = {
  study: 0,
  actions: 1,
  navigation: 2,
  decks: 3,
  filtered_decks: 4,
  theme: 5,
};

function isWordBoundary(text: string, index: number): boolean {
  if (index === 0) {
    return true;
  }
  const prev = text[index - 1] ?? "";
  return prev === " " || prev === ":" || prev === "/" || prev === "-" || prev === "_";
}

/**
 * Computes a positive fuzzy-match relevance score (`0` = no match).
 * Prefers exact > prefix > contiguous substring > word-boundary > compact subsequence.
 */
export function scoreFuzzyMatch(rawQuery: string, rawTarget: string): number {
  const query = rawQuery.trim().toLowerCase();
  const target = rawTarget.trim().toLowerCase();
  if (!query || !target) {
    return 0;
  }
  if (target === query) {
    return 1000;
  }
  if (target.startsWith(query)) {
    return 850 - Math.min(200, target.length - query.length);
  }

  const substringIdx = target.indexOf(query);
  if (substringIdx !== -1) {
    const boundaryBonus = isWordBoundary(target, substringIdx) ? 140 : 0;
    return 600 + boundaryBonus - Math.min(150, substringIdx * 2);
  }

  // Ordered subsequence scoring
  let qi = 0;
  let score = 0;
  let consecutive = 0;
  let firstMatchIdx = -1;

  for (let ti = 0; ti < target.length && qi < query.length; ti += 1) {
    if (target[ti] === query[qi]) {
      if (firstMatchIdx === -1) {
        firstMatchIdx = ti;
      }
      consecutive += 1;
      score += 18 + consecutive * 10 + (isWordBoundary(target, ti) ? 24 : 0);
      qi += 1;
    } else {
      consecutive = 0;
    }
  }

  if (qi < query.length) {
    return 0;
  }

  return Math.max(
    1,
    200 + score - Math.min(120, firstMatchIdx * 2 + (target.length - query.length)),
  );
}

function scoreItem(item: CommandPaletteItem, tokens: readonly string[]): number {
  const label = item.label;
  const subtitle = item.subtitle ?? "";
  const keywords = item.keywords ?? [];
  const combined = [label, subtitle, ...keywords].filter(Boolean).join(" ");

  let total = 0;
  for (const token of tokens) {
    const labelScore = scoreFuzzyMatch(token, label) * 1.4;
    const subtitleScore = subtitle ? scoreFuzzyMatch(token, subtitle) * 0.9 : 0;
    let keywordScore = 0;
    for (const kw of keywords) {
      keywordScore = Math.max(keywordScore, scoreFuzzyMatch(token, kw));
    }
    const combinedScore = scoreFuzzyMatch(token, combined) * 0.7;
    const best = Math.max(labelScore, subtitleScore, keywordScore, combinedScore);
    if (best <= 0) {
      return 0;
    }
    total += best;
  }

  // Prefer contextual study items slightly on ties
  return total + (6 - GROUP_ORDER[item.group]);
}

export function filterCommandPaletteItems(
  items: readonly CommandPaletteItem[],
  query: string,
): readonly CommandPaletteItem[] {
  const enabledItems = items.filter((item) => !item.disabled);
  const trimmed = query.trim();
  if (!trimmed) {
    return enabledItems;
  }

  const tokens = trimmed.split(/\s+/).filter(Boolean);
  const scored: Array<{
    readonly item: CommandPaletteItem;
    readonly score: number;
    readonly idx: number;
  }> = [];

  for (let idx = 0; idx < enabledItems.length; idx += 1) {
    const item = enabledItems[idx];
    if (!item) continue;
    const score = scoreItem(item, tokens);
    if (score > 0) {
      scored.push({ item, score, idx });
    }
  }

  scored.sort((a, b) => b.score - a.score || a.idx - b.idx);
  return scored.map((entry) => entry.item);
}
