import { OFFLINE_SYNC_USER_HEADER } from "@openstudy/domain";
import { verifyOfflineSyncUser } from "../route-helpers";
import { customOp, mediaUploadForm, mutationOp, queryOp, reject } from "./operation";

function parseBooleanField(raw: FormDataEntryValue | null): boolean {
  if (typeof raw !== "string") return false;
  const normalized = raw.trim().toLowerCase();
  return normalized === "true" || normalized === "1" || normalized === "yes";
}

function parseBaseRevisionField(raw: FormDataEntryValue | null): number | undefined {
  if (typeof raw !== "string" || raw.trim().length === 0) return undefined;
  const parsed = Number(raw.trim());
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : undefined;
}

function nonBlank(raw: FormDataEntryValue | null): string | undefined {
  return typeof raw === "string" && raw.trim().length > 0 ? raw : undefined;
}

const SIGNED_MEDIA = "/api/media/$mediaAssetId";

/** Media Assets: upload, signing, deletion, and the signed (session-free) reads. */
export const MEDIA_OPERATIONS = [
  mutationOp({
    method: "POST",
    path: "/api/media",
    gate: "session",
    async parse({ request }) {
      const { form, file } = await mediaUploadForm(request);
      return {
        id: nonBlank(form.get("id")),
        originalFilename: nonBlank(form.get("filename")) ?? file.name,
        mimeType: nonBlank(form.get("mimeType")) ?? file.type,
        bytes: file.stream(),
        isStaticTemplateAsset: parseBooleanField(form.get("isStaticTemplateAsset")),
        operationId: nonBlank(form.get("operationId")),
        baseRevision: parseBaseRevisionField(form.get("baseRevision")),
      };
    },
    run: (caller, input) => caller.collection.uploadMediaAsset(input),
    body: (data) => ({
      mediaAsset: data.mediaAsset,
      uri: data.uri,
      url: data.url,
      expiresAt: data.expiresAt,
    }),
    status: "result",
  }),
  queryOp({
    method: "POST",
    path: "/api/media/sign",
    gate: "session",
    // An offline replica signs for its own User only; a page signs without the header.
    guard: (caller, request) =>
      request.headers.has(OFFLINE_SYNC_USER_HEADER)
        ? verifyOfflineSyncUser(request, caller.session.user.id)
        : null,
    async parse(request) {
      const body = await request.json();
      if (
        !Array.isArray(body.mediaAssetIds) ||
        !body.mediaAssetIds.every((id) => typeof id === "string")
      ) {
        reject(400, "mediaAssetIds must be an array of strings.");
      }
      return { mediaAssetIds: body.mediaAssetIds as string[] };
    },
    run: (caller, input) => caller.collection.signMediaAssets(input),
    key: null,
  }),
  // Signed reads authorize by the signature in the URL, not a session (see serveSignedMediaRequest).
  customOp({
    method: "GET",
    path: SIGNED_MEDIA,
    gate: "none",
    parse: (request) => ({
      id: request.param("mediaAssetId", { trim: true }),
      request: request.request,
    }),
    handle: (caller, input) => caller.runtime.serveSignedMediaRequest(input.id, input.request),
  }),
  customOp({
    method: "HEAD",
    path: SIGNED_MEDIA,
    gate: "none",
    parse: (request) => ({
      id: request.params.mediaAssetId?.trim() ?? "",
      request: request.request,
    }),
    handle: (caller, input) =>
      input.id
        ? caller.runtime.serveSignedMediaRequest(input.id, input.request)
        : new Response(null, { status: 400, headers: { "cache-control": "no-store" } }),
  }),
  customOp({
    method: "OPTIONS",
    path: SIGNED_MEDIA,
    gate: "none",
    parse: (request) => ({
      id: request.params.mediaAssetId?.trim() ?? "",
      request: request.request,
    }),
    handle: (caller, input) => caller.runtime.serveSignedMediaRequest(input.id, input.request),
  }),
  mutationOp({
    method: "DELETE",
    path: SIGNED_MEDIA,
    gate: "session",
    parse(request) {
      const { url } = request;
      const mediaAssetId = request.param("mediaAssetId", { trim: true });
      const baseRevision = url.searchParams.get("baseRevision")?.trim();
      return {
        mediaAssetId,
        operationId: url.searchParams.get("operationId")?.trim() || undefined,
        baseRevision: baseRevision && /^\d+$/.test(baseRevision) ? Number(baseRevision) : undefined,
      };
    },
    run: (caller, input) => caller.collection.deleteMediaAsset(input),
    body: (data) => ({ mediaAssetId: data.mediaAssetId }),
    status: "result",
  }),
] as const;
