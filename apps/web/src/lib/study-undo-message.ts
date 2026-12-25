const LEADING_UNDO_PATTERN = /^undo(?:\s+|$)/i;
const RATING_LABEL_PATTERN = /^rating\s*\(([^)]+)\)$/i;

/**
 * Formats an undo entry label (such as `"Undo rating (Hard)"`) as a clear
 * confirmation message (such as `"Hard rating undone."`).
 */
export function formatUndoneMessage(label: string): string {
  const withoutUndo = label.trim().replace(LEADING_UNDO_PATTERN, "").replace(/\.+$/, "").trim();
  if (!withoutUndo) {
    return "Action undone.";
  }
  const ratingMatch = RATING_LABEL_PATTERN.exec(withoutUndo);
  if (ratingMatch?.[1]) {
    return `${ratingMatch[1].trim()} rating undone.`;
  }
  return `${withoutUndo} undone.`;
}
