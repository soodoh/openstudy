import type { ExamDeadline, StudyDay } from "@openstudy/domain";
import { type FormEvent, useEffect, useRef, useState } from "react";
import { Button } from "./button";
import { CalendarIcon, XIcon } from "./icons";

export interface ExamDeadlineInheritedInfo {
  readonly examDeadline: ExamDeadline;
  readonly sourceDeckId: string;
  readonly sourceDeckPath: string;
}

export interface ExamDeadlineDialogTarget {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly ownExamDeadline: ExamDeadline | null;
  readonly inheritedExamDeadline: ExamDeadlineInheritedInfo | null;
}

export interface ExamDeadlineDialogProps {
  readonly open: boolean;
  readonly deck: ExamDeadlineDialogTarget | null;
  readonly currentStudyDay: StudyDay;
  readonly onClose: () => void;
  readonly onSave: (input: {
    readonly deckId: string;
    readonly examDeadline: ExamDeadline | null;
  }) => Promise<void> | void;
}

const STUDY_DAY_PATTERN = /^\d{4}-\d{2}-\d{2}$/;

function deriveInitialValues(deck: ExamDeadlineDialogTarget | null): {
  readonly targetDate: string;
  readonly leadTimeDays: string;
} {
  if (!deck) {
    return { targetDate: "", leadTimeDays: "1" };
  }
  const source = deck.ownExamDeadline ?? deck.inheritedExamDeadline?.examDeadline ?? null;
  if (!source) {
    return { targetDate: "", leadTimeDays: "1" };
  }
  return {
    targetDate: source.targetDate,
    leadTimeDays: String(source.leadTimeDays),
  };
}

