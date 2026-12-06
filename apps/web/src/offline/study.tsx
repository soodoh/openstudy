import { cardRuntime } from "@openstudy/card-runtime";
import { RATING_LABELS, type ReviewRating } from "@openstudy/domain";
import {
  addStudyDays,
  buildScheduleContextForCard,
  getStudyDayStartAt,
  previewRatings,
} from "@openstudy/scheduler";
import { Button, CardStage } from "@openstudy/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatRatingIntervalLabel } from "../lib/study-interval";
import { type OfflineReplicaView, saveOfflineRating, saveOfflineReviewUndo } from "./replica";
import { syncOfflineCollection } from "./replica-sync";
import { canQueueReviewUndo, latestOfflineReview } from "./review-undo";
import {
  type OfflineStudyCard,
  ratingContext,
  readOfflineStudy,
  studyCardCheckpoint,
} from "./study-state";

const ratings: readonly ReviewRating[] = [1, 2, 3, 4];

function prepare({ card, note, noteType, deckContext }: OfflineStudyCard) {
  return cardRuntime.prepare({
    note,
    noteType,
    deckContext,
    generationKey: card.generationKey,
    seed: `${card.id}:${card.scheduling.reps}`,
  });
}

interface FrontFace {
  readonly html: string;
  readonly css: string;
  readonly hasTypeIn: boolean;
}

