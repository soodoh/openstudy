import { MATURE_INTERVAL_DAYS } from "@openstudy/scheduler";
import { sql } from "drizzle-orm";
import { reviews } from "../schema";

export const historicalReviewMaturity = sql<"young" | "mature" | null>`case
  when ${reviews.scheduledDaysBefore} >= ${MATURE_INTERVAL_DAYS} then 'mature'
  when ${reviews.scheduledDaysBefore} < ${MATURE_INTERVAL_DAYS} then 'young'
end`;