export function ExamDeadlineDialog({
  open,
  deck,
  currentStudyDay,
  onClose,
  onSave,
}: ExamDeadlineDialogProps) {
  const initial = deriveInitialValues(deck);
  const [targetDate, setTargetDate] = useState(initial.targetDate);
  const [leadTimeDaysInput, setLeadTimeDaysInput] = useState(initial.leadTimeDays);
  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const deckId = deck?.id ?? null;
  const latestDeckRef = useRef<ExamDeadlineDialogTarget | null>(deck);
  latestDeckRef.current = deck;

  useEffect(() => {
    const target = latestDeckRef.current;
    if (!open || !deckId || !target) {
      return;
    }
    const next = deriveInitialValues(target);
    setTargetDate(next.targetDate);
    setLeadTimeDaysInput(next.leadTimeDays);
    setErrorMessage(null);
  }, [open, deckId]);

  useEffect(() => {
    if (!open) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !submitting) {
        onClose();
      }
    };
    document.addEventListener("keydown", handleKeyDown);
    return () => document.removeEventListener("keydown", handleKeyDown);
  }, [open, submitting, onClose]);

  if (!open || !deck) {
    return null;
  }

  const hasOwn = deck.ownExamDeadline !== null;
  const inherited = deck.inheritedExamDeadline;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!deck) {
      return;
    }
    setErrorMessage(null);

    const trimmedDate = targetDate.trim();
    if (!STUDY_DAY_PATTERN.test(trimmedDate)) {
      setErrorMessage("Target date must be a valid YYYY-MM-DD date.");
      return;
    }
    if (trimmedDate <= currentStudyDay) {
      setErrorMessage(`Target date must be after today (${currentStudyDay}).`);
      return;
    }

    const parsedLead = Number(leadTimeDaysInput.trim());
    if (leadTimeDaysInput.trim().length === 0 || !Number.isInteger(parsedLead) || parsedLead < 0) {
      setErrorMessage("Lead-time margin must be a non-negative whole number of days.");
      return;
    }

    setSubmitting(true);
    try {
      await onSave({
        deckId: deck.id,
        examDeadline: {
          targetDate: trimmedDate,
          leadTimeDays: parsedLead,
        },
      });
      onClose();
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not save Exam Deadline.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleClear() {
    if (!deck) {
      return;
    }
    setErrorMessage(null);
    setSubmitting(true);
    try {
      await onSave({
        deckId: deck.id,
        examDeadline: null,
      });
      onClose();
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not remove Exam Deadline.");
    } finally {
      setSubmitting(false);
    }
  }

  const submitLabel = hasOwn
    ? "Save Exam Deadline"
    : inherited
      ? "Override for this subdeck"
      : "Set Exam Deadline";

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close Exam Deadline dialog backdrop"
        onClick={() => {
          if (!submitting) onClose();
        }}
        className="fixed inset-0 bg-black/50"
      />
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="exam-deadline-dialog-title"
        className="relative z-10 flex max-h-[90vh] w-full max-w-lg flex-col rounded-xl border border-border bg-card text-card-foreground shadow-xl"
      >
        <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-4">
          <div className="flex min-w-0 items-center gap-2.5">
            <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
              <CalendarIcon className="h-4 w-4" />
            </span>
            <div className="min-w-0">
              <h2 id="exam-deadline-dialog-title" className="truncate text-lg font-semibold">
                Exam Deadline
              </h2>
              <p className="truncate font-mono text-xs text-muted-foreground">{deck.path}</p>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close dialog"
            disabled={submitting}
            onClick={onClose}
            className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <XIcon className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex-1 space-y-4 overflow-y-auto px-5 py-4">
          {/* Inheritance / Override status banner */}
          <div
            data-testid="exam-deadline-inheritance-banner"
            className="rounded-lg border border-border bg-muted/40 px-3.5 py-2.5 text-xs text-muted-foreground"
          >
            {hasOwn && inherited ? (
              <p>
                <span className="font-semibold text-foreground">Overriding ancestor deadline:</span>{" "}
                this subdeck overrides{" "}
                <span className="font-mono text-foreground">{inherited.sourceDeckPath}</span> (
                {inherited.examDeadline.targetDate}, {inherited.examDeadline.leadTimeDays}d margin).
                Removing this override reverts to the inherited deadline.
              </p>
            ) : !hasOwn && inherited ? (
              <p>
                <span className="font-semibold text-foreground">Inherited Exam Deadline:</span>{" "}
                currently inheriting{" "}
                <span className="font-mono text-foreground">
                  {inherited.examDeadline.targetDate}
                </span>{" "}
                ({inherited.examDeadline.leadTimeDays}d margin) from{" "}
                <span className="font-mono text-foreground">{inherited.sourceDeckPath}</span>. Save
                below to set an explicit override for this subdeck.
              </p>
            ) : hasOwn ? (
              <p>
                <span className="font-semibold text-foreground">Deck Exam Deadline active:</span>{" "}
                applies to this Deck and cascades to descendant subdecks unless overridden.
              </p>
            ) : (
              <p>
                Attach a target exam date and lead-time margin. Active Exam Deadlines cap review
                intervals before the margin date, strictly override weekday Easy Days, and silently
                deactivate once exam day arrives without altering FSRS memory parameters.
              </p>
            )}
          </div>

          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label
                htmlFor="exam-deadline-target-date"
                className="block text-sm font-medium text-foreground"
              >
                Target date
              </label>
              <input
                id="exam-deadline-target-date"
                type="date"
                required
                disabled={submitting}
                value={targetDate}
                onChange={(event) => setTargetDate(event.target.value)}
                className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="exam-deadline-lead-time"
                className="block text-sm font-medium text-foreground"
              >
                Lead-time margin (days)
              </label>
              <input
                id="exam-deadline-lead-time"
                type="number"
                min={0}
                step={1}
                required
                disabled={submitting}
                value={leadTimeDaysInput}
                onChange={(event) => setLeadTimeDaysInput(event.target.value)}
                className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
            </div>
          </div>

          <p className="text-xs text-muted-foreground">
            Current Study Day: <span className="font-mono">{currentStudyDay}</span>. Existing daily
            limit and desired retention overrides on this Deck are preserved.
          </p>

          {errorMessage ? (
            <div
              role="alert"
              data-testid="exam-deadline-dialog-error"
              className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm text-destructive"
            >
              {errorMessage}
            </div>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
            <div>
              {hasOwn ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={submitting}
                  onClick={() => void handleClear()}
                  className="min-h-11 text-destructive hover:text-destructive"
                >
                  {inherited ? "Revert to inherited" : "Remove Exam Deadline"}
                </Button>
              ) : null}
            </div>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={submitting}
                onClick={onClose}
                className="min-h-11"
              >
                Cancel
              </Button>
              <Button type="submit" disabled={submitting} className="min-h-11">
                {submitting ? "Saving..." : submitLabel}
              </Button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
