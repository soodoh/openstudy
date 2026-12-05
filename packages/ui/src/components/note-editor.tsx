import {
  type CardSpec,
  cardRuntime,
  extractMediaAssetIds,
  type PreparedCard,
  sanitizeNoteFields,
} from "@openstudy/card-runtime";
import {
  type NoteFieldDefinition,
  type NoteFieldKind,
  type NoteType,
  normalizeTag,
  normalizeTagList,
  type OrphanConfirmationImpact,
} from "@openstudy/domain";
import {
  type ComponentType,
  type FormEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { cn } from "../lib/utils";
import { AudioPlayerDock, type AudioPlayerDockHandle } from "./audio-player-dock";
import { Button } from "./button";
import { CardStage, type CardStageSide } from "./card-stage";
import { AlertTriangleIcon, PinIcon, XIcon } from "./icons";
import { type NoteEditorUploadedMedia, RichTextFieldEditor } from "./rich-text-field-editor";

export interface NoteEditorDeckOption {
  readonly id: string;
  readonly name: string;
  readonly path: string;
}

export interface NoteEditorDuplicateResult {
  readonly isDuplicate: boolean;
  readonly matchingCount: number;
}

export interface NoteEditorResolvedMedia {
  readonly urls: Readonly<Record<string, string>>;
  readonly mimeTypes?: Readonly<Record<string, string>>;
  readonly allowedMediaOrigin?: string | null;
}

export interface NoteEditorOrphanedCardInfo {
  readonly generationKey: string;
  readonly label: string;
}

export interface NoteEditorInitialNote {
  readonly id: string;
  readonly noteTypeId: string;
  readonly deckId?: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly tags: readonly string[];
  readonly orphanedCards?: readonly NoteEditorOrphanedCardInfo[];
}

export interface NoteEditorSubmitPayload {
  readonly mode: "create" | "edit";
  readonly noteId?: string;
  readonly noteTypeId: string;
  readonly deckId: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly tags: readonly string[];
  readonly confirmOrphanCards: boolean;
}

export type NoteEditorSubmitResult =
  | {
      readonly status: "saved";
      readonly noteId: string;
      readonly cardCount: number;
      readonly deckPath?: string;
      readonly message?: string;
    }
  | {
      readonly status: "orphan_confirmation_required";
      readonly impact: OrphanConfirmationImpact;
    };

/**
 * Extension seam for custom field kinds (e.g. `#47` Image Occlusion `image_occlusion` field editor).
 */
export interface NoteEditorFieldProps {
  readonly field: NoteFieldDefinition;
  readonly value: string;
  readonly onChange: (value: string) => void;
  readonly editorId: string;
  readonly labelId: string;
  readonly disabled: boolean;
  readonly mediaUrls: Readonly<Record<string, string>>;
  readonly orphanedCards?: readonly NoteEditorOrphanedCardInfo[];
  readonly onUploadMedia?: (file: File) => Promise<NoteEditorUploadedMedia>;
  readonly onRegisterMedia?: (media: NoteEditorUploadedMedia) => void;
  readonly onRequestSubmit?: () => void;
}

export type NoteEditorCustomFieldRegistry = Partial<
  Record<NoteFieldKind, ComponentType<NoteEditorFieldProps>>
>;

export interface NoteEditorProps {
  readonly mode?: "create" | "edit";
  readonly noteTypes: readonly NoteType[];
  readonly decks: readonly NoteEditorDeckOption[];
  readonly existingTags?: readonly string[];
  readonly initialNoteTypeId?: string;
  readonly initialDeckId?: string;
  readonly initialNote?: NoteEditorInitialNote;
  readonly initialMediaUrls?: Readonly<Record<string, string>>;
  readonly initialMediaMimeTypes?: Readonly<Record<string, string>>;
  readonly allowedMediaOrigin?: string | null;
  readonly heading?: string;
  readonly subtitle?: string;
  readonly submitLabel?: string;
  readonly closeLabel?: string;
  readonly layout?: "split" | "stacked";
  readonly customFieldEditors?: NoteEditorCustomFieldRegistry;
  readonly onCheckDuplicate?: (
    noteTypeId: string,
    sortFieldValue: string,
    excludeNoteId?: string,
  ) => Promise<NoteEditorDuplicateResult> | NoteEditorDuplicateResult;
  readonly onUploadMedia?: (file: File) => Promise<NoteEditorUploadedMedia>;
  readonly onResolveMediaUrls?: (
    mediaAssetIds: readonly string[],
  ) => Promise<NoteEditorResolvedMedia> | NoteEditorResolvedMedia;
  readonly onSubmit: (payload: NoteEditorSubmitPayload) => Promise<NoteEditorSubmitResult>;
  readonly onClose?: () => void;
}

function isSupportedNoteType(
  noteType: NoteType,
  customFieldEditors?: NoteEditorCustomFieldRegistry,
): boolean {
  if (noteType.kind === "standard" || noteType.kind === "cloze") {
    return true;
  }
  if (noteType.kind === "image_occlusion" && customFieldEditors?.image_occlusion) {
    return true;
  }
  return false;
}

function resolveDefaultNoteType(
  supportedTypes: readonly NoteType[],
  initialId?: string,
): NoteType | undefined {
  if (initialId) {
    const match = supportedTypes.find((item) => item.id === initialId);
    if (match) return match;
  }
  return supportedTypes.find((item) => item.builtInKind === "basic") ?? supportedTypes[0];
}

function buildStickyDefaults(noteType: NoteType | undefined): Record<string, boolean> {
  const map: Record<string, boolean> = {};
  if (!noteType) {
    return map;
  }
  for (const field of noteType.fields) {
    map[field.name] = field.sticky;
  }
  return map;
}

function buildInitialFields(
  noteType: NoteType | undefined,
  initialNote?: NoteEditorInitialNote,
): Record<string, string> {
  const result: Record<string, string> = {};
  if (!noteType) {
    return result;
  }
  for (const field of noteType.fields) {
    result[field.name] = initialNote?.fields[field.name] ?? "";
  }
  return result;
}

function formatFieldKindBadge(kind: NoteFieldKind): string {
  switch (kind) {
    case "plain_text":
      return "Plain text";
    case "cloze_text":
      return "Cloze HTML";
    case "image_occlusion":
      return "Image Occlusion";
    default:
      return "Rich HTML";
  }
}

export function NoteEditor({
  mode = "create",
  noteTypes,
  decks,
  existingTags = [],
  initialNoteTypeId,
  initialDeckId,
  initialNote,
  initialMediaUrls,
  initialMediaMimeTypes,
  allowedMediaOrigin: explicitAllowedMediaOrigin,
  heading,
  subtitle,
  submitLabel,
  closeLabel,
  layout = "split",
  customFieldEditors,
  onCheckDuplicate,
  onUploadMedia,
  onResolveMediaUrls,
  onSubmit,
  onClose,
}: NoteEditorProps) {
  const idPrefix = useId();
  const isEditMode = mode === "edit" && Boolean(initialNote);

  const supportedNoteTypes = useMemo(() => {
    const filtered = noteTypes.filter((item) => isSupportedNoteType(item, customFieldEditors));
    if (isEditMode && initialNote) {
      const existing = noteTypes.find((item) => item.id === initialNote.noteTypeId);
      if (existing && !filtered.some((item) => item.id === existing.id)) {
        return [existing, ...filtered];
      }
    }
    return filtered;
  }, [noteTypes, customFieldEditors, isEditMode, initialNote]);

  const initialType = resolveDefaultNoteType(
    supportedNoteTypes,
    initialNote?.noteTypeId ?? initialNoteTypeId,
  );
  const resolvedInitialDeckId =
    (initialNote?.deckId && decks.some((d) => d.id === initialNote.deckId)
      ? initialNote.deckId
      : initialDeckId && decks.some((d) => d.id === initialDeckId)
        ? initialDeckId
        : decks[0]?.id) ?? "";

  const [selectedNoteTypeId, setSelectedNoteTypeId] = useState<string>(initialType?.id ?? "");
  const [selectedDeckId, setSelectedDeckId] = useState<string>(resolvedInitialDeckId);
  const [fieldValues, setFieldValues] = useState<Record<string, string>>(() =>
    buildInitialFields(initialType, initialNote),
  );
  const [stickyByField, setStickyByField] = useState<Record<string, boolean>>(() =>
    buildStickyDefaults(initialType),
  );
  const [tags, setTags] = useState<string[]>(() =>
    initialNote ? normalizeTagList(initialNote.tags) : [],
  );
  const [tagDraft, setTagDraft] = useState("");
  const [tagError, setTagError] = useState<string | null>(null);

  const [previewSide, setPreviewSide] = useState<CardStageSide>("front");
  const [activeCardIndex, setActiveCardIndex] = useState(0);
  const [generatedSpecs, setGeneratedSpecs] = useState<readonly CardSpec[]>([]);
  const [preparedCard, setPreparedCard] = useState<PreparedCard | null>(null);

  const [mediaUrls, setMediaUrls] = useState<Record<string, string>>(() => ({
    ...(initialMediaUrls ?? {}),
  }));
  const [mediaMimeTypes, setMediaMimeTypes] = useState<Record<string, string>>(() => ({
    ...(initialMediaMimeTypes ?? {}),
  }));
  const [resolvedMediaOrigin, setResolvedMediaOrigin] = useState<string | null>(
    explicitAllowedMediaOrigin ?? null,
  );

  const [duplicateInfo, setDuplicateInfo] = useState<NoteEditorDuplicateResult>({
    isDuplicate: false,
    matchingCount: 0,
  });

  const [submitting, setSubmitting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [pendingOrphanImpact, setPendingOrphanImpact] = useState<OrphanConfirmationImpact | null>(
    null,
  );

  const previewAudioRef = useRef<AudioPlayerDockHandle | null>(null);
  const requestedMediaIdsRef = useRef<Set<string>>(new Set());
  const mediaUrlsRef = useRef<Record<string, string>>(mediaUrls);
  const mediaMimeTypesRef = useRef<Record<string, string>>(mediaMimeTypes);
  const onResolveMediaUrlsRef = useRef(onResolveMediaUrls);
  const mountedRef = useRef(true);

  mediaUrlsRef.current = mediaUrls;
  mediaMimeTypesRef.current = mediaMimeTypes;
  onResolveMediaUrlsRef.current = onResolveMediaUrls;

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // Re-hydrate when editing a different Note instance
  const prevInitialNoteIdRef = useRef<string | undefined>(initialNote?.id);
  useEffect(() => {
    if (!initialNote || prevInitialNoteIdRef.current === initialNote.id) {
      return;
    }
    prevInitialNoteIdRef.current = initialNote.id;
    const nt = resolveDefaultNoteType(supportedNoteTypes, initialNote.noteTypeId);
    setSelectedNoteTypeId(nt?.id ?? initialNote.noteTypeId);
    if (initialNote.deckId && decks.some((d) => d.id === initialNote.deckId)) {
      setSelectedDeckId(initialNote.deckId);
    }
    setFieldValues(buildInitialFields(nt, initialNote));
    setTags(normalizeTagList(initialNote.tags));
    setTagDraft("");
    setTagError(null);
    setStatusMessage(null);
    setErrorMessage(null);
    setPendingOrphanImpact(null);
    setPreviewSide("front");
    setActiveCardIndex(0);
  }, [initialNote, supportedNoteTypes, decks]);

  // Merge external initialMediaUrls / initialMediaMimeTypes updates
  useEffect(() => {
    if (initialMediaUrls && Object.keys(initialMediaUrls).length > 0) {
      setMediaUrls((prev) => ({ ...prev, ...initialMediaUrls }));
    }
  }, [initialMediaUrls]);

  useEffect(() => {
    if (initialMediaMimeTypes && Object.keys(initialMediaMimeTypes).length > 0) {
      setMediaMimeTypes((prev) => ({ ...prev, ...initialMediaMimeTypes }));
    }
  }, [initialMediaMimeTypes]);

  // Sync selectedDeckId only when initialDeckId changes or current deck disappears
  const prevInitialDeckIdRef = useRef<string | undefined>(initialDeckId);
  useEffect(() => {
    if (isEditMode) {
      return;
    }
    if (initialDeckId !== prevInitialDeckIdRef.current) {
      prevInitialDeckIdRef.current = initialDeckId;
      if (initialDeckId && decks.some((d) => d.id === initialDeckId)) {
        setSelectedDeckId(initialDeckId);
        return;
      }
    }
    if (!decks.some((d) => d.id === selectedDeckId) && decks[0]) {
      setSelectedDeckId(decks[0].id);
    }
  }, [initialDeckId, decks, selectedDeckId, isEditMode]);

  const selectedNoteType = useMemo(
    () =>
      supportedNoteTypes.find((item) => item.id === selectedNoteTypeId) ?? supportedNoteTypes[0],
    [supportedNoteTypes, selectedNoteTypeId],
  );

  const selectedDeck = useMemo(
    () => decks.find((item) => item.id === selectedDeckId) ?? decks[0],
    [decks, selectedDeckId],
  );

  const orderedFields = useMemo(
    () =>
      selectedNoteType ? [...selectedNoteType.fields].sort((a, b) => a.ordinal - b.ordinal) : [],
    [selectedNoteType],
  );

  const sortField = useMemo(
    () => orderedFields.find((field) => field.isSortField) ?? orderedFields[0] ?? null,
    [orderedFields],
  );

  const sortFieldValue = sortField ? (fieldValues[sortField.name] ?? "") : "";

  // Re-initialize sticky defaults for newly exposed fields when switching Note Types
  const prevNoteTypeIdRef = useRef<string | undefined>(selectedNoteType?.id);
  useEffect(() => {
    if (!selectedNoteType || prevNoteTypeIdRef.current === selectedNoteType.id) {
      return;
    }
    prevNoteTypeIdRef.current = selectedNoteType.id;
    setStickyByField((prev) => {
      const next = { ...prev };
      for (const field of selectedNoteType.fields) {
        if (next[field.name] === undefined) {
          next[field.name] = field.sticky;
        }
      }
      return next;
    });
    setActiveCardIndex(0);
    setPreviewSide("front");
  }, [selectedNoteType]);

  // Compute canonical sanitized fields for preview and submission
  const sanitizedDraftFields = useMemo(() => {
    if (!selectedNoteType) {
      return {};
    }
    const scoped: Record<string, string> = {};
    for (const field of selectedNoteType.fields) {
      scoped[field.name] = fieldValues[field.name] ?? "";
    }
    return sanitizeNoteFields(selectedNoteType, scoped);
  }, [selectedNoteType, fieldValues]);

  // Resolve signed capability URLs for any referenced openstudy-media://<id> assets not yet signed
  const referencedMediaIds = useMemo(() => {
    if (!selectedNoteType) {
      return [];
    }
    return extractMediaAssetIds({
      noteType: selectedNoteType,
      note: { noteType: selectedNoteType, fields: sanitizedDraftFields },
    });
  }, [selectedNoteType, sanitizedDraftFields]);

  const referencedMediaIdsKey = referencedMediaIds.join(",");

  useEffect(() => {
    const resolver = onResolveMediaUrlsRef.current;
    if (!resolver || !referencedMediaIdsKey) {
      return;
    }
    const ids = referencedMediaIdsKey.split(",").filter(Boolean);
    const missingIds = ids.filter(
      (id) =>
        (!mediaUrlsRef.current[id] || !mediaMimeTypesRef.current[id]) &&
        !requestedMediaIdsRef.current.has(id),
    );
    if (missingIds.length === 0) {
      return;
    }
    for (const id of missingIds) {
      requestedMediaIdsRef.current.add(id);
    }

    void Promise.resolve(resolver(missingIds))
      .then((resolved) => {
        if (!mountedRef.current) {
          return;
        }
        if (resolved.urls && Object.keys(resolved.urls).length > 0) {
          setMediaUrls((prev) => ({ ...prev, ...resolved.urls }));
        }
        if (resolved.mimeTypes && Object.keys(resolved.mimeTypes).length > 0) {
          setMediaMimeTypes((prev) => ({ ...prev, ...resolved.mimeTypes }));
        }
        if (resolved.allowedMediaOrigin) {
          setResolvedMediaOrigin(resolved.allowedMediaOrigin);
        }
      })
      .catch(() => {
        // Allow retry if signing failed transiently
        for (const id of missingIds) {
          requestedMediaIdsRef.current.delete(id);
        }
      });
  }, [referencedMediaIdsKey]);

  // Compute deterministic CardSpec[] + live PreparedCard preview
  useEffect(() => {
    if (!selectedNoteType || !selectedDeck) {
      setGeneratedSpecs([]);
      setPreparedCard(null);
      return;
    }

    let cancelled = false;
    void (async () => {
      try {
        const specs = await cardRuntime.listCards(selectedNoteType, {
          fields: sanitizedDraftFields,
        });
        if (cancelled) {
          return;
        }
        setGeneratedSpecs(specs);
        if (specs.length === 0) {
          setPreparedCard(null);
          return;
        }
        const safeIndex = Math.min(activeCardIndex, specs.length - 1);
        if (safeIndex !== activeCardIndex) {
          setActiveCardIndex(safeIndex);
        }
        const activeSpec = specs[safeIndex];
        if (!activeSpec) {
          setPreparedCard(null);
          return;
        }
        const prepared = await cardRuntime.prepare({
          noteType: selectedNoteType,
          note: { fields: sanitizedDraftFields, tags },
          generationKey: activeSpec.generationKey,
          deckContext: {
            deckPath: selectedDeck.path,
            subdeckName: selectedDeck.name,
          },
          seed: `preview:${activeSpec.generationKey}`,
          mediaMimeTypes,
        });
        if (!cancelled) {
          setPreparedCard(prepared);
        }
      } catch {
        if (!cancelled) {
          setGeneratedSpecs([]);
          setPreparedCard(null);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [selectedNoteType, selectedDeck, sanitizedDraftFields, tags, activeCardIndex, mediaMimeTypes]);

  // Advisory duplicate check on sort field (non-blocking; excludes self in edit mode)
  useEffect(() => {
    if (!onCheckDuplicate || !selectedNoteType) {
      setDuplicateInfo({ isDuplicate: false, matchingCount: 0 });
      return;
    }
    if (sortFieldValue.trim().length === 0) {
      setDuplicateInfo({ isDuplicate: false, matchingCount: 0 });
      return;
    }

    let cancelled = false;
    const timer = window.setTimeout(() => {
      void Promise.resolve(onCheckDuplicate(selectedNoteType.id, sortFieldValue, initialNote?.id))
        .then((res) => {
          if (!cancelled) {
            setDuplicateInfo(res);
          }
        })
        .catch(() => {
          if (!cancelled) {
            setDuplicateInfo({ isDuplicate: false, matchingCount: 0 });
          }
        });
    }, 120);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [onCheckDuplicate, selectedNoteType, sortFieldValue, initialNote?.id]);

  const handleRegisterMedia = useCallback((uploaded: NoteEditorUploadedMedia) => {
    requestedMediaIdsRef.current.add(uploaded.mediaAssetId);
    setMediaUrls((prev) => ({ ...prev, [uploaded.mediaAssetId]: uploaded.url }));
    setMediaMimeTypes((prev) => ({ ...prev, [uploaded.mediaAssetId]: uploaded.mimeType }));
  }, []);

  function handleAddTag(rawInput: string) {
    setTagError(null);
    const trimmed = rawInput.trim();
    if (!trimmed) {
      return;
    }
    const normalized = normalizeTag(trimmed);
    if (!normalized) {
      setTagError('Tags cannot contain spaces. Use "::" for hierarchy (e.g. languages::japanese).');
      return;
    }
    setTags((prev) => normalizeTagList([...prev, normalized]));
    setTagDraft("");
  }

  function handleTagKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault();
      event.stopPropagation();
      void executeSubmit(false);
      return;
    }
    if (event.key === "Enter" || event.key === ",") {
      event.preventDefault();
      handleAddTag(tagDraft);
    }
  }

  function handleRemoveTag(tagToRemove: string) {
    setTags((prev) => prev.filter((item) => item !== tagToRemove));
  }

  function toggleSticky(fieldName: string) {
    setStickyByField((prev) => ({
      ...prev,
      [fieldName]: !prev[fieldName],
    }));
  }

  const executeSubmit = useCallback(
    async (confirmOrphanCards: boolean) => {
      if (submitting) {
        return;
      }
      if (!confirmOrphanCards && pendingOrphanImpact) {
        return;
      }

      setErrorMessage(null);
      setStatusMessage(null);

      if (!selectedNoteType || !selectedDeck) {
        setErrorMessage("Select a Note Type and Home Deck first.");
        return;
      }

      if (!isEditMode && generatedSpecs.length === 0) {
        setErrorMessage("Cannot save a Note that generates zero Cards.");
        return;
      }

      let effectiveTags = tags;
      if (tagDraft.trim().length > 0) {
        const normalized = normalizeTag(tagDraft);
        if (!normalized) {
          setTagError(
            'Tags cannot contain spaces. Use "::" for hierarchy (e.g. languages::japanese).',
          );
          return;
        }
        effectiveTags = normalizeTagList([...tags, normalized]);
      }

      setSubmitting(true);
      try {
        const result = await onSubmit({
          mode: isEditMode ? "edit" : "create",
          noteId: initialNote?.id,
          noteTypeId: selectedNoteType.id,
          deckId: selectedDeck.id,
          fields: sanitizedDraftFields,
          tags: effectiveTags,
          confirmOrphanCards,
        });

        if (result.status === "orphan_confirmation_required") {
          setPendingOrphanImpact(result.impact);
          return;
        }

        setPendingOrphanImpact(null);

        if (isEditMode) {
          setTags(effectiveTags);
          setTagDraft("");
          setTagError(null);
          setStatusMessage(result.message ?? "Saved Note changes.");
          return;
        }

        const cardLabel = result.cardCount === 1 ? "1 Card" : `${result.cardCount} Cards`;
        const deckLabel = result.deckPath ?? selectedDeck.path;
        setStatusMessage(result.message ?? `Added Note (${cardLabel}) to ${deckLabel}.`);

        // Reset non-sticky fields while preserving sticky field values across consecutive additions
        const nextFields: Record<string, string> = {};
        for (const field of selectedNoteType.fields) {
          nextFields[field.name] = stickyByField[field.name] ? (fieldValues[field.name] ?? "") : "";
        }
        setFieldValues(nextFields);
        setTags([]);
        setTagDraft("");
        setTagError(null);
        setPreviewSide("front");
        setActiveCardIndex(0);

        // Re-run advisory duplicate check immediately if sort field stayed sticky
        if (onCheckDuplicate && sortField && stickyByField[sortField.name]) {
          const nextSortVal = nextFields[sortField.name] ?? "";
          if (nextSortVal.trim().length > 0) {
            void Promise.resolve(onCheckDuplicate(selectedNoteType.id, nextSortVal))
              .then((res) => setDuplicateInfo(res))
              .catch(() => setDuplicateInfo({ isDuplicate: false, matchingCount: 0 }));
          }
        }
      } catch (error) {
        setErrorMessage(
          error instanceof Error
            ? error.message
            : isEditMode
              ? "Could not save Note changes."
              : "Could not add Note.",
        );
      } finally {
        setSubmitting(false);
      }
    },
    [
      submitting,
      pendingOrphanImpact,
      selectedNoteType,
      selectedDeck,
      isEditMode,
      generatedSpecs.length,
      tags,
      tagDraft,
      onSubmit,
      initialNote?.id,
      sanitizedDraftFields,
      stickyByField,
      fieldValues,
      onCheckDuplicate,
      sortField,
    ],
  );

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void executeSubmit(false);
  };

  const handleFormKeyDown = (event: KeyboardEvent<HTMLFormElement>) => {
    if (event.defaultPrevented) {
      return;
    }
    if (
      (event.metaKey || event.ctrlKey) &&
      !event.shiftKey &&
      !event.altKey &&
      event.key === "Enter"
    ) {
      event.preventDefault();
      void executeSubmit(false);
    }
  };

  const effectiveAllowedMediaOrigin =
    explicitAllowedMediaOrigin ??
    resolvedMediaOrigin ??
    (typeof window !== "undefined" ? window.location.origin : null);

  const activeSpec =
    generatedSpecs[Math.min(activeCardIndex, Math.max(0, generatedSpecs.length - 1))];
  const cardCountText = generatedSpecs.length === 1 ? "1 card" : `${generatedSpecs.length} cards`;
  const previewAudioCues = preparedCard
    ? previewSide === "back"
      ? preparedCard.back.audio
      : preparedCard.front.audio
    : [];

  const resolvedHeading = heading ?? (isEditMode ? "Edit Note" : "Add Note");
  const resolvedSubtitle =
    subtitle ??
    (isEditMode
      ? "Update Note fields and Tags with live sandboxed Card preview."
      : "Create a Note and inspect its live sandboxed Card preview before saving.");
  const resolvedSubmitLabel = submitLabel ?? (isEditMode ? "Save Note" : "Add Note");
  const resolvedCloseLabel = closeLabel ?? (isEditMode ? "Cancel" : "Done");

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id={`${idPrefix}-heading`} className="text-xl font-semibold tracking-tight">
            {resolvedHeading}
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">{resolvedSubtitle}</p>
        </div>
        {onClose ? (
          <button
            type="button"
            aria-label={`Close ${resolvedHeading}`}
            onClick={onClose}
            className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <XIcon className="h-4 w-4" />
          </button>
        ) : null}
      </div>

      {statusMessage ? (
        <div
          role="status"
          aria-live="polite"
          data-testid="note-added-status"
          className="rounded-lg border border-border bg-secondary/50 px-3.5 py-2.5 text-sm text-foreground"
        >
          {statusMessage}
        </div>
      ) : null}

      {errorMessage ? (
        <div
          role="alert"
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-3.5 py-2.5 text-sm text-destructive"
        >
          {errorMessage}
        </div>
      ) : null}

      <div
        className={cn(
          "grid gap-6",
          layout === "split" ? "lg:grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)]" : "grid-cols-1",
        )}
      >
        <form onSubmit={handleSubmit} onKeyDown={handleFormKeyDown} className="space-y-4">
          {isEditMode ? (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
              <span>
                Note Type:{" "}
                <strong className="font-medium text-foreground">
                  {selectedNoteType?.name ?? "Unknown"}
                </strong>
              </span>
              {selectedDeck ? (
                <>
                  <span aria-hidden="true">&middot;</span>
                  <span>
                    Deck:{" "}
                    <strong className="font-medium text-foreground">{selectedDeck.path}</strong>
                  </span>
                </>
              ) : null}
            </div>
          ) : (
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label
                  htmlFor={`${idPrefix}-note-type`}
                  className="block text-sm font-medium text-foreground"
                >
                  Note Type
                </label>
                <select
                  id={`${idPrefix}-note-type`}
                  value={selectedNoteType?.id ?? ""}
                  onChange={(event) => setSelectedNoteTypeId(event.target.value)}
                  className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {supportedNoteTypes.map((noteType) => (
                    <option key={noteType.id} value={noteType.id}>
                      {noteType.name}
                    </option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor={`${idPrefix}-deck`}
                  className="block text-sm font-medium text-foreground"
                >
                  Home Deck
                </label>
                <select
                  id={`${idPrefix}-deck`}
                  value={selectedDeck?.id ?? ""}
                  onChange={(event) => setSelectedDeckId(event.target.value)}
                  className="w-full min-h-11 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  {decks.map((deck) => (
                    <option key={deck.id} value={deck.id}>
                      {deck.path}
                    </option>
                  ))}
                </select>
              </div>
            </div>
          )}

          <div className="space-y-3.5">
            {orderedFields.map((field) => {
              const fieldId = `${idPrefix}-field-${field.id}`;
              const labelId = `${fieldId}-label`;
              const isSticky = Boolean(stickyByField[field.name]);
              const isSort = sortField?.id === field.id;
              const fieldValue = fieldValues[field.name] ?? "";
              const CustomFieldEditor = customFieldEditors?.[field.kind];

              return (
                <div key={field.id} className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <label
                        id={labelId}
                        htmlFor={field.kind === "plain_text" ? fieldId : `${fieldId}-wysiwyg`}
                        className="text-sm font-medium text-foreground"
                      >
                        {field.name}
                      </label>
                      <span className="rounded bg-secondary px-1.5 py-0.5 text-[11px] text-muted-foreground">
                        {formatFieldKindBadge(field.kind)}
                      </span>
                    </div>

                    {!isEditMode ? (
                      <button
                        type="button"
                        aria-pressed={isSticky}
                        aria-label={`Sticky ${field.name}`}
                        title="Keep field value across consecutive additions"
                        onClick={() => toggleSticky(field.name)}
                        className={cn(
                          "inline-flex min-h-8 items-center gap-1 rounded-md border px-2 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          isSticky
                            ? "border-primary/40 bg-primary/10 text-primary"
                            : "border-border bg-background text-muted-foreground hover:bg-accent hover:text-accent-foreground",
                        )}
                      >
                        <PinIcon className="h-3.5 w-3.5" />
                        <span>{isSticky ? "Sticky on" : "Sticky"}</span>
                      </button>
                    ) : null}
                  </div>

                  {CustomFieldEditor ? (
                    <CustomFieldEditor
                      field={field}
                      value={fieldValue}
                      onChange={(nextVal) =>
                        setFieldValues((prev) => ({ ...prev, [field.name]: nextVal }))
                      }
                      editorId={fieldId}
                      labelId={labelId}
                      disabled={submitting}
                      mediaUrls={mediaUrls}
                      orphanedCards={initialNote?.orphanedCards}
                      onUploadMedia={onUploadMedia}
                      onRegisterMedia={handleRegisterMedia}
                      onRequestSubmit={() => void executeSubmit(false)}
                    />
                  ) : field.kind === "plain_text" ? (
                    <textarea
                      id={fieldId}
                      rows={2}
                      dir={field.rtl ? "rtl" : "auto"}
                      disabled={submitting}
                      value={fieldValue}
                      onChange={(event) => {
                        const val = event.target.value;
                        setFieldValues((prev) => ({ ...prev, [field.name]: val }));
                      }}
                      placeholder={`Enter ${field.name}...`}
                      className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    />
                  ) : field.kind === "rich_text" || field.kind === "cloze_text" ? (
                    <RichTextFieldEditor
                      id={fieldId}
                      labelId={labelId}
                      fieldName={field.name}
                      value={fieldValue}
                      onChange={(nextHtml) =>
                        setFieldValues((prev) => ({ ...prev, [field.name]: nextHtml }))
                      }
                      enableCloze={field.kind === "cloze_text"}
                      rtl={field.rtl}
                      disabled={submitting}
                      mediaUrls={mediaUrls}
                      onUploadMedia={onUploadMedia}
                      onRegisterMedia={handleRegisterMedia}
                      onRequestSubmit={() => void executeSubmit(false)}
                    />
                  ) : (
                    <div className="rounded-md border border-dashed border-border bg-muted/30 px-3 py-3 text-xs text-muted-foreground">
                      This field kind ({field.kind}) requires its specialized field editor.
                    </div>
                  )}

                  {isSort && duplicateInfo.isDuplicate ? (
                    <div
                      role="status"
                      data-testid="duplicate-warning"
                      className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-300"
                    >
                      <AlertTriangleIcon className="mt-0.5 h-4 w-4 shrink-0" />
                      <span>
                        Duplicate {field.name} detected ({duplicateInfo.matchingCount} existing{" "}
                        {duplicateInfo.matchingCount === 1 ? "Note" : "Notes"} in this Note Type).
                        Advisory only — you can still save.
                      </span>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>

          <div className="space-y-2">
            <label
              htmlFor={`${idPrefix}-tag-input`}
              className="block text-sm font-medium text-foreground"
            >
              Tags
            </label>
            <div className="flex gap-2">
              <input
                id={`${idPrefix}-tag-input`}
                type="text"
                aria-label="Add tag"
                list={existingTags.length > 0 ? `${idPrefix}-tag-suggestions` : undefined}
                disabled={submitting}
                value={tagDraft}
                onChange={(event) => {
                  setTagDraft(event.target.value);
                  if (tagError) setTagError(null);
                }}
                onKeyDown={handleTagKeyDown}
                placeholder="e.g. languages::japanese::n5"
                className="min-h-11 flex-1 rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              />
              <Button
                type="button"
                variant="outline"
                disabled={submitting}
                className="min-h-11 shrink-0"
                onClick={() => handleAddTag(tagDraft)}
              >
                Add tag
              </Button>
            </div>
            {existingTags.length > 0 ? (
              <datalist id={`${idPrefix}-tag-suggestions`}>
                {existingTags.map((tag) => (
                  <option key={tag} value={tag} />
                ))}
              </datalist>
            ) : null}

            {tagError ? (
              <p role="alert" className="text-xs text-destructive">
                {tagError}
              </p>
            ) : null}

            {tags.length > 0 ? (
              <ul className="flex flex-wrap gap-1.5 pt-1" aria-label="Selected tags">
                {tags.map((tag) => (
                  <li key={tag}>
                    <span className="inline-flex items-center gap-1 rounded-full border border-border bg-secondary px-2.5 py-1 text-xs font-medium text-secondary-foreground">
                      <span>{tag}</span>
                      <button
                        type="button"
                        disabled={submitting}
                        aria-label={`Remove tag ${tag}`}
                        onClick={() => handleRemoveTag(tag)}
                        className="inline-flex h-4 w-4 items-center justify-center rounded-full text-muted-foreground hover:bg-background hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <XIcon className="h-3 w-3" />
                      </button>
                    </span>
                  </li>
                ))}
              </ul>
            ) : null}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
            <span className="text-xs text-muted-foreground">
              Save shortcut:{" "}
              <kbd className="rounded border border-border px-1 font-mono">⌘/Ctrl+Enter</kbd>
            </span>
            <div className="flex flex-wrap items-center gap-2">
              {onClose ? (
                <Button
                  type="button"
                  variant="outline"
                  disabled={submitting}
                  className="min-h-11"
                  onClick={onClose}
                >
                  {resolvedCloseLabel}
                </Button>
              ) : null}
              <Button
                type="submit"
                className="min-h-11"
                disabled={submitting || (!isEditMode && generatedSpecs.length === 0)}
              >
                {submitting ? (isEditMode ? "Saving..." : "Adding...") : resolvedSubmitLabel}
              </Button>
            </div>
          </div>
        </form>

        {/* Live opaque-iframe Card preview */}
        <section
          aria-label="Live Card preview"
          className="flex flex-col gap-3 rounded-xl border border-border bg-muted/30 p-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-semibold text-foreground">Live Preview</h3>
              <span
                data-testid="preview-card-count"
                className="rounded-full bg-secondary px-2 py-0.5 text-xs font-medium text-secondary-foreground"
              >
                {cardCountText}
              </span>
            </div>

            {generatedSpecs.length > 0 ? (
              <div className="inline-flex rounded-md border border-border bg-background p-0.5">
                <button
                  type="button"
                  aria-pressed={previewSide === "front"}
                  onClick={() => setPreviewSide("front")}
                  className={cn(
                    "rounded px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    previewSide === "front"
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  Front
                </button>
                <button
                  type="button"
                  aria-pressed={previewSide === "back"}
                  onClick={() => setPreviewSide("back")}
                  className={cn(
                    "rounded px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    previewSide === "back"
                      ? "bg-primary text-primary-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  Back
                </button>
              </div>
            ) : null}
          </div>

          {generatedSpecs.length > 1 ? (
            <fieldset className="flex flex-wrap gap-1.5 border-0 p-0">
              <legend className="sr-only">Generated cards</legend>
              {generatedSpecs.map((spec, index) => (
                <button
                  key={spec.generationKey}
                  type="button"
                  aria-pressed={index === activeCardIndex}
                  onClick={() => {
                    setActiveCardIndex(index);
                    setPreviewSide("front");
                  }}
                  className={cn(
                    "rounded-md border px-2.5 py-1 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                    index === activeCardIndex
                      ? "border-primary bg-primary/10 text-primary"
                      : "border-border bg-background text-muted-foreground hover:text-foreground",
                  )}
                >
                  {spec.templateName}
                </button>
              ))}
            </fieldset>
          ) : null}

          {preparedCard && activeSpec && selectedNoteType ? (
            <div className="space-y-2.5">
              <CardStage
                cardKey={`${selectedNoteType.id}:${activeSpec.generationKey}`}
                side={previewSide}
                frontHtml={preparedCard.front.html}
                backHtml={preparedCard.back.html}
                css={preparedCard.css}
                allowedMediaOrigin={effectiveAllowedMediaOrigin}
                mediaUrls={mediaUrls}
                minHeight={180}
                maxHeight={340}
                onPlayAudio={({ index }) => {
                  previewAudioRef.current?.playIndex(index);
                }}
              />
              {previewAudioCues.length > 0 ? (
                <AudioPlayerDock
                  ref={previewAudioRef}
                  cues={previewAudioCues}
                  faceKey={`preview:${selectedNoteType.id}:${activeSpec.generationKey}:${previewSide}`}
                  mediaUrls={mediaUrls}
                  autoplay={false}
                  compact
                />
              ) : null}
            </div>
          ) : (
            <div
              data-testid="zero-card-notice"
              className="flex min-h-[180px] items-center justify-center rounded-lg border border-dashed border-border bg-card p-6 text-center text-sm text-muted-foreground"
            >
              {selectedNoteType?.kind === "cloze"
                ? isEditMode
                  ? "This edit generates zero active Cards. Saving will prompt to move all existing active Cards to Trash as Orphaned Cards."
                  : "No Cards generated yet. Add at least one cloze deletion such as {{c1::answer}} to preview and save this Note."
                : selectedNoteType?.kind === "image_occlusion"
                  ? isEditMode
                    ? "This edit generates zero active Cards. Saving will prompt to move all existing active Cards to Trash as Orphaned Cards."
                    : "No Cards generated yet. Upload a base image and draw at least one occlusion shape to preview and save this Note."
                  : isEditMode
                    ? "This edit generates zero active Cards. Saving will prompt to move affected active Cards to Trash as Orphaned Cards."
                    : "No Cards generated yet. Fill in the required fields to preview and save this Note."}
            </div>
          )}
        </section>
      </div>

      {/* Orphaned Card confirmation dialog (HTTP 409 ORPHAN_CONFIRMATION_REQUIRED) */}
      {pendingOrphanImpact ? (
        <div className="fixed inset-0 z-[60] flex items-center justify-center p-4">
          <button
            type="button"
            tabIndex={-1}
            aria-label="Cancel Orphaned Card confirmation"
            onClick={() => {
              if (!submitting) setPendingOrphanImpact(null);
            }}
            className="fixed inset-0 bg-black/50"
          />
          <div
            role="alertdialog"
            aria-modal="true"
            aria-labelledby={`${idPrefix}-orphan-title`}
            data-testid="orphan-confirmation-dialog"
            className="relative z-10 w-full max-w-md space-y-4 rounded-xl border border-amber-500/40 bg-card p-5 text-card-foreground shadow-2xl"
          >
            <div className="flex items-start gap-3">
              <span className="inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full bg-amber-500/15 text-amber-600 dark:text-amber-400">
                <AlertTriangleIcon className="h-5 w-5" />
              </span>
              <div className="space-y-1">
                <h3 id={`${idPrefix}-orphan-title`} className="text-base font-semibold">
                  Move {pendingOrphanImpact.affectedCount} Orphaned{" "}
                  {pendingOrphanImpact.affectedCount === 1 ? "Card" : "Cards"} to Trash?
                </h3>
                <p className="text-sm text-muted-foreground">
                  Saving this edit will orphan the following active{" "}
                  {pendingOrphanImpact.affectedCount === 1 ? "Card" : "Cards"} and move{" "}
                  {pendingOrphanImpact.affectedCount === 1 ? "it" : "them"} to Trash. Restoring the
                  trigger before permanent purge reactivates each Card with its FSRS Scheduling
                  State intact.
                </p>
              </div>
            </div>

            <ul className="max-h-40 space-y-1 overflow-y-auto rounded-lg border border-border bg-muted/40 px-3 py-2 text-sm">
              {pendingOrphanImpact.affectedCards.map((card) => (
                <li key={card.cardId} className="font-medium text-foreground">
                  {card.templateName}
                </li>
              ))}
            </ul>

            <div className="flex flex-wrap justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={submitting}
                className="min-h-10"
                onClick={() => setPendingOrphanImpact(null)}
              >
                Keep editing
              </Button>
              <Button
                type="button"
                variant="destructive"
                disabled={submitting}
                className="min-h-10"
                onClick={() => void executeSubmit(true)}
              >
                {submitting ? "Saving..." : "Confirm & move to Trash"}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
