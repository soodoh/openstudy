import type { StudyDay } from "@openstudy/domain";
import { MATURE_INTERVAL_DAYS } from "@openstudy/scheduler";
import { and, eq, ne, sql } from "drizzle-orm";
import type { OpenStudyDatabase } from "../client";
import { cards } from "../schema";
import type { ResolvedStatsScope } from "./scope";

export interface FutureDueBucket {
  readonly studyDay: StudyDay;
  readonly overdue: number;
  readonly learning: number;
  readonly young: number;
  readonly mature: number;
}

export interface FutureDue {
  readonly buckets: readonly FutureDueBucket[];
  readonly averageDailyReviewLoad: number;
}

export function queryFutureDue(
  connection: OpenStudyDatabase,
  scope: ResolvedStatsScope,
): FutureDue {
  const today = scope.currentStudyDay;
  const scheduledDay = sql<StudyDay | null>`case
    when ${cards.state} in ('learning', 'relearning') and ${cards.dueAt} is not null then ${today}
    else ${cards.dueDay}
  end`;
  const availableDay = sql`case
    when ${cards.buriedUntilDay} >= ${today} then date(${cards.buriedUntilDay}, '+1 day')
    else ${today}
  end`;
  const projected = connection.db.$with("future_due_projection").as(
    connection.db
      .select({
        studyDay: sql<StudyDay | null>`max(${availableDay}, ${scheduledDay})`.as("study_day"),
        bucket: sql`case
          when ${scheduledDay} < ${today} and ${availableDay} = ${today} then 'overdue'
          when ${cards.state} in ('learning', 'relearning') then 'learning'
          when ${cards.scheduledDays} >= ${MATURE_INTERVAL_DAYS} then 'mature'
          else 'young'
        end`.as("bucket"),
        reviewLoad: sql<number>`case
          when ${cards.state} = 'review' and ${cards.scheduledDays} > 0 then 1.0 / ${cards.scheduledDays}
          else 0
        end`.as("review_load"),
      })
      .from(cards)
      .where(and(scope.activeCardsWhere, eq(cards.suspended, false), ne(cards.state, "new"))),
  );
  const rows = connection.db
    .with(projected)
    .select({
      studyDay: projected.studyDay,
      overdue: sql<number>`count(*) filter (where ${projected.bucket} = 'overdue')`,
      learning: sql<number>`count(*) filter (where ${projected.bucket} = 'learning')`,
      young: sql<number>`count(*) filter (where ${projected.bucket} = 'young')`,
      mature: sql<number>`count(*) filter (where ${projected.bucket} = 'mature')`,
      reviewLoad: sql<number>`sum(${projected.reviewLoad})`,
    })
    .from(projected)
    .groupBy(sql`${projected.studyDay}`)
    .orderBy(sql`${projected.studyDay}`)
    .all();
  const buckets: FutureDueBucket[] = [];
  let averageDailyReviewLoad = 0;
  for (const { studyDay, reviewLoad, ...counts } of rows) {
    averageDailyReviewLoad += reviewLoad;
    if (studyDay !== null) buckets.push({ studyDay, ...counts });
  }
  return { buckets, averageDailyReviewLoad };
}
