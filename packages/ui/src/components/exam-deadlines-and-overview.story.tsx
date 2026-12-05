import {
  DEFAULT_DECK_PRESET_CONFIG,
  type DeckOverrides,
  type DeckPreset,
  type ExamDeadline,
} from "@openstudy/domain";
import { useMemo, useState } from "react";
import { AllCaughtUpScreen } from "./all-caught-up-screen";
import { Button } from "./button";
import {
  type DeckOverviewExamDeadlineStatus,
  DeckOverviewScreen,
  type DeckOverviewTarget,
} from "./deck-overview-screen";
import { DeckTree, type DeckTreeItem } from "./deck-tree";
import type { UpcomingExamDeadlineItem } from "./upcoming-exam-deadlines-strip";

const TODAY = "2026-06-01";

const DEFAULT_PRESET: DeckPreset = {
  id: "preset-default",
  collectionId: "col-1",
  name: "Default",
  isDefault: true,
  config: { ...DEFAULT_DECK_PRESET_CONFIG, newPerDay: 5, reviewsPerDay: 100 },
  createdAt: 1_700_000_000_000,
  updatedAt: 1_700_000_000_000,
};

function diffDaysSimple(from: string, to: string): number {
  const a = Date.parse(`${from}T00:00:00Z`);
  const b = Date.parse(`${to}T00:00:00Z`);
  return Math.round((b - a) / 86_400_000);
}

function addDaysSimple(from: string, delta: number): string {
  const ms = Date.parse(`${from}T00:00:00Z`) + delta * 86_400_000;
  return new Date(ms).toISOString().slice(0, 10);
}

function buildStatus(
  deckId: string,
  examDeadline: ExamDeadline,
  sourceDeckId: string,
  sourceDeckPath: string,
  remainingNewCount: number,
  remainingDueCount: number,
  effectiveNewPerDay: number,
): DeckOverviewExamDeadlineStatus {
  const daysUntilTarget = diffDaysSimple(TODAY, examDeadline.targetDate);
  const isActiveFuture = daysUntilTarget > 0;
  const marginDate = addDaysSimple(examDeadline.targetDate, -examDeadline.leadTimeDays);
  const daysUntilMargin = diffDaysSimple(TODAY, marginDate);
  const paceDays = Math.max(1, daysUntilMargin);
  const backlogCount = remainingNewCount + remainingDueCount;
  const requiredDailyPace = backlogCount > 0 ? Math.ceil(backlogCount / paceDays) : 0;
  const requiredNewPerDay = remainingNewCount > 0 ? Math.ceil(remainingNewCount / paceDays) : 0;
  const lowNewPerDayWarning =
    isActiveFuture && remainingNewCount > 0 && effectiveNewPerDay * paceDays < remainingNewCount;
  return {
    deckId,
    examDeadline,
    sourceDeckId,
    sourceDeckPath,
    isInherited: sourceDeckId !== deckId,
    isActiveFuture,
    daysUntilTarget,
    marginDate,
    daysUntilMargin,
    paceDays,
    remainingNewCount,
    remainingDueCount,
    backlogCount,
    requiredDailyPace,
    requiredNewPerDay,
    effectiveNewPerDay,
    lowNewPerDayWarning,
  };
}

