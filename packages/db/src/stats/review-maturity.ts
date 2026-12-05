import { sql } from "drizzle-orm";
import { reviews } from "../schema";

// For review-kind activity, an unknown historical interval never implies Mature.
// Rating metrics must apply their own graded-row eligibility before grouping.
export const historicalReviewMaturity = sql<"young" | "mature">`
  case when ${reviews.scheduledDaysBefore} >= 21 then 'mature' else 'young' end
`;
