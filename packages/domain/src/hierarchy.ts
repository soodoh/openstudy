import type { Deck, NoteFieldDefinition } from "./models";

export const HIERARCHY_DELIMITER = "::";

const WHITESPACE_PATTERN = /\s/;
const HTML_TAG_PATTERN = /<[^>]*>/g;
const COLLAPSE_WHITESPACE_PATTERN = /\s+/g;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) {
      return true;
    }
  }
  return false;
}

export interface DeckTreeInput {
  readonly id: string;
  readonly parentDeckId: string | null;
  readonly name: string;
  readonly trashedAt?: number | null;
}

export interface DeckTreeNode<T extends DeckTreeInput = DeckTreeInput> {
  readonly deck: T;
  readonly path: string;
  readonly depth: number;
  readonly children: readonly DeckTreeNode<T>[];
}

export function splitHierarchyPath(value: string): string[] {
  return value
    .split(HIERARCHY_DELIMITER)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
}

export function normalizeDeckSegment(name: string): string | null {
  if (typeof name !== "string") {
    return null;
  }
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.includes(HIERARCHY_DELIMITER) || hasControlChar(trimmed)) {
    return null;
  }
  return trimmed;
}

export function parseDeckPath(path: string): string[] {
  return splitHierarchyPath(path);
}

export function formatDeckPath(segments: readonly string[]): string {
  return segments
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0)
    .join(HIERARCHY_DELIMITER);
}

export function getDeckAncestorIds(
  deckId: string,
  decksById: ReadonlyMap<string, Pick<DeckTreeInput, "id" | "parentDeckId">>,
): string[] {
  const ancestors: string[] = [];
  const visited = new Set<string>([deckId]);
  let current = decksById.get(deckId);

  while (current?.parentDeckId) {
    const parentId = current.parentDeckId;
    if (visited.has(parentId)) {
      break;
    }
    visited.add(parentId);
    ancestors.push(parentId);
    current = decksById.get(parentId);
  }

  ancestors.reverse();
  return ancestors;
}

export function resolveDeckPath(
  deckId: string,
  decksById: ReadonlyMap<string, Pick<DeckTreeInput, "id" | "parentDeckId" | "name">>,
): string {
  const target = decksById.get(deckId);
  if (!target) {
    return "";
  }
  const ancestorIds = getDeckAncestorIds(deckId, decksById);
  const segments: string[] = [];
  for (const ancestorId of ancestorIds) {
    const ancestor = decksById.get(ancestorId);
    if (ancestor) {
      segments.push(ancestor.name);
    }
  }
  segments.push(target.name);
  return formatDeckPath(segments);
}

export function wouldCreateDeckCycle(
  deckId: string,
  newParentDeckId: string | null,
  decksById: ReadonlyMap<string, Pick<DeckTreeInput, "id" | "parentDeckId">>,
): boolean {
  if (newParentDeckId === null) {
    return false;
  }
  if (newParentDeckId === deckId) {
    return true;
  }
  const visited = new Set<string>([deckId]);
  let currentId: string | null = newParentDeckId;
  while (currentId !== null) {
    if (visited.has(currentId)) {
      return true;
    }
    visited.add(currentId);
    currentId = decksById.get(currentId)?.parentDeckId ?? null;
  }
  return false;
}

function compareDeckNames(a: DeckTreeInput, b: DeckTreeInput): number {
  const byName = a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  if (byName !== 0) {
    return byName;
  }
  return a.id.localeCompare(b.id);
}

export function buildDeckTree<T extends DeckTreeInput>(
  decks: readonly T[],
  options?: { readonly includeTrashed?: boolean },
): DeckTreeNode<T>[] {
  const includeTrashed = options?.includeTrashed ?? false;
  const activeDecks = includeTrashed
    ? [...decks]
    : decks.filter((deck) => deck.trashedAt === undefined || deck.trashedAt === null);

  const activeIds = new Set(activeDecks.map((deck) => deck.id));
  const childrenByParent = new Map<string | null, T[]>();

  for (const deck of activeDecks) {
    const effectiveParentId =
      deck.parentDeckId !== null && activeIds.has(deck.parentDeckId) ? deck.parentDeckId : null;
    const siblings = childrenByParent.get(effectiveParentId);
    if (siblings) {
      siblings.push(deck);
    } else {
      childrenByParent.set(effectiveParentId, [deck]);
    }
  }

  for (const siblings of childrenByParent.values()) {
    siblings.sort(compareDeckNames);
  }

  const visited = new Set<string>();

  function buildNodes(
    parentId: string | null,
    prefixSegments: readonly string[],
  ): DeckTreeNode<T>[] {
    const siblings = childrenByParent.get(parentId) ?? [];
    const result: DeckTreeNode<T>[] = [];
    for (const deck of siblings) {
      if (visited.has(deck.id)) {
        continue;
      }
      visited.add(deck.id);
      const nextSegments = [...prefixSegments, deck.name];
      result.push({
        deck,
        path: formatDeckPath(nextSegments),
        depth: prefixSegments.length,
        children: buildNodes(deck.id, nextSegments),
      });
    }
    return result;
  }

  return buildNodes(null, []);
}