export function ExamDeadlinesDeckTree() {
  const [medDeadline, setMedDeadline] = useState<ExamDeadline | null>({
    targetDate: "2026-06-11",
    leadTimeDays: 1,
  });
  const [neuroDeadline, setNeuroDeadline] = useState<ExamDeadline | null>(null);
  const [neuroBuried, setNeuroBuried] = useState(2);
  const [lastAction, setLastAction] = useState("none");

  const decks = useMemo<DeckTreeItem[]>(() => {
    const medStatus = medDeadline
      ? buildStatus("d-med", medDeadline, "d-med", "Medicine", 60, 12, 5)
      : null;

    const neuroEffective = neuroDeadline ?? medDeadline;
    const neuroStatus = neuroEffective
      ? buildStatus(
          "d-neuro",
          neuroEffective,
          neuroDeadline ? "d-neuro" : "d-med",
          neuroDeadline ? "Medicine::Neurology" : "Medicine",
          20,
          4,
          5,
        )
      : null;

    return [
      {
        id: "d-med",
        parentDeckId: null,
        name: "Medicine",
        path: "Medicine",
        depth: 0,
        hasChildren: true,
        presetId: DEFAULT_PRESET.id,
        overrides: medDeadline ? { examDeadline: medDeadline } : {},
        counts: { newCount: 5, learnCount: 0, dueCount: 12, totalCards: 80 },
        buriedCount: neuroBuried,
        examDeadlineStatus: medStatus,
        inheritedExamDeadline: null,
      },
      {
        id: "d-neuro",
        parentDeckId: "d-med",
        name: "Neurology",
        path: "Medicine::Neurology",
        depth: 1,
        hasChildren: false,
        presetId: DEFAULT_PRESET.id,
        overrides: neuroDeadline ? { examDeadline: neuroDeadline } : {},
        counts: { newCount: 5, learnCount: 0, dueCount: 4, totalCards: 30 },
        buriedCount: neuroBuried,
        examDeadlineStatus: neuroStatus,
        inheritedExamDeadline: medDeadline
          ? { examDeadline: medDeadline, sourceDeckId: "d-med", sourceDeckPath: "Medicine" }
          : null,
      },
    ];
  }, [medDeadline, neuroDeadline, neuroBuried]);

  const upcoming = useMemo<UpcomingExamDeadlineItem[]>(() => {
    const out: UpcomingExamDeadlineItem[] = [];
    for (const d of decks) {
      const s = d.examDeadlineStatus;
      if (s && !s.isInherited && s.isActiveFuture) {
        out.push({
          deckId: d.id,
          deckName: d.name,
          deckPath: d.path,
          examDeadline: s.examDeadline,
          daysUntilTarget: s.daysUntilTarget,
          marginDate: s.marginDate,
          paceDays: s.paceDays,
          remainingNewCount: s.remainingNewCount,
          remainingDueCount: s.remainingDueCount,
          backlogCount: s.backlogCount,
          requiredDailyPace: s.requiredDailyPace,
          requiredNewPerDay: s.requiredNewPerDay,
          effectiveNewPerDay: s.effectiveNewPerDay,
          lowNewPerDayWarning: s.lowNewPerDayWarning,
          todayDueTotal: d.counts.newCount + d.counts.learnCount + d.counts.dueCount,
        });
      }
    }
    return out;
  }, [decks]);

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4">
      <div className="text-xs text-muted-foreground">
        Last action: <span data-testid="story-last-action">{lastAction}</span>
      </div>
      <DeckTree
        decks={decks}
        presets={[DEFAULT_PRESET]}
        currentStudyDay={TODAY}
        upcomingExamDeadlines={upcoming}
        onSelectDeck={(deckId) => setLastAction(`study:${deckId}`)}
        onOpenDeckOverview={(deckId) => setLastAction(`overview:${deckId}`)}
        onUpdateExamDeadline={({ deckId, examDeadline }) => {
          if (deckId === "d-med") {
            setMedDeadline(examDeadline);
          } else if (deckId === "d-neuro") {
            setNeuroDeadline(examDeadline);
          }
          setLastAction(`exam:${deckId}:${examDeadline?.targetDate ?? "cleared"}`);
        }}
        onUnburyDeck={({ deckId }) => {
          setNeuroBuried(0);
          setLastAction(`unbury:${deckId}`);
        }}
      />
    </div>
  );
}

