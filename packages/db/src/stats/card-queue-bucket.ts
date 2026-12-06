import type { CardQueueState } from "@openstudy/domain";
import { MATURE_INTERVAL_DAYS } from "@openstudy/scheduler";
import { inArray, type SQL, sql } from "drizzle-orm";
import { cards } from "../schema";

export type CardQueueBucket = "new" | "learning" | "young" | "mature";

const bucketByState = {
  new: "new",
  learning: "learning",
  relearning: "learning",
  review: sql<CardQueueBucket>`case
    when ${cards.scheduledDays} >= ${MATURE_INTERVAL_DAYS} then 'mature'
    else 'young'
  end`,
} satisfies Record<CardQueueState, CardQueueBucket | SQL<CardQueueBucket>>;

const queueStates = Object.keys(bucketByState) as CardQueueState[];

export const cardQueueBucket = sql<CardQueueBucket>`case ${cards.state} ${sql.join(
  queueStates.map((state) => sql`when ${state} then ${bucketByState[state]}`),
  sql` `,
)} end`;

export const isScheduledCardQueueState = inArray(
  cards.state,
  queueStates.filter((state) => bucketByState[state] !== "new"),
);
