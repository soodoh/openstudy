export type Brand<T, Name extends string> = T & { readonly __brand: Name };

export type UserId = Brand<string, "UserId">;
export type CollectionId = Brand<string, "CollectionId">;
export type DeckId = Brand<string, "DeckId">;
export type NoteId = Brand<string, "NoteId">;
export type CardId = Brand<string, "CardId">;

export const HIERARCHY_DELIMITER = "::";

export function splitHierarchyPath(value: string): string[] {
  return value
    .split(HIERARCHY_DELIMITER)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
}
