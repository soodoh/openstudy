import type { ReviewRating } from "@openstudy/domain";
import { readLastActiveStudyTargetFromCookieHeader } from "../../lib/last-active-study";
import type {
  StudyCardActionKind,
  StudyUndoActionPayload,
  StudyUndoEntry,
} from "../runtime-registry";
import { mutationOp, queryOp, readOperation, reject } from "./operation";

const VALID_ACTIONS = new Set<StudyCardActionKind>([
  "bury_card",
  "bury_note",
  "suspend_card",
  "suspend_note",
  "set_due_date",
  "reset_card",
  "trash_note",
]);

function isValidAction(value: unknown): value is StudyCardActionKind {
  return typeof value === "string" && VALID_ACTIONS.has(value as StudyCardActionKind);
}

function isValidRating(value: unknown): value is ReviewRating {
  return value === 1 || value === 2 || value === 3 || value === 4;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === "string" && value.length > 0;
}

function isCardIdList(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0 && value.every(isNonEmptyString);
}

const UNDO_ACTION_GUARDS: Readonly<
  Record<StudyUndoActionPayload["kind"], (action: Record<string, unknown>) => boolean>
> = {
  review: (action) => isNonEmptyString(action.reviewId),
  note_restore: (action) => isNonEmptyString(action.noteId),
  unbury: (action) => isCardIdList(action.cardIds),
  unsuspend: (action) => isCardIdList(action.cardIds),
};

function isStudyUndoEntry(value: unknown): value is StudyUndoEntry {
  if (!value || typeof value !== "object") return false;
  const obj = value as Record<string, unknown>;
  if (
    typeof obj.id !== "string" ||
    typeof obj.label !== "string" ||
    typeof obj.cardId !== "string" ||
    !obj.action ||
    typeof obj.action !== "object"
  ) {
    return false;
  }
  const action = obj.action as Record<string, unknown>;
  return (
    typeof action.kind === "string" &&
    Object.hasOwn(UNDO_ACTION_GUARDS, action.kind) &&
    UNDO_ACTION_GUARDS[action.kind as StudyUndoActionPayload["kind"]](action)
  );
}

