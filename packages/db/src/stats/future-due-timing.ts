import type { StudyDay } from "@openstudy/domain";
import { sql } from "drizzle-orm";
import { cards } from "../schema";

export function getFutureDueTiming(today: StudyDay) {
  const scheduledDay = sql<StudyDay | null>`case
    when ${cards.state} in ('learning', 'relearning') and ${cards.dueAt} is not null then ${today}
    else ${cards.dueDay}
  end`;
  const availableDay = sql`case
    when ${cards.buriedUntilDay} >= ${today} then date(${cards.buriedUntilDay}, '+1 day')
    else ${today}
  end`;
  return {
    studyDay: sql<StudyDay | null>`max(${availableDay}, ${scheduledDay})`,
    overdue: sql`${scheduledDay} < ${today} and ${availableDay} = ${today}`,
  };
}
