import type { AudioCue, PreparedCard } from "@openstudy/card-runtime";
import { MISSING_MEDIA_PLACEHOLDER_HTML } from "@openstudy/ui";
import { accessOfflineDownloadedMedia, type OfflineReplicaOwner } from "./replica";

/** Downloaded Media Asset bytes for one Card in Offline Study (ADR-0010). */
export interface OfflineCardMedia {
  /** Transferred to the opaque iframe, which mints and revokes its own `blob:` URLs. */
  readonly blobs: Readonly<Record<string, Blob>>;
  /** Host-owned `blob:` URLs for `[sound:]` cues; audio playback never enters the iframe. */
  readonly audioUrls: Readonly<Record<string, string>>;
  /** Media Assets the Card references that are not downloaded on this device. */
  readonly missing: readonly string[];
  /** Revokes the host audio URLs. */
  release(): void;
}

function soundAssetIds(prepared: PreparedCard): Set<string> {
  const ids = new Set<string>();
  for (const cue of [...prepared.front.audio, ...prepared.back.audio]) {
    if (cue.kind === "sound" && cue.mediaAssetId) ids.add(cue.mediaAssetId);
  }
  return ids;
}

export async function loadOfflineCardMedia(
  owner: OfflineReplicaOwner,
  prepared: PreparedCard,
): Promise<OfflineCardMedia> {
  const ids = prepared.mediaAssetIds;
  const copies = ids.length
    ? ((await accessOfflineDownloadedMedia(owner, "readonly", (store) => store.readCopies(ids))) ??
      new Map<string, Blob>())
    : new Map<string, Blob>();
  const audioUrls: Record<string, string> = {};
  for (const id of soundAssetIds(prepared)) {
    const blob = copies.get(id);
    if (blob) audioUrls[id] = URL.createObjectURL(blob);
  }
  return {
    blobs: Object.fromEntries(copies),
    audioUrls,
    missing: ids.filter((id) => !copies.has(id)),
    release() {
      for (const url of Object.values(audioUrls)) URL.revokeObjectURL(url);
    },
  };
}

/** Replaces replay buttons for `[sound:]` cues whose Media Asset is missing with the placeholder. */
export function markUnavailableAudio(
  html: string,
  audio: readonly AudioCue[],
  media: Pick<OfflineCardMedia, "blobs">,
): string {
  let marked = html;
  for (const cue of audio) {
    if (cue.kind !== "sound" || !cue.mediaAssetId || media.blobs[cue.mediaAssetId]) continue;
    marked = marked.replace(
      new RegExp(
        `<button\\b[^>]*data-openstudy-audio-index="${cue.index}"[^>]*>[\\s\\S]*?</button>`,
      ),
      MISSING_MEDIA_PLACEHOLDER_HTML,
    );
  }
  return marked;
}
