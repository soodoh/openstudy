import { conflict } from "./shared";
import type { UploadOutcome, UploadRejection } from "./types";

/** A rating or Undo the Instance could not replay is kept for Sync Hub. */
export function reviewRejection({
  code,
  error,
  currentRevision,
}: UploadRejection): UploadOutcome | undefined {
  if (
    (code === "OFFLINE_REVIEW_CONFLICT" || code === "ENTITY_ALREADY_EXISTS") &&
    currentRevision !== undefined
  )
    return conflict(
      code === "ENTITY_ALREADY_EXISTS"
        ? "A Review with this ID already exists, but the Instance could not verify its receipt."
        : (error ?? "The Instance could not replay this Review change."),
      currentRevision,
    );
  return undefined;
}
