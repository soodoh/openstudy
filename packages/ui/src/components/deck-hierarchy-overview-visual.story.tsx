import {
  buildDeckTree,
  DEFAULT_DECK_PRESET_CONFIG,
  type DeckPreset,
  type DeckTreeInput,
  type DeckTreeNode,
  type ExamDeadline,
} from "@openstudy/domain";
import { useMemo } from "react";
import { AllCaughtUpScreen } from "./all-caught-up-screen";
import { Button } from "./button";
import {
  type DeckOverviewExamDeadlineStatus,
  DeckOverviewScreen,
  type DeckOverviewTarget,
} from "./deck-overview-screen";
import { DeckTree, type DeckTreeItem, type DeckTreeItemCounts } from "./deck-tree";
import type { ExamDeadlineInheritedInfo } from "./exam-deadline-dialog";
import { ThemeProvider } from "./theme-provider";
import type { UpcomingExamDeadlineItem } from "./upcoming-exam-deadlines-strip";

const TODAY = "2026-06-01";

const DEFAULT_PRESET: DeckPreset = {
  id: "preset-default",
  collectionId: "col-visual",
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

function buildExamDeadlineStatus(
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

interface RawVisualDeck extends DeckTreeInput {
  readonly isDefault?: boolean;
  readonly counts: DeckTreeItemCounts;
  readonly buriedCount?: number;
  readonly examDeadline?: ExamDeadline;
  readonly examDeadlineStatus?: DeckOverviewExamDeadlineStatus | null;
  readonly inheritedExamDeadline?: ExamDeadlineInheritedInfo | null;
}

const MED_DEADLINE: ExamDeadline = {
  targetDate: "2026-06-11",
  leadTimeDays: 1,
};

const MED_STATUS = buildExamDeadlineStatus("d-med", MED_DEADLINE, "d-med", "Medicine", 60, 12, 5);

const NEURO_STATUS = buildExamDeadlineStatus(
  "d-neuro",
  MED_DEADLINE,
  "d-med",
  "Medicine",
  54,
  8,
  5,
);

const HIERARCHY_DECKS: readonly RawVisualDeck[] = [
  {
    id: "d-default",
    parentDeckId: null,
    name: "Default",
    isDefault: true,
    counts: { newCount: 0, learnCount: 0, dueCount: 0, totalCards: 0 },
  },
  {
    id: "d-lang",
    parentDeckId: null,
    name: "Languages",
    counts: { newCount: 15, learnCount: 3, dueCount: 8, totalCards: 120 },
  },
  {
    id: "d-jp",
    parentDeckId: "d-lang",
    name: "Japanese",
    counts: { newCount: 10, learnCount: 2, dueCount: 5, totalCards: 85 },
  },
  {
    id: "d-jp-vocab",
    parentDeckId: "d-jp",
    name: "Core Vocab",
    counts: { newCount: 10, learnCount: 1, dueCount: 4, totalCards: 55 },
  },
  {
    id: "d-jp-kanji",
    parentDeckId: "d-jp",
    name: "Kanji",
    counts: { newCount: 0, learnCount: 1, dueCount: 1, totalCards: 30 },
  },
  {
    id: "d-es",
    parentDeckId: "d-lang",
    name: "Spanish",
    counts: { newCount: 5, learnCount: 1, dueCount: 3, totalCards: 35 },
  },
  {
    id: "d-es-grammar",
    parentDeckId: "d-es",
    name: "Grammar",
    counts: { newCount: 5, learnCount: 1, dueCount: 3, totalCards: 35 },
  },
  {
    id: "d-med",
    parentDeckId: null,
    name: "Medicine",
    counts: { newCount: 5, learnCount: 2, dueCount: 12, totalCards: 96 },
    buriedCount: 3,
    examDeadline: MED_DEADLINE,
    examDeadlineStatus: MED_STATUS,
  },
  {
    id: "d-neuro",
    parentDeckId: "d-med",
    name: "Neurology",
    counts: { newCount: 5, learnCount: 2, dueCount: 8, totalCards: 64 },
    buriedCount: 3,
    examDeadlineStatus: NEURO_STATUS,
    inheritedExamDeadline: {
      examDeadline: MED_DEADLINE,
      sourceDeckId: "d-med",
      sourceDeckPath: "Medicine",
    },
  },
];

function flattenVisualDecks(rawDecks: readonly RawVisualDeck[]): DeckTreeItem[] {
  const tree = buildDeckTree(rawDecks);
  const out: DeckTreeItem[] = [];
  function walk(nodes: readonly DeckTreeNode<RawVisualDeck>[]) {
    for (const node of nodes) {
      out.push({
        id: node.deck.id,
        parentDeckId: node.deck.parentDeckId,
        name: node.deck.name,
        path: node.path,
        depth: node.depth,
        hasChildren: node.children.length > 0,
        isDefault: node.deck.isDefault,
        presetId: DEFAULT_PRESET.id,
        overrides: node.deck.examDeadline ? { examDeadline: node.deck.examDeadline } : {},
        counts: node.deck.counts,
        buriedCount: node.deck.buriedCount,
        examDeadlineStatus: node.deck.examDeadlineStatus ?? null,
        inheritedExamDeadline: node.deck.inheritedExamDeadline ?? null,
      });
      walk(node.children);
    }
  }
  walk(tree);
  return out;
}

export function DeckHierarchyVisual() {
  const decks = useMemo(() => flattenVisualDecks(HIERARCHY_DECKS), []);
  const upcoming = useMemo<readonly UpcomingExamDeadlineItem[]>(
    () => [
      {
        deckId: "d-med",
        deckName: "Medicine",
        deckPath: "Medicine",
        examDeadline: MED_DEADLINE,
        daysUntilTarget: MED_STATUS.daysUntilTarget,
        marginDate: MED_STATUS.marginDate,
        paceDays: MED_STATUS.paceDays,
        remainingNewCount: MED_STATUS.remainingNewCount,
        remainingDueCount: MED_STATUS.remainingDueCount,
        backlogCount: MED_STATUS.backlogCount,
        requiredDailyPace: MED_STATUS.requiredDailyPace,
        requiredNewPerDay: MED_STATUS.requiredNewPerDay,
        effectiveNewPerDay: MED_STATUS.effectiveNewPerDay,
        lowNewPerDayWarning: MED_STATUS.lowNewPerDayWarning,
        todayDueTotal: 19,
      },
    ],
    [],
  );

  return (
    <ThemeProvider>
      <div className="min-h-screen bg-background p-6 text-foreground">
        <div className="mx-auto max-w-3xl">
          <DeckTree
            decks={decks}
            presets={[DEFAULT_PRESET]}
            currentStudyDay={TODAY}
            upcomingExamDeadlines={upcoming}
            onSelectDeck={() => {}}
            onOpenDeckOverview={() => {}}
            onAddNote={() => {}}
            onCreateDeck={() => {}}
            onRenameDeck={() => {}}
            onMoveDeck={() => {}}
            onUpdateExamDeadline={() => {}}
            onUnburyDeck={() => {}}
          />
        </div>
      </div>
    </ThemeProvider>
  );
}

export function DeckOverviewVisual({ caughtUp = false }: { readonly caughtUp?: boolean }) {
  const deck = useMemo<DeckOverviewTarget>(
    () => ({
      id: "d-neuro",
      name: "Neurology",
      path: "Medicine::Neurology",
      presetId: DEFAULT_PRESET.id,
      overrides: {},
      counts: caughtUp
        ? { newCount: 0, learnCount: 0, dueCount: 0, totalCards: 64 }
        : { newCount: 5, learnCount: 2, dueCount: 8, totalCards: 64 },
      buriedCount: 3,
      examDeadlineStatus: NEURO_STATUS,
      inheritedExamDeadline: {
        examDeadline: MED_DEADLINE,
        sourceDeckId: "d-med",
        sourceDeckPath: "Medicine",
      },
    }),
    [caughtUp],
  );

  return (
    <ThemeProvider>
      <div className="min-h-screen bg-background p-6 text-foreground">
        <DeckOverviewScreen
          deck={deck}
          preset={DEFAULT_PRESET}
          currentStudyDay={TODAY}
          customStudySlot={
            <Button type="button" variant="outline" className="min-h-11">
              Custom Study
            </Button>
          }
          onStudyNow={() => {}}
          onBackToDecks={() => {}}
          onAddNote={() => {}}
          onUnburySubtree={() => {}}
          onSaveTodayLimits={() => {}}
          onClearTodayLimits={() => {}}
          onSaveExamDeadline={() => {}}
        />
      </div>
    </ThemeProvider>
  );
}

export function AllCaughtUpVisual() {
  return (
    <ThemeProvider>
      <div className="min-h-screen bg-background p-6 text-foreground">
        <AllCaughtUpScreen
          totalCardsInCollection={42}
          totalBuriedCount={2}
          studyDay={TODAY}
          customStudySlot={
            <Button type="button" variant="outline" className="min-h-11">
              Custom Study
            </Button>
          }
          onBackToDecks={() => {}}
          onAddNote={() => {}}
        />
      </div>
    </ThemeProvider>
  );
}