function trimmedId(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

/** The study target: a trimmed `deckId` or `filteredDeckId`, or a thrown 400. */
function studyTarget(body: Record<string, unknown>) {
  const deckId = trimmedId(body.deckId);
  const filteredDeckId = trimmedId(body.filteredDeckId);
  if (!deckId && !filteredDeckId) reject(400, "deckId or filteredDeckId is required.");
  return { deckId, filteredDeckId };
}

function cardId(body: Record<string, unknown>): string {
  if (typeof body.cardId !== "string" || body.cardId.trim().length === 0) {
    reject(400, "cardId is required.");
  }
  return body.cardId.trim();
}

function setDueDate(raw: unknown) {
  const value = raw as
    | { minOffsetDays?: unknown; maxOffsetDays?: unknown; updateInterval?: unknown }
    | undefined;
  if (
    !value ||
    typeof value !== "object" ||
    typeof value.minOffsetDays !== "number" ||
    typeof value.maxOffsetDays !== "number" ||
    !Number.isInteger(value.minOffsetDays) ||
    !Number.isInteger(value.maxOffsetDays) ||
    value.minOffsetDays < 0 ||
    value.maxOffsetDays < value.minOffsetDays
  ) {
    return reject(
      400,
      "setDueDate requires valid non-negative integers minOffsetDays <= maxOffsetDays.",
    );
  }
  return {
    minOffsetDays: value.minOffsetDays,
    maxOffsetDays: value.maxOffsetDays,
    updateInterval: value.updateInterval === true,
  };
}

/** Study: the session, Card info, reveal, rate, Card actions, and undo. */
export const STUDY_OPERATIONS = [
  queryOp({
    method: "GET",
    path: "/api/study/session",
    gate: "session",
    parse({ url, request }, caller) {
      const param = (name: string) => url.searchParams.get(name)?.trim() || undefined;
      const lastDeckId = param("lastDeckId");
      const lastFilteredDeckId = param("lastFilteredDeckId");
      const studyEarly = url.searchParams.get("studyEarly");
      return {
        deckId: param("deckId"),
        filteredDeckId: param("filteredDeckId"),
        lastActiveTarget: lastFilteredDeckId
          ? ({ kind: "filtered_deck", filteredDeckId: lastFilteredDeckId } as const)
          : lastDeckId
            ? ({ kind: "deck", deckId: lastDeckId } as const)
            : readLastActiveStudyTargetFromCookieHeader(
                request.headers.get("cookie"),
                caller.session.user.id,
              ),
        studyEarly: studyEarly === "1" || studyEarly === "true",
        preferredCardId: param("cardId"),
        admittedCardId: param("admittedCardId"),
      };
    },
    run: (caller, input) => caller.collection.getStudySession(input),
    key: "session",
  }),
  queryOp({
    method: "GET",
    path: "/api/study/cards/$cardId/info",
    gate: "session",
    parse: (request) => request.param("cardId", { trim: true }),
    run: (caller, id) => caller.collection.getStudyCardInfo(id),
    key: "cardInfo",
  }),
  queryOp({
    method: "POST",
    path: "/api/study/reveal",
    gate: "session",
    async parse(request) {
      const body = await request.json();
      const target = studyTarget(body);
      const id = cardId(body);
      if (body.submittedAnswer !== undefined && typeof body.submittedAnswer !== "string") {
        reject(400, "submittedAnswer must be a string.");
      }
      return {
        ...target,
        cardId: id,
        seed: typeof body.seed === "string" ? body.seed : undefined,
        submittedAnswer:
          typeof body.submittedAnswer === "string" ? body.submittedAnswer : undefined,
        refreshOnly: body.refreshOnly === true,
        existingAttemptId:
          typeof body.existingAttemptId === "string" ? body.existingAttemptId : null,
        operationId: typeof body.operationId === "string" ? body.operationId : undefined,
      };
    },
    run: (caller, input) => caller.collection.revealStudyCard(input),
    key: "reveal",
  }),
  mutationOp({
    method: "POST",
    path: "/api/study/rate",
    gate: "session",
    async parse(request) {
      const body = await request.json();
      const target = studyTarget(body);
      const id = cardId(body);
      if (!isValidRating(body.rating)) reject(400, "rating must be 1, 2, 3, or 4.");
      if (typeof body.durationMs !== "number" || !Number.isFinite(body.durationMs)) {
        reject(400, "durationMs must be a finite number.");
      }
      if (
        body.attemptId !== undefined &&
        body.attemptId !== null &&
        typeof body.attemptId !== "string"
      ) {
        reject(400, "attemptId must be a string or null.");
      }
      return {
        ...target,
        cardId: id,
        rating: body.rating,
        durationMs: body.durationMs,
        attemptId: typeof body.attemptId === "string" ? body.attemptId : null,
        studyEarly: body.studyEarly === true,
        ...readOperation(body),
      };
    },
    run: (caller, input) => caller.collection.rateStudyCard(input),
    body: (data) => ({ rate: data }),
    status: "result",
  }),
  mutationOp({
    method: "POST",
    path: "/api/study/action",
    gate: "session",
    async parse(request) {
      const body = await request.json();
      const target = studyTarget(body);
      const id = cardId(body);
      const action = body.action;
      if (!isValidAction(action)) {
        return reject(
          400,
          "action must be bury_card, bury_note, suspend_card, suspend_note, set_due_date, reset_card, or trash_note.",
        );
      }
      const reset = body.resetCard as { restoreNewPosition?: unknown; resetCounts?: unknown };
      return {
        ...target,
        cardId: id,
        action,
        ...(action === "set_due_date" ? { setDueDate: setDueDate(body.setDueDate) } : {}),
        ...(action === "reset_card"
          ? {
              resetCard: {
                restoreNewPosition: reset?.restoreNewPosition !== false,
                resetCounts: reset?.resetCounts === true,
              },
            }
          : {}),
        studyEarly: body.studyEarly === true,
        ...readOperation(body),
      };
    },
    run: (caller, input) => caller.collection.applyStudyCardAction(input),
    body: (data) => ({ result: data }),
    status: "result",
  }),
  mutationOp({
    method: "POST",
    path: "/api/study/undo",
    gate: "session",
    async parse(request) {
      const body = await request.json();
      const target = studyTarget(body);
      if (!isStudyUndoEntry(body.entry)) reject(400, "Valid undo entry is required.");
      return {
        ...target,
        entry: body.entry,
        studyEarly: body.studyEarly === true,
        ...readOperation(body),
      };
    },
    run: (caller, input) => caller.collection.undoStudyAction(input),
    body: (data) => ({ undo: data }),
    status: "result",
  }),
] as const;
