import { randomUUID } from "node:crypto";
import { createAnkiMediaMapper, type StagedAnkiArchive } from "@openstudy/anki-interop";
import {
  extractMediaAssetIdsFromNote,
  extractMediaAssetIdsFromNoteType,
} from "@openstudy/card-runtime";
import type { DomainCommand, NoteType } from "@openstudy/domain";
import { and, eq } from "drizzle-orm";
import type { OpenStudyDatabase } from "../client";
import { mediaAssets } from "../schema";
import type { ImportReportBuilder } from "./report";

type MediaCreate = Extract<DomainCommand, { type: "media_asset.create" }>;

export interface AnkiImportMediaPlan {
  readonly newAssets: readonly { zipEntryName: string; payload: MediaCreate["payload"] }[];
  readonly markStaticAssetIds: readonly string[];
}

export function planAnkiImportMedia(
  connection: OpenStudyDatabase,
  collectionId: string,
  archive: StagedAnkiArchive,
  report: ImportReportBuilder,
  derivedPayloads: Map<string, Uint8Array>,
) {
  const candidates = new Map<string, AnkiImportMediaPlan["newAssets"][number]>();
  const idByDigest = new Map<string, string>();
  const existing = new Map<string, { originalFilename: string; isStaticTemplateAsset: boolean }>();
  const reported = new Map<string, Set<string>>();
  const mapper = createAnkiMediaMapper(
    archive,
    ({ zipEntryName, ...payload }, derivedBytes) => {
      const cached = idByDigest.get(payload.sha256);
      if (cached) return cached;
      const match = connection.db
        .select()
        .from(mediaAssets)
        .where(
          and(eq(mediaAssets.collectionId, collectionId), eq(mediaAssets.sha256, payload.sha256)),
        )
        .orderBy(mediaAssets.id)
        .get();
      const id = match?.id ?? randomUUID();
      idByDigest.set(payload.sha256, id);
      if (match) existing.set(id, match);
      else {
        candidates.set(id, { zipEntryName, payload: { id, ...payload } });
        if (derivedBytes) derivedPayloads.set(id, derivedBytes);
      }
      return id;
    },
    (reason, label) => {
      const labels = reported.get(reason) ?? new Set<string>();
      if (labels.has(label)) return;
      labels.add(label);
      reported.set(reason, labels);
      report.add("omission", "Media Asset", reason, label);
    },
  );

  return {
    ...mapper,
    finish(
      commands: readonly DomainCommand[],
      noteTypes: ReadonlyMap<string, NoteType>,
    ): AnkiImportMediaPlan {
      mapper.reportUnused();
      const staticIds = new Set<string>();
      const referenced = new Set<string>();
      for (const command of commands) {
        if (command.type === "note_type.create") {
          for (const id of extractMediaAssetIdsFromNoteType(command.payload)) {
            referenced.add(id);
            staticIds.add(id);
          }
        } else if (command.type === "note.create" || command.type === "note.update") {
          const noteType = noteTypes.get(command.payload.id);
          if (noteType && command.payload.fields) {
            for (const id of extractMediaAssetIdsFromNote(noteType, command.payload.fields))
              referenced.add(id);
          }
        }
      }
      const newAssets: AnkiImportMediaPlan["newAssets"][number][] = [];
      const markStaticAssetIds: string[] = [];
      for (const id of referenced) {
        const asset = existing.get(id);
        if (asset) {
          if (staticIds.has(id) && !asset.isStaticTemplateAsset) markStaticAssetIds.push(id);
          report.add(
            "preserve",
            "Media Asset",
            "Reused identical Collection media",
            id,
            asset.originalFilename,
          );
        }
        const candidate = candidates.get(id);
        if (candidate) {
          newAssets.push({
            ...candidate,
            payload: { ...candidate.payload, isStaticTemplateAsset: staticIds.has(id) },
          });
          report.add(
            "create",
            "Media Asset",
            "New imported Media Asset",
            id,
            candidate.payload.originalFilename,
          );
        }
      }
      return { newAssets, markStaticAssetIds };
    },
  };
}

export function markImportedStaticMediaAssets(
  connection: OpenStudyDatabase,
  collectionId: string,
  assetIds: readonly string[],
): void {
  for (const id of assetIds) {
    connection.db
      .update(mediaAssets)
      .set({ isStaticTemplateAsset: true })
      .where(and(eq(mediaAssets.collectionId, collectionId), eq(mediaAssets.id, id)))
      .run();
  }
}
