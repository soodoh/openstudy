import type { CardId } from "@openstudy/domain";

export type StudyQueue = "new" | "learning" | "review" | "relearning";

export type Rating = "again" | "hard" | "good" | "easy";

export interface SchedulingSnapshot {
  cardId: CardId;
  queue: StudyQueue;
  intervalDays: number;
}

/**
 * Threshold in days separating a Young Card (< 21 days) from a Mature Card (>= 21 days).
 */
export const MATURE_INTERVAL_DAYS = 21;

export function isMatureInterval(intervalDays: number): boolean {
  return intervalDays >= MATURE_INTERVAL_DAYS;
}
