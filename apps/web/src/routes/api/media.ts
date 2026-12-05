import { createFileRoute } from "@tanstack/react-router";
import {
  commandErrorResponse,
  jsonNoStore,
  requireAuthenticatedApiRequest,
} from "../../server/route-helpers";

function parseBooleanField(raw: FormDataEntryValue | null): boolean {
  if (typeof raw !== "string") {
    return false;
  }
  const normalized = raw.trim().toLowerCase();
  return normalized === "true" || normalized === "1" || normalized === "yes";
}

function parseBaseRevisionField(raw: FormDataEntryValue | null): number | null | undefined {
  if (typeof raw !== "string" || raw.trim().length === 0) {
    return undefined;
  }
  const parsed = Number(raw.trim());
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

export const Route = createFileRoute("/api/media")({
  server: {
    handlers: {
      POST: async ({ request }) => {
        const gate = await requireAuthenticatedApiRequest(request, { verifyOrigin: true });
        if (!gate.ok) {
          return gate.response;
        }

        const contentType = request.headers.get("content-type")?.toLowerCase() ?? "";
        if (!contentType.includes("multipart/form-data")) {
          return jsonNoStore(
            { error: "Media Asset uploads must use multipart/form-data with a file field." },
            415,
          );
        }

        let formData: FormData;
        try {
          formData = await request.formData();
        } catch {
          return jsonNoStore({ error: "Invalid multipart/form-data upload payload." }, 400);
        }

        const fileEntry = formData.get("file");
        if (!(fileEntry instanceof File)) {
          return jsonNoStore({ error: 'A "file" upload field is required.' }, 400);
        }

        const filenameOverride = formData.get("filename");
        const originalFilename =
          typeof filenameOverride === "string" && filenameOverride.trim().length > 0
            ? filenameOverride
            : fileEntry.name;

        const mimeOverride = formData.get("mimeType");
        const mimeType =
          typeof mimeOverride === "string" && mimeOverride.trim().length > 0
            ? mimeOverride
            : fileEntry.type;

        const idEntry = formData.get("id");
        const operationIdEntry = formData.get("operationId");

        const result = await gate.runtime.uploadMediaAsset(gate.session.user.id, {
          id: typeof idEntry === "string" && idEntry.trim().length > 0 ? idEntry : undefined,
          originalFilename,
          mimeType,
          bytes: fileEntry.stream(),
          isStaticTemplateAsset: parseBooleanField(formData.get("isStaticTemplateAsset")),
          operationId:
            typeof operationIdEntry === "string" && operationIdEntry.trim().length > 0
              ? operationIdEntry
              : undefined,
          baseRevision: parseBaseRevisionField(formData.get("baseRevision")),
        });

        if (!result.ok) {
          return commandErrorResponse(result);
        }

        return jsonNoStore(
          {
            mediaAsset: result.data.mediaAsset,
            uri: result.data.uri,
            url: result.data.url,
            expiresAt: result.data.expiresAt,
            receipt: result.receipt,
          },
          result.status,
        );
      },
    },
  },
});
