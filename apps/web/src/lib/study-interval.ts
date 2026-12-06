import type { FilteredDeckRatingPreview, RatingPreview } from "@openstudy/scheduler";

export function formatRatingIntervalLabel(
  preview: Pick<
    RatingPreview | FilteredDeckRatingPreview,
    "intervalKind" | "delayMs" | "intervalDays"
  >,
): string {
  if (preview.intervalKind === "exit") {
    return "Exit";
  }
  if (preview.intervalKind === "intraday" && preview.delayMs !== null) {
    const seconds = Math.max(1, Math.round(preview.delayMs / 1_000));
    if (seconds < 60) {
      return "<1m";
    }
    const minutes = Math.round(preview.delayMs / 60_000);
    if (minutes < 60) {
      return `${minutes}m`;
    }
    const hours = Number((preview.delayMs / 3_600_000).toFixed(1));
    return `${hours}h`;
  }

  const days = Math.max(1, preview.intervalDays ?? 1);
  if (days < 30) {
    return `${days}d`;
  }
  if (days < 365) {
    return `${Number((days / 30).toFixed(1))}mo`;
  }
  return `${Number((days / 365).toFixed(1))}y`;
}
