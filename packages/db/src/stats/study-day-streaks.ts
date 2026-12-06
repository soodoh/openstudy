import type { StudyDay } from "@openstudy/domain";
import { addStudyDays, diffStudyDays } from "@openstudy/scheduler";

/** Active Study Days must be distinct and sorted earliest first. */
export function computeStudyDayStreaks(activeDays: Iterable<StudyDay>, today: StudyDay) {
  const yesterday = addStudyDays(today, -1);
  let previous: StudyDay | undefined;
  let run = 0;
  let longestStreak = 0;
  let streakBeforeToday = 0;
  for (const day of activeDays) {
    if (day > today) break;
    run = previous && diffStudyDays(previous, day) === 1 ? run + 1 : 1;
    longestStreak = Math.max(longestStreak, run);
    if (day === yesterday) streakBeforeToday = run;
    previous = day;
  }
  return {
    currentStreak: previous === today ? run : streakBeforeToday,
    longestStreak,
    streakBeforeToday,
    studiedYesterday: streakBeforeToday > 0,
  };
}
