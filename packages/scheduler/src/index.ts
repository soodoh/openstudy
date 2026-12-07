export {
  buryCard,
  type EvaluateLeechInput,
  evaluateLeech,
  isCardBuried,
  isInterdayLearningCard,
  isIntradayLearningCard,
  LEECH_TAG,
  type LeechEvaluation,
  type PlanReviewUndoInput,
  planReviewUndo,
  type ReviewUndoPlan,
  removeLeechTagFromList,
  type SelectEligibleSiblingsInput,
  selectEligibleSiblingsToBury,
  suspendCard,
  unburyCard,
  unsuspendCard,
} from "./effects";
export {
  type ComputeDeckExamDeadlineMetricsInput,
  computeDeckExamDeadlineMetrics,
  type ExamDeadlineDeckMetrics,
  type ResolvedExamDeadline,
  resolveEffectiveExamDeadline,
  resolveInheritedExamDeadline,
} from "./exam-deadline";
export {
  type BuildFilteredDeckQueueInput,
  buildFilteredDeckQueue,
  type FilteredDeckCandidateCard,
  type FilteredDeckQueueResult,
  type FilteredDeckRatingPreview,
  type FilteredDeckRatingPreviewMap,
  type PreviewFilteredDeckRatingsInput,
  previewFilteredDeckRatings,
  type ScheduleFilteredDeckReviewInput,
  type ScheduleFilteredDeckReviewResult,
  type SortFilteredDeckCandidatesOptions,
  scheduleFilteredDeckReview,
  sortFilteredDeckCandidates,
} from "./filtered-deck";
export {
  capReviewDurationMs,
  computeRetrievability,
  createFsrsModel,
  normalizeFsrsWeights,
  previewRatings,
  type RatingPreview,
  type RatingPreviewMap,
  type ScheduleContext,
  type ScheduleReviewInput,
  type ScheduleReviewResult,
  scheduleReview,
} from "./fsrs";
export {
  type ComputeFuzzedIntervalInput,
  capIntervalToExamDeadline,
  computeFuzzedInterval,
  createFuzzSeed,
  deterministicUnitFloat,
  getActiveExamDeadlineLimit,
  type LoadByDayMap,
} from "./fuzz";
export {
  MAX_MANUAL_DUE_OFFSET_DAYS,
  type ParseSetDueDateSpecResult,
  type PlanResetCardInput,
  type PlanSetDueDateInput,
  type PlanSetDueDateResult,
  parseSetDueDateSpec,
  planResetCard,
  planSetDueDate,
  type SetDueDateSpec,
} from "./manual";
export {
  type EffectiveDailyLimits,
  type EffectiveDeckConfig,
  resolveDeckDesiredRetention,
  resolveEffectiveDeckConfig,
  type SchedulerDeckInput,
  type SchedulerPresetInput,
} from "./presets";
export {
  type BuildStudyQueueInput,
  buildStudyQueue,
  type ComputeDeckSubtreeCountsInput,
  computeDeckSubtreeCounts,
  type DailyUsageReviewInput,
  type DeckDailyUsage,
  type DeckStudyCounts,
  isImportedInterdayLearningReview,
  type SchedulerCardInput,
  type StudyQueueBucket,
  type StudyQueueItem,
  type StudyQueueResult,
  summarizeDailyUsageByCard,
  summarizeDailyUsageByHomeDeck,
  summarizeDailyUsageFromReviews,
} from "./queue";
export {
  type BulkRescheduleCardChange,
  type BulkReschedulePlan,
  type PlanBulkRescheduleInput,
  planBulkReschedule,
  type RescheduleReviewHistoryEntry,
} from "./reschedule";
export {
  type CardCountBucket,
  type CardCounts,
  type CardQueueBucket,
  type ExamDeadlineWorkload,
  type FsrsDistributions,
  type FsrsHistogramBin,
  type FsrsPopulationCard,
  type FutureDue,
  type FutureDueBucket,
  type FutureDueExamDeadline,
  type SummarizeExamDeadlinesInput,
  summarizeExamDeadlines,
  summarizeFsrsDistributions,
} from "./stats-summaries";
export {
  addStudyDays,
  compareStudyDays,
  diffStudyDays,
  getStudyDay,
  getStudyDayStartAt,
  getStudyDayWeekday,
  type StudyDayContext,
  type WeekdayKey,
} from "./study-day";

/**
 * Threshold in days separating a Young Card (< 21 days) from a Mature Card (>= 21 days).
 */
export const MATURE_INTERVAL_DAYS = 21;

export function isMatureInterval(intervalDays: number): boolean {
  return intervalDays >= MATURE_INTERVAL_DAYS;
}

export {
  explainOfflineSchedulingAdjustment,
  matchOfflineCardState,
  offlineCardPrecondition,
  offlineStudyRules,
  planOfflineRating,
} from "./offline-study";
export { buildScheduleContextForCard, scheduledReviewRecord } from "./regular-study";
