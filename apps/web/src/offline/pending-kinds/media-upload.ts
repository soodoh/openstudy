import type { OFFLINE_MEDIA_UPLOAD_VERSION } from "@openstudy/domain";
import { never, unchanged } from "./shared";
import type { PendingEdit, PendingKind } from "./types";

/** V9: a Media Asset attached on this device, uploaded with its saved bytes. */
export const mediaUpload: PendingKind<PendingEdit<typeof OFFLINE_MEDIA_UPLOAD_VERSION>> = {
  label: (edit) => `Attach ${edit.command.payload.originalFilename}`,
  // It changes no projected rows; the bytes stay on the device until verification.
  projectsOnlyWhenClean: never,
  withDependencies: unchanged,
  unverifiedMessage:
    "The Instance cannot verify whether this file was uploaded or can be safely uploaded again. It remains on this device.",
  verifiedRecord: ({ edit }) => ({ mediaUpload: edit.command.payload }),
  route: "media",
};
