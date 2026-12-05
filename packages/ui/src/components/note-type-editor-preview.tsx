import {
  cardRuntime,
  diagnoseCardTemplate,
  listCardsSync,
  type PreparedCard,
  type TemplateDiagnostic,
} from "@openstudy/card-runtime";
import {
  type CardTemplate,
  type NoteFieldDefinition,
  type NoteType,
  serializeImageOcclusionPayload,
} from "@openstudy/domain";
import { useEffect, useMemo, useRef, useState } from "react";
import type { ResolvedTheme } from "../lib/theme";
import { cn } from "../lib/utils";
import { AudioPlayerDock, type AudioPlayerDockHandle } from "./audio-player-dock";
import { CardStage } from "./card-stage";

const SAMPLE_IO_IMAGE_ASSET_ID = "sample-io-diagram";
const SAMPLE_IO_IMAGE_SVG = [
  '<svg xmlns="http://www.w3.org/2000/svg" width="400" height="260" viewBox="0 0 400 260">',
  '<rect width="400" height="260" rx="12" fill="#f1f5f9"/>',
  '<rect x="20" y="20" width="360" height="220" rx="8" fill="#ffffff" stroke="#cbd5e1" stroke-width="2"/>',
  '<rect x="36" y="64" width="140" height="68" rx="8" fill="#dbeafe" stroke="#3b82f6" stroke-width="2"/>',
  '<text x="106" y="103" text-anchor="middle" font-family="sans-serif" font-size="16" font-weight="600" fill="#1e3a8a">Region A</text>',
  '<ellipse cx="288" cy="160" rx="68" ry="44" fill="#dcfce7" stroke="#16a34a" stroke-width="2"/>',
  '<text x="288" y="165" text-anchor="middle" font-family="sans-serif" font-size="16" font-weight="600" fill="#14532d">Region B</text>',
  '<path d="M176 98 C215 98, 220 160, 220 160" fill="none" stroke="#64748b" stroke-width="2" stroke-dasharray="4 4"/>',
  "</svg>",
].join("");
const SAMPLE_IO_IMAGE_DATA_URI = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(SAMPLE_IO_IMAGE_SVG)}`;
const SAMPLE_IO_PAYLOAD_JSON = serializeImageOcclusionPayload({
  imageAssetId: SAMPLE_IO_IMAGE_ASSET_ID,
  naturalWidth: 400,
  naturalHeight: 260,
  revealMode: "hide-all-guess-one",
  shapes: [
    {
      id: "sample-io-shape-1",
      groupId: "grp-sample-1",
      kind: "rect",
      x: 0.08,
      y: 0.23,
      width: 0.37,
      height: 0.28,
      label: "Region A",
    },
    {
      id: "sample-io-shape-2",
      groupId: "grp-sample-2",
      kind: "ellipse",
      cx: 0.72,
      cy: 0.615,
      rx: 0.18,
      ry: 0.18,
      label: "Region B",
    },
  ],
});

export interface NoteTypePreviewSampleNote {
  readonly id: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly tags: readonly string[];
  readonly deckPath: string;
}

export interface NoteTypeLivePreviewProps {
  readonly draftNoteType: NoteType;
  readonly savedFields: readonly NoteFieldDefinition[];
  readonly activeTemplate: CardTemplate | null;
  readonly sampleNotes: readonly NoteTypePreviewSampleNote[];
  readonly mediaUrls?: Readonly<Record<string, string>>;
  readonly mediaMimeTypes?: Readonly<Record<string, string>>;
  readonly allowedMediaOrigin?: string | null;
}

function buildSyntheticSampleFields(
  fields: readonly NoteFieldDefinition[],
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const field of fields) {
    if (field.kind === "cloze_text") {
      out[field.name] = `Sample {{c1::${field.name} answer::hint}} text`;
    } else if (field.kind === "image_occlusion") {
      out[field.name] = SAMPLE_IO_PAYLOAD_JSON;
    } else {
      out[field.name] = `Sample ${field.name}`;
    }
  }
  return out;
}

function remapSampleNoteFields(
  savedFields: readonly NoteFieldDefinition[],
  draftFields: readonly NoteFieldDefinition[],
  rawFields: Readonly<Record<string, string>>,
): Record<string, string> {
  const savedNameById = new Map(savedFields.map((f) => [f.id, f.name]));
  const remapped: Record<string, string> = {};
  for (const field of draftFields) {
    const oldName = savedNameById.get(field.id);
    if (oldName !== undefined && Object.hasOwn(rawFields, oldName)) {
      remapped[field.name] = rawFields[oldName] ?? "";
    } else if (Object.hasOwn(rawFields, field.name)) {
      remapped[field.name] = rawFields[field.name] ?? "";
    } else {
      remapped[field.name] = "";
    }
  }
  return remapped;
}

function summarizeSampleNote(
  note: NoteTypePreviewSampleNote,
  fields: readonly NoteFieldDefinition[],
  savedFields: readonly NoteFieldDefinition[],
): string {
  const sortField =
    fields.find((f) => f.isSortField) ?? [...fields].sort((a, b) => a.ordinal - b.ordinal)[0];
  const savedNameById = new Map(savedFields.map((f) => [f.id, f.name]));
  const lookupName = sortField ? (savedNameById.get(sortField.id) ?? sortField.name) : "";
  const raw = (lookupName ? note.fields[lookupName] : Object.values(note.fields)[0]) ?? "";
  const plain = raw
    .replace(/<[^>]*>/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  const snippet = plain.length > 40 ? `${plain.slice(0, 40)}…` : plain || "(empty note)";
  return `${snippet} · ${note.deckPath}`;
}

export function NoteTypeLivePreview({
  draftNoteType,
  savedFields,
  activeTemplate,
  sampleNotes,
  mediaUrls,
  mediaMimeTypes,
  allowedMediaOrigin,
}: NoteTypeLivePreviewProps) {
  const [previewTheme, setPreviewTheme] = useState<ResolvedTheme>("light");
  const [previewSource, setPreviewSource] = useState<string>("sample");
  const [sampleOverrides, setSampleOverrides] = useState<Record<string, string>>({});
  const [showSampleEditor, setShowSampleEditor] = useState(false);
  const [prepared, setPrepared] = useState<PreparedCard | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [previewNotice, setPreviewNotice] = useState<string | null>(null);

  const frontAudioDockRef = useRef<AudioPlayerDockHandle | null>(null);
  const backAudioDockRef = useRef<AudioPlayerDockHandle | null>(null);

  const effectiveMediaUrls = useMemo<Readonly<Record<string, string>>>(() => {
    if (draftNoteType.kind !== "image_occlusion") {
      return mediaUrls ?? {};
    }
    return {
      [SAMPLE_IO_IMAGE_ASSET_ID]: SAMPLE_IO_IMAGE_DATA_URI,
      ...(mediaUrls ?? {}),
    };
  }, [draftNoteType.kind, mediaUrls]);

  // Reset preview source to "sample" when switching to a Note Type whose sample Notes don't include current selection
  useEffect(() => {
    if (previewSource !== "sample" && !sampleNotes.some((n) => n.id === previewSource)) {
      setPreviewSource("sample");
    }
  }, [previewSource, sampleNotes]);

  const syntheticDefaults = useMemo(
    () => buildSyntheticSampleFields(draftNoteType.fields),
    [draftNoteType.fields],
  );

  const selectedSampleNote = useMemo(
    () =>
      previewSource === "sample" ? null : (sampleNotes.find((n) => n.id === previewSource) ?? null),
    [previewSource, sampleNotes],
  );

  const previewFields = useMemo(() => {
    if (selectedSampleNote) {
      return remapSampleNoteFields(savedFields, draftNoteType.fields, selectedSampleNote.fields);
    }
    const merged: Record<string, string> = {};
    for (const field of draftNoteType.fields) {
      merged[field.name] = Object.hasOwn(sampleOverrides, field.id)
        ? (sampleOverrides[field.id] ?? "")
        : (syntheticDefaults[field.name] ?? "");
    }
    return merged;
  }, [selectedSampleNote, savedFields, draftNoteType.fields, sampleOverrides, syntheticDefaults]);

  const diagnostics = useMemo<readonly TemplateDiagnostic[]>(() => {
    if (!activeTemplate) {
      return [];
    }
    return diagnoseCardTemplate({
      noteTypeKind: draftNoteType.kind,
      fields: draftNoteType.fields,
      template: activeTemplate,
      sampleFields: previewFields,
    });
  }, [draftNoteType.kind, draftNoteType.fields, activeTemplate, previewFields]);

  useEffect(() => {
    if (!activeTemplate) {
      setPrepared(null);
      setPreviewError(null);
      setPreviewNotice(null);
      return;
    }
    if (
      draftNoteType.kind !== "standard" &&
      draftNoteType.kind !== "cloze" &&
      draftNoteType.kind !== "image_occlusion"
    ) {
      setPrepared(null);
      setPreviewNotice(null);
      setPreviewError(
        `Live template preview is not yet available for "${draftNoteType.kind}" Note Types.`,
      );
      return;
    }

    let cancelled = false;

    let generationKey = activeTemplate.id;
    if (draftNoteType.kind === "cloze") {
      try {
        const specs = listCardsSync(draftNoteType, { fields: previewFields });
        generationKey = specs[0]?.generationKey ?? "c1";
      } catch {
        generationKey = "c1";
      }
    } else if (draftNoteType.kind === "image_occlusion") {
      const specs = listCardsSync(draftNoteType, { fields: previewFields });
      if (specs.length === 0) {
        setPrepared(null);
        setPreviewError(null);
        setPreviewNotice(
          "This Image Occlusion Note has no masks yet. Select Sample data or add a mask to preview.",
        );
        return;
      }
      generationKey = specs[0]?.generationKey ?? "grp-sample-1";
    }

    const deckPath = selectedSampleNote?.deckPath ?? "Default";
    const deckParts = deckPath.split("::");
    const subdeckName = deckParts[deckParts.length - 1] ?? deckPath;

    void cardRuntime
      .prepare({
        noteType: draftNoteType,
        note: {
          fields: previewFields,
          tags: selectedSampleNote?.tags ?? ["preview"],
        },
        generationKey,
        deckContext: {
          deckPath,
          subdeckName,
        },
        seed: "note-type-preview",
        mediaMimeTypes,
      })
      .then((result) => {
        if (!cancelled) {
          setPrepared(result);
          setPreviewError(null);
          setPreviewNotice(null);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setPrepared(null);
          setPreviewNotice(null);
          setPreviewError(err instanceof Error ? err.message : "Could not render preview.");
        }
      });

    return () => {
      cancelled = true;
    };
  }, [draftNoteType, activeTemplate, previewFields, selectedSampleNote, mediaMimeTypes]);

  const errorCount = diagnostics.filter((d) => d.severity === "error").length;
  const warningCount = diagnostics.filter((d) => d.severity === "warning").length;

  return (
    <section
      aria-label="Live Card preview and diagnostics"
      data-testid="note-type-live-preview"
      className="space-y-4 rounded-xl border border-border bg-card p-4 text-card-foreground shadow-xs"
    >
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-semibold text-card-foreground">Live Preview</h2>
          <p className="text-xs text-muted-foreground">
            Side-by-side opaque iframe sandbox preview for{" "}
            <span className="font-medium text-foreground">
              {activeTemplate?.name ?? "selected Card Template"}
            </span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {/* Preview data source selector */}
          <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span>Data:</span>
            <select
              aria-label="Preview Note data source"
              data-testid="preview-data-source-select"
              value={previewSource}
              onChange={(event) => setPreviewSource(event.target.value)}
              className="min-h-9 rounded-md border border-input bg-background px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <option value="sample">Sample data</option>
              {sampleNotes.map((note) => (
                <option key={note.id} value={note.id}>
                  Note: {summarizeSampleNote(note, draftNoteType.fields, savedFields)}
                </option>
              ))}
            </select>
          </label>

          {previewSource === "sample" ? (
            <button
              type="button"
              onClick={() => setShowSampleEditor((prev) => !prev)}
              className="min-h-9 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              {showSampleEditor ? "Hide sample fields" : "Edit sample fields"}
            </button>
          ) : null}

          {/* Light / Dark theme toggle */}
          <fieldset
            aria-label="Preview theme"
            data-testid="preview-theme-toggle"
            className="inline-flex rounded-lg border border-border bg-muted p-0.5"
          >
            <button
              type="button"
              data-testid="preview-theme-light"
              aria-pressed={previewTheme === "light"}
              onClick={() => setPreviewTheme("light")}
              className={cn(
                "min-h-8 rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                previewTheme === "light"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              Light
            </button>
            <button
              type="button"
              data-testid="preview-theme-dark"
              aria-pressed={previewTheme === "dark"}
              onClick={() => setPreviewTheme("dark")}
              className={cn(
                "min-h-8 rounded-md px-2.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                previewTheme === "dark"
                  ? "bg-background text-foreground shadow-xs"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              Dark
            </button>
          </fieldset>
        </div>
      </div>

      {/* Optional inline sample field overrides */}
      {previewSource === "sample" && showSampleEditor ? (
        <div
          data-testid="preview-sample-editor"
          className="grid gap-2 rounded-lg border border-border bg-muted/40 p-3 sm:grid-cols-2"
        >
          {draftNoteType.fields
            .filter((field) => field.kind !== "image_occlusion")
            .map((field) => (
              <label key={field.id} className="space-y-1 text-xs">
                <span className="font-medium text-foreground">{field.name}</span>
                <input
                  type="text"
                  value={previewFields[field.name] ?? ""}
                  onChange={(event) =>
                    setSampleOverrides((prev) => ({ ...prev, [field.id]: event.target.value }))
                  }
                  className="min-h-9 w-full rounded-md border border-input bg-background px-2.5 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </label>
            ))}
        </div>
      ) : null}

      {/* Template Diagnostics */}
      <div
        data-testid="template-diagnostics"
        aria-live="polite"
        className={cn(
          "rounded-lg border px-3 py-2.5 text-xs",
          errorCount > 0
            ? "border-destructive/40 bg-destructive/10 text-destructive-text"
            : warningCount > 0
              ? "border-amber-500/40 bg-amber-500/10 text-amber-900 dark:text-amber-200"
              : "border-emerald-500/30 bg-emerald-500/5 text-emerald-800 dark:text-emerald-200",
        )}
      >
        {diagnostics.length === 0 ? (
          <p className="font-medium">
            No template diagnostics — Mustache syntax and fields look valid.
          </p>
        ) : (
          <div className="space-y-1.5">
            <p className="font-semibold">
              Template diagnostics (
              {errorCount > 0 ? `${errorCount} error${errorCount === 1 ? "" : "s"}` : ""}
              {errorCount > 0 && warningCount > 0 ? ", " : ""}
              {warningCount > 0 ? `${warningCount} warning${warningCount === 1 ? "" : "s"}` : ""})
            </p>
            <ul className="list-disc space-y-1 pl-4">
              {diagnostics.map((diag, idx) => (
                <li
                  key={`${diag.code}-${diag.side}-${diag.fieldName ?? idx}`}
                  data-diagnostic-code={diag.code}
                >
                  <span className="font-medium uppercase">[{diag.severity}]</span> {diag.message}
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>

      {/* Side-by-side Front / Back Opaque Iframe Preview */}
      {previewError ? (
        <div
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-3 py-2.5 text-xs text-destructive-text"
        >
          {previewError}
        </div>
      ) : previewNotice ? (
        <div
          data-testid="preview-empty-notice"
          className="rounded-lg border border-border bg-muted/40 px-3 py-3 text-xs text-muted-foreground"
        >
          {previewNotice}
        </div>
      ) : prepared && activeTemplate ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="space-y-2" data-testid="preview-front-pane">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-foreground">Front Preview</span>
              <span className="text-muted-foreground">Theme: {previewTheme}</span>
            </div>
            <CardStage
              cardKey={`nt-preview-front:${draftNoteType.id}:${activeTemplate.id}`}
              side="front"
              frontHtml={prepared.front.html}
              css={prepared.css}
              resolvedTheme={previewTheme}
              allowedMediaOrigin={allowedMediaOrigin}
              mediaUrls={effectiveMediaUrls}
              minHeight={160}
              maxHeight={360}
              onPlayAudio={({ index }) => frontAudioDockRef.current?.playIndex(index)}
            />
            {prepared.front.audio.length > 0 ? (
              <AudioPlayerDock
                ref={frontAudioDockRef}
                cues={prepared.front.audio}
                faceKey={`nt-preview-front:${draftNoteType.id}:${activeTemplate.id}:${prepared.front.audio.length}`}
                mediaUrls={effectiveMediaUrls}
                autoplay={false}
                compact
              />
            ) : null}
          </div>

          <div className="space-y-2" data-testid="preview-back-pane">
            <div className="flex items-center justify-between text-xs">
              <span className="font-semibold text-foreground">Back Preview</span>
              <span className="text-muted-foreground">Theme: {previewTheme}</span>
            </div>
            <CardStage
              cardKey={`nt-preview-back:${draftNoteType.id}:${activeTemplate.id}`}
              side="back"
              frontHtml={prepared.front.html}
              backHtml={prepared.back.html}
              css={prepared.css}
              backCss={prepared.back.css}
              resolvedTheme={previewTheme}
              allowedMediaOrigin={allowedMediaOrigin}
              mediaUrls={effectiveMediaUrls}
              minHeight={160}
              maxHeight={360}
              onPlayAudio={({ index }) => backAudioDockRef.current?.playIndex(index)}
            />
            {prepared.back.audio.length > 0 ? (
              <AudioPlayerDock
                ref={backAudioDockRef}
                cues={prepared.back.audio}
                faceKey={`nt-preview-back:${draftNoteType.id}:${activeTemplate.id}:${prepared.back.audio.length}`}
                mediaUrls={effectiveMediaUrls}
                autoplay={false}
                compact
              />
            ) : null}
          </div>
        </div>
      ) : (
        <p className="py-6 text-center text-xs text-muted-foreground">Preparing sandbox preview…</p>
      )}
    </section>
  );
}