function OfflineCard({
  replica,
  study,
  studyCard,
  deckId,
  studyEarly,
  onRefresh,
}: {
  readonly replica: OfflineReplicaView;
  readonly study: NonNullable<ReturnType<typeof readOfflineStudy>>;
  readonly studyCard: OfflineStudyCard;
  readonly deckId: string;
  readonly studyEarly: boolean;
  readonly onRefresh: () => void;
}) {
  const [front, setFront] = useState<FrontFace>();
  const [reveal, setReveal] = useState<{
    html: string;
    css: string;
    labels: ReadonlyMap<ReviewRating, string>;
  }>();
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const answer = useRef("");
  const [shownAt] = useState(() => performance.now());
  const checkpoint = studyCardCheckpoint(studyCard);
  const initialCard = useRef(studyCard);
  const canRate = replica.writesAllowed && !replica.sync.needsReseed;
  useEffect(() => {
    let active = true;
    void prepare(initialCard.current).then(
      ({ front }) => {
        if (active) setFront({ html: front.html, css: front.css, hasTypeIn: front.hasTypeIn });
      },
      () => {
        if (active) setError("Could not render this Card offline.");
      },
    );
    return () => {
      active = false;
    };
  }, []);

  async function showAnswer(submitted = answer.current) {
    if (!front || reveal || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const prepared = await prepare(studyCard);
      const html = prepared.typeIn
        ? (await cardRuntime.grade(prepared, { submittedAnswer: submitted })).backHtml
        : prepared.back.html;
      const context = buildScheduleContextForCard(ratingContext(study), studyCard.card, Date.now());
      const previews = previewRatings(studyCard.card, context);
      setReveal({
        html,
        css: prepared.back.css,
        labels: new Map(
          ratings.map((rating) => [rating, formatRatingIntervalLabel(previews[rating])]),
        ),
      });
    } catch {
      setError("Could not reveal the answer. Try again.");
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  async function rate(rating: ReviewRating) {
    if (!reveal || !canRate || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(undefined);
    let saved = false;
    try {
      const result = await saveOfflineRating(replica.generation, {
        deckId,
        studyCardCheckpoint: checkpoint,
        reviewedAt: Date.now(),
        durationMs: Math.max(0, Math.round(performance.now() - shownAt)),
        rating,
        studyEarly,
      });
      if (result === "stale") {
        setError(
          "This Card or its queue changed. Check Sync Hub for related Pending Changes, or reveal the Card and try again.",
        );
        setReveal(undefined);
        onRefresh();
        return;
      }
      saved = true;
      onRefresh();
      if (navigator.onLine)
        void syncOfflineCollection(replica.snapshot.collection.userId, { afterCurrent: true });
    } catch {
      setError("Rating not saved on this device. Try again or check for room in Sync Hub.");
    } finally {
      if (!saved) {
        pending.current = false;
        setBusy(false);
      }
    }
  }

  return (
    <div className="space-y-4">
      {front ? (
        <CardStage
          cardKey={`${studyCard.card.id}:${studyCard.card.scheduling.reps}`}
          side={reveal ? "back" : "front"}
          frontHtml={front.html}
          css={front.css}
          backHtml={reveal?.html}
          backCss={reveal?.css}
          autoFocusTypeInput={front.hasTypeIn}
          onTypeInputChange={(value) => {
            answer.current = value;
          }}
          onTypeSubmit={(value) => void showAnswer(value)}
        />
      ) : !error ? (
        <p role="status">Rendering Card…</p>
      ) : null}
      {front && !reveal ? (
        <Button disabled={busy} onClick={() => void showAnswer()}>
          Show Answer
        </Button>
      ) : null}
      {reveal ? (
        <fieldset className="flex flex-wrap gap-2" aria-label="Rate Card">
          {ratings.map((rating) => (
            <Button key={rating} disabled={busy || !canRate} onClick={() => void rate(rating)}>
              {RATING_LABELS[rating]} · {reveal.labels.get(rating)}
            </Button>
          ))}
        </fieldset>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
    </div>
  );
}

export function OfflineStudy({
  replica,
  deckId,
}: {
  readonly replica: OfflineReplicaView;
  readonly deckId: string;
}) {
  const [studyEarly, setStudyEarly] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [undoBusy, setUndoBusy] = useState(false);
  const [undoMessage, setUndoMessage] = useState<string>();
  const undo = latestOfflineReview(replica.snapshot, replica.sync, deckId);

  async function undoReview(reviewId: string) {
    setUndoBusy(true);
    setUndoMessage(undefined);
    const notSaved = "Undo was not saved. Check Sync Hub and try again.";
    try {
      const result = await saveOfflineReviewUndo(replica.generation, deckId, reviewId);
      switch (result) {
        case "conflict":
          setUndoMessage(
            "Undo needs resolution in Sync Hub. Your current Scheduling State was kept.",
          );
          break;
        case "unavailable":
          setUndoMessage(notSaved);
          break;
        case "saved":
          if (navigator.onLine) {
            void syncOfflineCollection(replica.snapshot.collection.userId, { afterCurrent: true });
          }
          break;
        default: {
          const exhaustive: never = result;
          return exhaustive;
        }
      }
    } catch {
      setUndoMessage(notSaved);
    } finally {
      setUndoBusy(false);
    }
  }
  const study = useMemo(() => {
    // The tick refreshes time-based queues even when IndexedDB didn't change.
    return readOfflineStudy(replica, deckId, Math.max(now, Date.now()), studyEarly);
  }, [replica, deckId, now, studyEarly]);
  const waitingAt = study?.queue.nextWaitingLearningDueAt;
  const studyDay = study?.queue.studyDay;
  const collection = replica.snapshot.collection;
  useEffect(() => {
    if (!studyDay) return;
    const rollover = getStudyDayStartAt(addStudyDays(studyDay, 1), collection);
    const next = Math.min(rollover, waitingAt ?? Infinity);
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(1, next - Date.now()));
    return () => window.clearTimeout(timer);
  }, [collection, studyDay, waitingAt]);

  if (!replica.snapshot.studyUsage?.byCardId || !replica.writesAllowed) {
    return (
      <p>Reconnect and refresh your offline Collection in Sync Hub to study on this device.</p>
    );
  }
  if (!study) return <p>This Deck is not available offline.</p>;
  const { studyCard, queue } = study;
  return (
    <section aria-label="Offline Deck study" className="space-y-4">
      <p>
        {queue.counts.newCount} New · {queue.counts.learnCount} Learning · {queue.counts.dueCount}{" "}
        Due
      </p>
      {replica.sync.needsReseed ? (
        <p role="status">Refresh the offline Collection in Sync Hub before rating.</p>
      ) : null}
      {undo ? (
        <Button
          disabled={undoBusy || !canQueueReviewUndo(replica.sync)}
          onClick={() => void undoReview(undo.reviewId)}
        >
          Undo last Review
        </Button>
      ) : null}
      {undoMessage ? <p role="alert">{undoMessage}</p> : null}
      {studyCard ? (
        <OfflineCard
          key={studyCardCheckpoint(studyCard)}
          replica={replica}
          study={study}
          studyCard={studyCard}
          deckId={deckId}
          studyEarly={studyEarly}
          onRefresh={() => setNow(Date.now())}
        />
      ) : queue.waitingLearningCardIds.length ? (
        <>
          <p>Waiting for {queue.waitingLearningCardIds.length} learning Card(s).</p>
          <Button onClick={() => setStudyEarly(true)}>Study learning Cards early</Button>
        </>
      ) : (
        <p role="status">All caught up</p>
      )}
    </section>
  );
}
