import { createFileRoute } from "@tanstack/react-router";
import {
  commandErrorResponse,
  jsonNoStore,
  requireAuthenticatedApiRequest,
  verifyOfflineSyncUser,
} from "../../../server/route-helpers";

/** Uploads one offline Media Asset Pending Change (`change` JSON) with its bytes (`file`). */
export const Route = createFileRoute("/api/collection/sync/media")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) return gate.response;
        const mismatch = verifyOfflineSyncUser(request, gate.session.user.id);
        if (mismatch) return mismatch;
        if (!request.headers.get("content-type")?.toLowerCase().includes("multipart/form-data")) {
          return jsonNoStore({ error: "Offline Media Asset uploads must use multipart." }, 415);
        }
        let change: unknown;
        let file: FormDataEntryValue | null;
        try {
          const form = await request.formData();
          const raw = form.get("change");
          change = typeof raw === "string" ? JSON.parse(raw) : null;
          file = form.get("file");
        } catch {
          return jsonNoStore({ error: "Invalid offline Media Asset upload." }, 400);
        }
        if (!(file instanceof File)) {
          return jsonNoStore({ error: 'A "file" upload field is required.' }, 400);
        }
        const result = await gate.runtime.uploadOfflineMediaAsset(
          gate.session.user.id,
          change,
          file.stream(),
        );
        return result.ok
          ? jsonNoStore({ receipt: result.receipt, mediaAsset: result.data.mediaAsset }, 200)
          : commandErrorResponse(result);
      },
    },
  },
});
