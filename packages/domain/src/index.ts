export const HIERARCHY_DELIMITER = "::";

export function splitHierarchyPath(value: string): string[] {
  return value
    .split(HIERARCHY_DELIMITER)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
}
