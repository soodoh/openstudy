import { type AudioCue, cardRuntime } from "@openstudy/card-runtime";
import { RATING_LABELS, type ReviewRating } from "@openstudy/domain";
import {
  addStudyDays,
  buildScheduleContextForCard,
  getStudyDayStartAt,
  previewRatings,
} from "@openstudy/scheduler";
import { AudioPlayerDock, type AudioPlayerDockHandle, Button, CardStage } from "@openstudy/ui";
import { useEffect, useMemo, useRef, useState } from "react";
import { formatRatingIntervalLabel } from "../lib/study-interval";
import { enqueuePendingChanges } from "./browser-pending-queue";
import { loadOfflineCardMedia, markUnavailableAudio, type OfflineCardMedia } from "./card-media";
import type { StaleReason } from "./pending-dependencies";
import { planRating, planReviewUndo } from "./pending-plans";
import { unavailableMessage } from "./pending-queue";
import type { OfflineReplicaView } from "./replica";
import { canQueueReviewUndo, latestOfflineReview } from "./review-undo";
import {
  type OfflineStudyCard,
  ratingContext,
  readOfflineStudy,
  studyCardCheckpoint,
} from "./study-state";

const ratings: readonly ReviewRating[] = [1, 2, 3, 4];

const RATING_NOT_SAVED = "Rating not saved on this device. Try again or check Sync Hub.";

/** What a stale rating says when the User can act on the cause. */
const STALE_REASON_MESSAGES = {
  "unsupported-pending-change":
    "A Pending Change from a newer version of OpenStudy is blocking study on this device. Reload to update, or discard it in Sync Hub.",
} satisfies Record<StaleReason, string>;

function prepare(
  { card, note, noteType, deckContext }: OfflineStudyCard,
  mediaMimeTypes: Readonly<Record<string, string>>,
) {
  return cardRuntime.prepare({
    note,
    noteType,
    deckContext,
    generationKey: card.generationKey,
    seed: `${card.id}:${card.scheduling.reps}`,
    mediaMimeTypes,
  });
}

interface FrontFace {
  readonly html: string;
  readonly css: string;
  readonly hasTypeIn: boolean;
  readonly audio: readonly AudioCue[];
  readonly media: OfflineCardMedia;
}