export function InteractiveDeckOverview() {
  const [buriedCount, setBuriedCount] = useState(3);
  const [newCount, setNewCount] = useState(0);
  const [overrides, setOverrides] = useState<DeckOverrides>({
    examDeadline: { targetDate: "2026-06-15", leadTimeDays: 2 },
  });
  const [lastAction, setLastAction] = useState("none");
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const deck = useMemo<DeckOverviewTarget>(() => {
    const deadlineStatus = overrides.examDeadline
      ? buildStatus(
          "d-bio",
          overrides.examDeadline,
          "d-bio",
          "Biology::Genetics",
          15,
          2,
          overrides.dailyLimits?.newPerDay ?? DEFAULT_PRESET.config.newPerDay,
        )
      : null;

    return {
      id: "d-bio",
      name: "Genetics",
      path: "Biology::Genetics",
      presetId: DEFAULT_PRESET.id,
      overrides,
      counts: {
        newCount,
        learnCount: 0,
        dueCount: 0,
        totalCards: 20,
      },
      buriedCount,
      examDeadlineStatus: deadlineStatus,
      inheritedExamDeadline: null,
    };
  }, [buriedCount, newCount, overrides]);

  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4">
      <div className="text-xs text-muted-foreground">
        Last action: <span data-testid="overview-last-action">{lastAction}</span>
      </div>
      <DeckOverviewScreen
        deck={deck}
        preset={DEFAULT_PRESET}
        currentStudyDay={TODAY}
        statusMessage={statusMessage}
        onDismissStatus={() => setStatusMessage(null)}
        onStudyNow={() => setLastAction("study-now")}
        onBackToDecks={() => setLastAction("back-to-decks")}
        onAddNote={() => setLastAction("add-note")}
        onUnburySubtree={() => {
          setNewCount((prev) => prev + buriedCount);
          setStatusMessage(`Unburied ${buriedCount} Cards.`);
          setBuriedCount(0);
          setLastAction("unburied");
        }}
        onSaveTodayLimits={({ newPerDay, reviewsPerDay }) => {
          setOverrides((prev) => ({
            ...prev,
            dailyLimits: {
              ...(newPerDay !== null ? { newPerDay } : {}),
              ...(reviewsPerDay !== null ? { reviewsPerDay } : {}),
              studyDay: TODAY,
            },
          }));
          if (newPerDay !== null && newPerDay > 0) {
            setNewCount((prev) => Math.max(prev, Math.min(newPerDay, 5)));
          }
          setStatusMessage("Saved today-only daily limits.");
          setLastAction(`limits:${newPerDay ?? "none"}:${reviewsPerDay ?? "none"}`);
        }}
        onClearTodayLimits={() => {
          setOverrides((prev) => ({
            ...prev,
            dailyLimits: null,
          }));
          setStatusMessage("Reset today-only daily limits.");
          setLastAction("limits:cleared");
        }}
        onSaveExamDeadline={(examDeadline) => {
          setOverrides((prev) => ({
            ...prev,
            examDeadline,
          }));
          setStatusMessage(examDeadline ? "Updated Exam Deadline." : "Removed Exam Deadline.");
          setLastAction(`exam:${examDeadline?.targetDate ?? "cleared"}`);
        }}
      />
    </div>
  );
}

export function AllCaughtUpView() {
  const [lastAction, setLastAction] = useState("none");
  return (
    <div className="mx-auto max-w-3xl space-y-4 p-4">
      <div className="text-xs text-muted-foreground">
        Last action: <span data-testid="caught-up-last-action">{lastAction}</span>
      </div>
      <AllCaughtUpScreen
        totalCardsInCollection={42}
        totalBuriedCount={2}
        studyDay={TODAY}
        customStudySlot={
          <Button type="button" variant="outline" onClick={() => setLastAction("custom-study")}>
            Custom Study
          </Button>
        }
        onBackToDecks={() => setLastAction("back-to-decks")}
        onAddNote={() => setLastAction("add-note")}
      />
    </div>
  );
}
