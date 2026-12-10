import { useCallback, useEffect, useRef, useState } from "react";

export interface AdvisoryDuplicateResult {
  readonly isDuplicate: boolean;
  readonly matchingCount: number;
}

export type AdvisoryDuplicateChecker = (
  noteTypeId: string,
  sortFieldValue: string,
  excludeNoteId?: string,
) => Promise<AdvisoryDuplicateResult> | AdvisoryDuplicateResult;

const NO_DUPLICATE: AdvisoryDuplicateResult = { isDuplicate: false, matchingCount: 0 };
const DEBOUNCE_MS = 120;

export interface UseAdvisoryDuplicateCheckOptions {
  readonly onCheckDuplicate: AdvisoryDuplicateChecker | undefined;
  readonly noteTypeId: string | undefined;
  readonly sortFieldValue: string;
  /** The Note being edited; excluded from the check. */
  readonly editedNoteId: string | undefined;
}

export interface AdvisoryDuplicateCheck {
  readonly duplicateInfo: AdvisoryDuplicateResult;
  /**
   * Call when a submit starts. Cancels a pending check and discards the result of one in flight,
   * because either may have seen the Note being submitted. Checks stay off until `endSubmit`.
   */
  readonly beginSubmit: () => void;
  /**
   * Call when a submit settles. Pass `noteKeptInForm: true` when the Note stays in the form
   * (edit, failure, orphan confirmation) to re-evaluate the current values.
   */
  readonly endSubmit: (options: { readonly noteKeptInForm: boolean }) => void;
  /** Check a kept (sticky) sort field value straight away, e.g. after a successful create. */
  readonly checkNow: (noteTypeId: string, sortFieldValue: string) => void;
}

/**
 * Advisory, non-blocking duplicate check on the sort field, debounced by 120 ms.
 */
export function useAdvisoryDuplicateCheck({
  onCheckDuplicate,
  noteTypeId,
  sortFieldValue,
  editedNoteId,
}: UseAdvisoryDuplicateCheckOptions): AdvisoryDuplicateCheck {
  const [duplicateInfo, setDuplicateInfo] = useState<AdvisoryDuplicateResult>(NO_DUPLICATE);
  const [recheckNonce, setRecheckNonce] = useState(0);
  // Bumped by every started check and by `beginSubmit`; a result applies only if still current.
  const epochRef = useRef(0);
  const timerRef = useRef<number | null>(null);
  const submitInFlightRef = useRef(false);
  const onCheckDuplicateRef = useRef(onCheckDuplicate);
  onCheckDuplicateRef.current = onCheckDuplicate;

  // biome-ignore lint/correctness/useExhaustiveDependencies: recheckNonce re-runs the check after a submit that left the Note in the form
  useEffect(() => {
    if (!onCheckDuplicate || !noteTypeId) {
      setDuplicateInfo(NO_DUPLICATE);
      return;
    }
    if (sortFieldValue.trim().length === 0) {
      setDuplicateInfo(NO_DUPLICATE);
      return;
    }
    // While a submit is in flight a new check could see the Note being added (a host re-render
    // gives `onCheckDuplicate` a new identity and re-runs this effect). `endSubmit` re-evaluates.
    if (submitInFlightRef.current) {
      return;
    }

    const epoch = ++epochRef.current;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void Promise.resolve(onCheckDuplicate(noteTypeId, sortFieldValue, editedNoteId))
        .then((res) => {
          if (!cancelled && epochRef.current === epoch) {
            setDuplicateInfo(res);
          }
        })
        .catch(() => {
          if (!cancelled && epochRef.current === epoch) {
            setDuplicateInfo(NO_DUPLICATE);
          }
        });
    }, DEBOUNCE_MS);
    timerRef.current = timer;

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [onCheckDuplicate, noteTypeId, sortFieldValue, editedNoteId, recheckNonce]);

  const beginSubmit = useCallback(() => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    epochRef.current += 1;
    submitInFlightRef.current = true;
  }, []);

  const endSubmit = useCallback((options: { readonly noteKeptInForm: boolean }) => {
    submitInFlightRef.current = false;
    if (options.noteKeptInForm) {
      setRecheckNonce((nonce) => nonce + 1);
    }
  }, []);

  const checkNow = useCallback((checkNoteTypeId: string, value: string) => {
    const check = onCheckDuplicateRef.current;
    if (!check) {
      return;
    }
    const epoch = ++epochRef.current;
    void Promise.resolve(check(checkNoteTypeId, value))
      .then((res) => {
        if (epochRef.current === epoch) {
          setDuplicateInfo(res);
        }
      })
      .catch(() => {
        if (epochRef.current === epoch) {
          setDuplicateInfo(NO_DUPLICATE);
        }
      });
  }, []);

  return { duplicateInfo, beginSubmit, endSubmit, checkNow };
}