function OfflineCard({
  replica,
  study,
  studyCard,
  deckId,
  studyEarly,
  sessionSkippedCardIds,
  onRefresh,
  onSkip,
}: {
  readonly replica: OfflineReplicaView;
  readonly study: NonNullable<ReturnType<typeof readOfflineStudy>>;
  readonly studyCard: OfflineStudyCard;
  readonly deckId: string;
  readonly studyEarly: boolean;
  readonly sessionSkippedCardIds: ReadonlySet<string>;
  readonly onRefresh: () => void;
  readonly onSkip: () => void;
}) {
  const [front, setFront] = useState<FrontFace>();
  const [reveal, setReveal] = useState<{
    html: string;
    css: string;
    audio: readonly AudioCue[];
    labels: ReadonlyMap<ReviewRating, string>;
  }>();
  const audioDock = useRef<AudioPlayerDockHandle | null>(null);
  const [error, setError] = useState<string>();
  const [busy, setBusy] = useState(false);
  const pending = useRef(false);
  const answer = useRef("");
  const [shownAt] = useState(() => performance.now());
  const checkpoint = studyCardCheckpoint(studyCard);
  const initialCard = useRef(studyCard);
  const owner = useRef({ generation: replica.generation, grant: replica.grant });
  // Video `[sound:]` Media Assets render inline in the iframe; audio stays host-owned.
  const [mediaMimeTypes] = useState(() =>
    Object.fromEntries(study.snapshot.mediaAssets.map(({ id, mimeType }) => [id, mimeType])),
  );
  const initialMimeTypes = useRef(mediaMimeTypes);
  const canRate = replica.writesAllowed && !replica.sync.needsReseed;
  useEffect(() => {
    let active = true;
    let loaded: OfflineCardMedia | undefined;
    void (async () => {
      const prepared = await prepare(initialCard.current, initialMimeTypes.current);
      const media = await loadOfflineCardMedia(owner.current, prepared);
      if (!active) return media.release();
      loaded = media;
      const { html, css, hasTypeIn, audio } = prepared.front;
      setFront({ html: markUnavailableAudio(html, audio, media), css, hasTypeIn, audio, media });
    })().catch(() => {
      if (active) setError("Could not render this Card offline.");
    });
    return () => {
      active = false;
      loaded?.release();
    };
  }, []);

  async function showAnswer(submitted = answer.current) {
    if (!front || reveal || pending.current) return;
    pending.current = true;
    setBusy(true);
    setError(undefined);
    try {
      const prepared = await prepare(studyCard, mediaMimeTypes);
      const html = prepared.typeIn
        ? (await cardRuntime.grade(prepared, { submittedAnswer: submitted })).backHtml
        : prepared.back.html;
      const context = buildScheduleContextForCard(ratingContext(study), studyCard.card, Date.now());
      const previews = previewRatings(studyCard.card, context);
      setReveal({
        html: markUnavailableAudio(html, prepared.back.audio, front.media),
        css: prepared.back.css,
        audio: prepared.back.audio,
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
    audioDock.current?.stop();
    try {
      const result = await enqueuePendingChanges(
        { generation: replica.generation },
        planRating({
          deckId,
          studyCardCheckpoint: checkpoint,
          reviewedAt: Date.now(),
          durationMs: Math.max(0, Math.round(performance.now() - shownAt)),
          rating,
          studyEarly,
          sessionSkippedCardIds,
        }),
      );
      if (result.status === "stale") {
        setError(
          result.reason
            ? STALE_REASON_MESSAGES[result.reason]
            : "This Card or its queue changed. Check Sync Hub for related Pending Changes, or reveal the Card and try again.",
        );
        setReveal(undefined);
        onRefresh();
        return;
      }
      if (result.status !== "saved") {
        setError(unavailableMessage(result) ?? RATING_NOT_SAVED);
        return;
      }
      saved = true;
      onRefresh();
    } catch {
      setError(RATING_NOT_SAVED);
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
          mediaBlobs={front.media.blobs}
          onPlayAudio={({ index }) => audioDock.current?.playIndex(index)}
          autoFocusTypeInput={front.hasTypeIn}
          onTypeInputChange={(value) => {
            answer.current = value;
          }}
          onTypeSubmit={(value) => void showAnswer(value)}
        />
      ) : !error ? (
        <p role="status">Rendering Card…</p>
      ) : null}
      {front && (reveal ? reveal.audio : front.audio).length ? (
        <AudioPlayerDock
          ref={audioDock}
          cues={reveal ? reveal.audio : front.audio}
          faceKey={`${studyCard.card.id}:${studyCard.card.scheduling.reps}:${reveal ? "back" : "front"}`}
          mediaUrls={front.media.audioUrls}
        />
      ) : null}
      {front?.media.missing.length ? (
        <div role="status" className="flex flex-wrap items-center gap-2">
          <p>Some media for this Card isn't downloaded on this device.</p>
          <Button
            variant="outline"
            disabled={busy}
            onClick={() => {
              audioDock.current?.stop();
              onSkip();
            }}
          >
            Skip
          </Button>
        </div>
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
  onSessionActiveChange,
}: {
  readonly replica: OfflineReplicaView;
  readonly deckId: string;
  readonly onSessionActiveChange?: (active: boolean) => void;
}) {
  const [studyEarly, setStudyEarly] = useState(false);
  const [now, setNow] = useState(Date.now);
  const [undoBusy, setUndoBusy] = useState(false);
  const [undoMessage, setUndoMessage] = useState<string>();
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(() => new Set());
  const undo = latestOfflineReview(replica.snapshot, replica.sync, deckId);

  async function undoReview(reviewId: string) {
    setUndoBusy(true);
    setUndoMessage(undefined);
    const notSaved = "Undo was not saved. Check Sync Hub and try again.";
    try {
      const saved = await enqueuePendingChanges(
        { generation: replica.generation },
        planReviewUndo(deckId, reviewId),
      );
      if (saved.status !== "saved") {
        setUndoMessage(unavailableMessage(saved) ?? notSaved);
      } else if (saved.result === "conflict") {
        setUndoMessage(
          "Undo needs resolution in Sync Hub. Your current Scheduling State was kept.",
        );
      }
    } catch {
      setUndoMessage(notSaved);
    } finally {
      setUndoBusy(false);
    }
  }
  const study = useMemo(() => {
    // The tick refreshes time-based queues even when IndexedDB didn't change.
    return readOfflineStudy(replica, deckId, Math.max(now, Date.now()), studyEarly, skipped);
  }, [replica, deckId, now, studyEarly, skipped]);
  const waitingAt = study?.queue.nextWaitingLearningDueAt;
  const studyDay = study?.queue.studyDay;
  const collection = study?.snapshot.collection ?? replica.snapshot.collection;
  const sessionActive = Boolean(
    replica.snapshot.studyUsage?.byCardId &&
      replica.writesAllowed &&
      study &&
      (study.studyCard || study.queue.waitingLearningCardIds.length > 0),
  );
  useEffect(() => {
    onSessionActiveChange?.(sessionActive);
    return () => {
      onSessionActiveChange?.(false);
    };
  }, [onSessionActiveChange, sessionActive]);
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
      {skipped.size ? (
        <p role="status">
          Skipped {skipped.size} Card{skipped.size === 1 ? "" : "s"} with media that isn't on this
          device. Skipped Cards return when you reopen this Deck.
        </p>
      ) : null}
      {studyCard ? (
        <OfflineCard
          key={studyCardCheckpoint(studyCard)}
          replica={replica}
          study={study}
          studyCard={studyCard}
          deckId={deckId}
          studyEarly={studyEarly}
          sessionSkippedCardIds={skipped}
          onRefresh={() => setNow(Date.now())}
          onSkip={() => setSkipped((current) => new Set(current).add(studyCard.card.id))}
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
