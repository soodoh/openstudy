import { createFileRoute } from "@tanstack/react-router";
import {
  commandErrorResponse,
  jsonNoStore,
  readMediaUploadForm,
  requireAuthenticatedApiRequest,
  verifyOfflineSyncUser,
} from "../../../server/route-helpers";
import { mediaViewerOf } from "../../../server/runtime-registry";

/** Uploads one offline Media Asset Pending Change (`change` JSON) with its bytes (`file`). */
export const Route = createFileRoute("/api/collection/sync/media")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) return gate.response;
        const mismatch = verifyOfflineSyncUser(request, gate.session.user.id);
        if (mismatch) return mismatch;
        const upload = await readMediaUploadForm(request);
        if (!upload.ok) return upload.response;
        let change: unknown;
        try {
          const raw = upload.form.get("change");
          change = typeof raw === "string" ? JSON.parse(raw) : null;
        } catch {
          return jsonNoStore({ error: "Invalid offline Media Asset upload." }, 400);
        }
        const result = await gate.runtime.uploadOfflineMediaAsset(
          mediaViewerOf(gate.session),
          change,
          upload.file.stream(),
        );
        return result.ok
          ? jsonNoStore({ receipt: result.receipt, mediaAsset: result.data.mediaAsset }, 200)
          : commandErrorResponse(result);
      },
    },
  },
});
