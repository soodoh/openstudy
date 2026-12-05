import {
  type CardSpec,
  cardRuntime,
  type PreparedCard,
  sanitizeNoteFields,
} from "@openstudy/card-runtime";
import { type NoteType, normalizeTag, normalizeTagList } from "@openstudy/domain";
import {
  type FormEvent,
  type KeyboardEvent,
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

export interface NoteComposerDeckOption {
  readonly id: string;
  readonly name: string;
  readonly path: string;
}

export interface NoteComposerDuplicateResult {
  readonly isDuplicate: boolean;
  readonly matchingCount: number;
}

export interface NoteComposerSubmitPayload {
  readonly noteTypeId: string;
  readonly deckId: string;
  readonly fields: Readonly<Record<string, string>>;
  readonly tags: readonly string[];
}

export interface NoteComposerSubmitResult {
  readonly noteId: string;
  readonly cardCount: number;
  readonly deckPath: string;
}

export interface StandardNoteComposerProps {
  readonly noteTypes: readonly NoteType[];
  readonly decks: readonly NoteComposerDeckOption[];
  readonly existingTags?: readonly string[];
  readonly initialNoteTypeId?: string;
  readonly initialDeckId?: string;
  readonly onCheckDuplicate?: (
    noteTypeId: string,
    sortFieldValue: string,
  ) => Promise<NoteComposerDuplicateResult> | NoteComposerDuplicateResult;
  readonly onSubmit: (payload: NoteComposerSubmitPayload) => Promise<NoteComposerSubmitResult>;
  readonly onClose?: () => void;
}

function resolveDefaultNoteType(
  standardTypes: readonly NoteType[],
  initialId?: string,
): NoteType | undefined {
  if (initialId) {
    const match = standardTypes.find((item) => item.id === initialId);
    if (match) return match;
  }
  return standardTypes.find((item) => item.builtInKind === "basic") ?? standardTypes[0];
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

export function StandardNoteComposer({
  noteTypes,
  decks,
  existingTags = [],
  initialNoteTypeId,
  initialDeckId,
  onCheckDuplicate,
  onSubmit,
  onClose,
}: StandardNoteComposerProps) {
  const idPrefix = useId();
  const supportedNoteTypes = useMemo(
    () => noteTypes.filter((item) => item.kind === "standard" || item.kind === "cloze"),
    [noteTypes],
  );

  const initialType = resolveDefaultNoteType(supportedNoteTypes, initialNoteTypeId);
  const [selectedNoteTypeId, setSelectedNoteTypeId] = useState<string>(initialType?.id ?? "");
  const [selectedDeckId, setSelectedDeckId] = useState<string>(
    (initialDeckId && decks.some((d) => d.id === initialDeckId) ? initialDeckId : decks[0]?.id) ??
      "",
  );
  const [fieldValues, setFieldValues] = useState<Record<string, string>>({});
  const [stickyByField, setStickyByField] = useState<Record<string, boolean>>(() =>
    buildStickyDefaults(initialType),
  );
  const [tags, setTags] = useState<string[]>([]);
  const [tagDraft, setTagDraft] = useState("");
  const [tagError, setTagError] = useState<string | null>(null);

  const [previewSide, setPreviewSide] = useState<CardStageSide>("front");
  const [activeCardIndex, setActiveCardIndex] = useState(0);
  const [generatedSpecs, setGeneratedSpecs] = useState<readonly CardSpec[]>([]);
  const [preparedCard, setPreparedCard] = useState<PreparedCard | null>(null);

  const [duplicateInfo, setDuplicateInfo] = useState<NoteComposerDuplicateResult>({
    isDuplicate: false,
    matchingCount: 0,
  });

  const [submitting, setSubmitting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const previewAudioRef = useRef<AudioPlayerDockHandle | null>(null);

  // Sync selectedDeckId only when initialDeckId changes or the current deck disappears
  const prevInitialDeckIdRef = useRef<string | undefined>(initialDeckId);
  useEffect(() => {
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
  }, [initialDeckId, decks, selectedDeckId]);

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

  // Compute sanitized fields + deterministic CardSpec[] + live PreparedCard preview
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
  }, [selectedNoteType, selectedDeck, sanitizedDraftFields, tags, activeCardIndex]);

  // Advisory duplicate check on the sort field (non-blocking)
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
      void Promise.resolve(onCheckDuplicate(selectedNoteType.id, sortFieldValue))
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
  }, [onCheckDuplicate, selectedNoteType, sortFieldValue]);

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

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setErrorMessage(null);
    setStatusMessage(null);

    if (!selectedNoteType || !selectedDeck) {
      setErrorMessage("Select a Note Type and Home Deck first.");
      return;
    }

    if (generatedSpecs.length === 0) {
      setErrorMessage("Cannot save a Note that generates zero Cards.");
      return;
    }

    // Include any uncommitted tag in the draft input if valid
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
        noteTypeId: selectedNoteType.id,
        deckId: selectedDeck.id,
        fields: sanitizedDraftFields,
        tags: effectiveTags,
      });

      const cardLabel = result.cardCount === 1 ? "1 Card" : `${result.cardCount} Cards`;
      setStatusMessage(`Added Note (${cardLabel}) to ${result.deckPath}.`);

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
      setErrorMessage(error instanceof Error ? error.message : "Could not add Note.");
    } finally {
      setSubmitting(false);
    }
  }

  const activeSpec =
    generatedSpecs[Math.min(activeCardIndex, Math.max(0, generatedSpecs.length - 1))];
  const cardCountText = generatedSpecs.length === 1 ? "1 card" : `${generatedSpecs.length} cards`;
  const previewAudioCues = preparedCard
    ? previewSide === "back"
      ? preparedCard.back.audio
      : preparedCard.front.audio
    : [];

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 id={`${idPrefix}-heading`} className="text-xl font-semibold tracking-tight">
            Add Note
          </h2>
          <p className="mt-0.5 text-sm text-muted-foreground">
            Create a Note and inspect its live sandboxed Card preview before saving.
          </p>
        </div>
        {onClose ? (
          <button
            type="button"
            aria-label="Close Add Note"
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

      <div className="grid gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,0.85fr)]">
        <form onSubmit={handleSubmit} className="space-y-4">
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

          <div className="space-y-3">
            {orderedFields.map((field) => {
              const fieldId = `${idPrefix}-field-${field.id}`;
              const isSticky = Boolean(stickyByField[field.name]);
              const isSort = sortField?.id === field.id;

              return (
                <div key={field.id} className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <label htmlFor={fieldId} className="text-sm font-medium text-foreground">
                        {field.name}
                      </label>
                      <span className="rounded bg-secondary px-1.5 py-0.5 text-[11px] text-muted-foreground">
                        {field.kind === "plain_text"
                          ? "Plain text"
                          : field.kind === "cloze_text"
                            ? "Cloze HTML"
                            : "Rich HTML"}
                      </span>
                    </div>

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
                  </div>

                  <textarea
                    id={fieldId}
                    rows={field.kind === "plain_text" ? 2 : 3}
                    dir={field.rtl ? "rtl" : "auto"}
                    value={fieldValues[field.name] ?? ""}
                    onChange={(event) => {
                      const val = event.target.value;
                      setFieldValues((prev) => ({ ...prev, [field.name]: val }));
                    }}
                    placeholder={
                      field.kind === "plain_text"
                        ? `Enter ${field.name}...`
                        : field.kind === "cloze_text"
                          ? `Enter ${field.name} (wrap deletions like {{c1::answer}} or {{c1::answer::hint}})...`
                          : `Enter ${field.name} (basic HTML allowed; scripts stripped on save)...`
                    }
                    className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />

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

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
            {onClose ? (
              <Button type="button" variant="outline" className="min-h-11" onClick={onClose}>
                Done
              </Button>
            ) : null}
            <Button
              type="submit"
              className="min-h-11"
              disabled={submitting || generatedSpecs.length === 0}
            >
              {submitting ? "Adding..." : "Add Note"}
            </Button>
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
                ? "No Cards generated yet. Add at least one cloze deletion such as {{c1::answer}} to preview and save this Note."
                : "No Cards generated yet. Fill in the required fields to preview and save this Note."}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