export function normalizeTag(raw: string): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || hasControlChar(trimmed)) {
    return null;
  }
  const rawSegments = trimmed.split(HIERARCHY_DELIMITER);
  const normalizedSegments: string[] = [];
  for (const segment of rawSegments) {
    const seg = segment.trim();
    if (seg.length === 0) {
      continue;
    }
    if (WHITESPACE_PATTERN.test(seg)) {
      return null;
    }
    normalizedSegments.push(seg);
  }
  if (normalizedSegments.length === 0) {
    return null;
  }
  return normalizedSegments.join(HIERARCHY_DELIMITER);
}

export function canonicalizeTagKey(tag: string): string {
  const normalized = normalizeTag(tag);
  return normalized ? normalized.toLowerCase() : "";
}

export function normalizeTagList(rawTags: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const rawTag of rawTags) {
    const normalized = normalizeTag(rawTag);
    if (!normalized) {
      continue;
    }
    const key = normalized.toLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(normalized);
  }
  return result;
}

export function isTagMatchOrDescendant(tag: string, prefix: string): boolean {
  const tagKey = canonicalizeTagKey(tag);
  const prefixKey = canonicalizeTagKey(prefix);
  if (!tagKey || !prefixKey) {
    return false;
  }
  if (tagKey === prefixKey) {
    return true;
  }
  return tagKey.startsWith(`${prefixKey}${HIERARCHY_DELIMITER}`);
}

export function normalizeSortField(value: string): string {
  const decoded = value
    .replace(HTML_TAG_PATTERN, " ")
    .replaceAll("&nbsp;", " ")
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&#39;", "'");
  return decoded.replace(COLLAPSE_WHITESPACE_PATTERN, " ").trim().toLowerCase();
}

/**
 * The Deck and its descendants, root first in breadth-first order. Cycle-safe. The root is
 * always included, even when it is absent from `decks`. With `activeOnly`, only Decks not in
 * Trash are linked as children; the root itself is not checked.
 */
export function deckSubtreeIds(
  decks: Iterable<Pick<Deck, "id" | "parentDeckId" | "trashedAt">>,
  rootId: string,
  options?: { readonly activeOnly?: boolean },
): string[] {
  const children = new Map<string, string[]>();
  for (const deck of decks) {
    if (deck.parentDeckId === null || (options?.activeOnly && deck.trashedAt !== null)) continue;
    const list = children.get(deck.parentDeckId);
    if (list) list.push(deck.id);
    else children.set(deck.parentDeckId, [deck.id]);
  }
  const visited = new Set<string>([rootId]);
  for (const id of visited) {
    for (const child of children.get(id) ?? []) visited.add(child);
  }
  return [...visited];
}

/** The field marked as sort field, else the lowest ordinal. The order of `definitions` is irrelevant. */
export function resolveSortField<T extends Pick<NoteFieldDefinition, "isSortField" | "ordinal">>(
  definitions: readonly T[],
): T | undefined {
  return (
    definitions.find((field) => field.isSortField) ??
    definitions.reduce<T | undefined>(
      (lowest, field) => (lowest === undefined || field.ordinal < lowest.ordinal ? field : lowest),
      undefined,
    )
  );
}

/** The Note's normalized sort-field value; empty when the Note Type has no fields. */
export function computeSortFieldNormalized(
  definitions: readonly Pick<NoteFieldDefinition, "name" | "isSortField" | "ordinal">[],
  values: Readonly<Record<string, string>>,
): string {
  const field = resolveSortField(definitions);
  return field ? normalizeSortField(values[field.name] ?? "") : "";
}

export interface ActiveDeckSet {
  readonly activeIds: ReadonlySet<string>;
  /** The active Default Deck, else the lowest active Deck id, else null. */
  readonly defaultDeckId: string | null;
}

/** The Decks not in Trash and the Deck that new Cards fall back to. */
export function activeDeckSet(
  decks: Iterable<Pick<Deck, "id" | "trashedAt" | "isDefault">>,
): ActiveDeckSet {
  const activeIds = new Set<string>();
  let defaultDeckId: string | null = null;
  let lowestId: string | null = null;
  for (const deck of decks) {
    if (deck.trashedAt !== null) continue;
    activeIds.add(deck.id);
    if (deck.isDefault) defaultDeckId = deck.id;
    if (lowestId === null || deck.id < lowestId) lowestId = deck.id;
  }
  return { activeIds, defaultDeckId: defaultDeckId ?? lowestId };
}
