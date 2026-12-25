import { extractMediaAssetIdsFromNoteType, formatMediaAssetUri } from "@openstudy/card-runtime";
import {
  type CardTemplate,
  type CardTemplateInput,
  DEFAULT_CLOZE_CARD_CSS,
  DEFAULT_STANDARD_CARD_CSS,
  type MediaAsset,
  type NoteFieldDefinition,
  type NoteFieldKind,
  type NoteType,
  type NoteTypeKind,
  type OrphanConfirmationImpact,
} from "@openstudy/domain";
import { type ChangeEvent, type FormEvent, useEffect, useMemo, useRef, useState } from "react";
import { useModalFocusTrap } from "../lib/focus-trap";
import { cn } from "../lib/utils";
import { Button } from "./button";
import { NoteTypeLivePreview, type NoteTypePreviewSampleNote } from "./note-type-editor-preview";

export type NoteTypeEditorSampleNote = NoteTypePreviewSampleNote;

export interface NoteTypeEditorDeckOption {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly isDefault: boolean;
}

export interface NoteTypeEditorUsageSummary {
  readonly noteTypeId: string;
  readonly activeNoteCount: number;
  readonly trashedNoteCount: number;
  readonly activeCardCount: number;
  readonly sampleNotes: readonly NoteTypeEditorSampleNote[];
}

export interface NoteTypeCreatePayload {
  readonly name: string;
  readonly kind: NoteTypeKind;
  readonly css: string;
  readonly fields: readonly NoteFieldDefinition[];
  readonly cardTemplates: readonly CardTemplateInput[];
}

export interface NoteTypeUpdatePayload {
  readonly noteTypeId: string;
  readonly name: string;
  readonly css: string;
  readonly fields: readonly NoteFieldDefinition[];
  readonly cardTemplates: readonly CardTemplateInput[];
  readonly confirmOrphanCards: boolean;
}

export type NoteTypeSaveResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code?: string;
      readonly error: string;
      readonly impact?: OrphanConfirmationImpact;
    };

export interface NoteTypeUploadMediaResult {
  readonly mediaAsset: MediaAsset;
  readonly uri: string;
  readonly url: string;
}

export interface NoteTypeEditorProps {
  readonly noteTypes: readonly NoteType[];
  readonly usageByNoteTypeId: Readonly<Record<string, NoteTypeEditorUsageSummary>>;
  readonly activeDecks: readonly NoteTypeEditorDeckOption[];
  readonly staticMediaAssets: readonly MediaAsset[];
  readonly mediaUrls?: Readonly<Record<string, string>>;
  readonly mediaMimeTypes?: Readonly<Record<string, string>>;
  readonly allowedMediaOrigin?: string | null;
  readonly initialSelectedNoteTypeId?: string;
  readonly onCreateNoteType: (
    payload: NoteTypeCreatePayload,
  ) => Promise<{ readonly noteTypeId: string }>;
  readonly onUpdateNoteType: (payload: NoteTypeUpdatePayload) => Promise<NoteTypeSaveResult>;
  readonly onDeleteNoteType: (noteTypeId: string) => Promise<void>;
  readonly onUploadStaticMediaAsset?: (file: File) => Promise<NoteTypeUploadMediaResult>;
  readonly onDeleteStaticMediaAsset?: (mediaAssetId: string) => Promise<void>;
}

type EditorTab = "templates" | "fields" | "media";

const FIELD_KIND_LABELS: Readonly<Record<NoteFieldKind, string>> = {
  rich_text: "Rich Text",
  plain_text: "Plain Text",
  cloze_text: "Cloze Text",
  image_occlusion: "Image Occlusion",
};

const NOTE_TYPE_KIND_LABELS: Readonly<Record<NoteTypeKind, string>> = {
  standard: "Standard",
  cloze: "Cloze",
  image_occlusion: "Image Occlusion",
  programmable: "Programmable",
};

function generateClientId(prefix: string): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return `${prefix}-${crypto.randomUUID()}`;
  }
  return `${prefix}-${Math.random().toString(36).slice(2)}-${Date.now().toString(36)}`;
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function buildNewNoteTypeDraft(name: string, kind: "standard" | "cloze"): NoteTypeCreatePayload {
  if (kind === "cloze") {
    return {
      name: name.trim(),
      kind: "cloze",
      css: DEFAULT_CLOZE_CARD_CSS,
      fields: [
        {
          id: generateClientId("fld"),
          name: "Text",
          kind: "cloze_text",
          ordinal: 0,
          sticky: false,
          rtl: false,
          isSortField: true,
        },
        {
          id: generateClientId("fld"),
          name: "Back Extra",
          kind: "rich_text",
          ordinal: 1,
          sticky: false,
          rtl: false,
        },
      ],
      cardTemplates: [
        {
          id: generateClientId("tpl"),
          name: "Cloze",
          ordinal: 0,
          frontTemplate: "{{cloze:Text}}",
          backTemplate: "{{cloze:Text}}<br>\n{{Back Extra}}",
          deckOverrideId: null,
        },
      ],
    };
  }

  return {
    name: name.trim(),
    kind: "standard",
    css: DEFAULT_STANDARD_CARD_CSS,
    fields: [
      {
        id: generateClientId("fld"),
        name: "Front",
        kind: "rich_text",
        ordinal: 0,
        sticky: false,
        rtl: false,
        isSortField: true,
      },
      {
        id: generateClientId("fld"),
        name: "Back",
        kind: "rich_text",
        ordinal: 1,
        sticky: false,
        rtl: false,
      },
    ],
    cardTemplates: [
      {
        id: generateClientId("tpl"),
        name: "Card 1",
        ordinal: 0,
        frontTemplate: "{{Front}}",
        backTemplate: "{{FrontSide}}\n\n<hr id=answer>\n\n{{Back}}",
        deckOverrideId: null,
      },
    ],
  };
}

function sanitizeFontFamilyName(filename: string): string {
  const stem = filename.replace(/\.[^.]+$/, "").replace(/[^A-Za-z0-9 _-]/g, "");
  return stem.trim() || "CustomCardFont";
}

function reindexFields(fields: readonly NoteFieldDefinition[]): NoteFieldDefinition[] {
  const hasSort = fields.some((f) => f.isSortField);
  return fields.map((field, index) => ({
    ...field,
    ordinal: index,
    isSortField: hasSort ? Boolean(field.isSortField) : index === 0,
  }));
}

function reindexTemplates(templates: readonly CardTemplate[]): CardTemplate[] {
  return templates.map((tpl, index) => ({
    ...tpl,
    ordinal: index,
  }));
}

function serializeDraftSnapshot(
  name: string,
  css: string,
  fields: readonly NoteFieldDefinition[],
  templates: readonly CardTemplate[],
): string {
  return JSON.stringify({
    name: name.trim(),
    css,
    fields: fields.map((f) => ({
      id: f.id,
      name: f.name.trim(),
      kind: f.kind,
      ordinal: f.ordinal,
      sticky: f.sticky,
      rtl: f.rtl,
      isSortField: Boolean(f.isSortField),
    })),
    cardTemplates: templates.map((t) => ({
      id: t.id,
      name: t.name.trim(),
      ordinal: t.ordinal,
      frontTemplate: t.frontTemplate,
      backTemplate: t.backTemplate,
      deckOverrideId: t.deckOverrideId,
    })),
  });
}

export function NoteTypeEditor({
  noteTypes,
  usageByNoteTypeId,
  activeDecks,
  staticMediaAssets,
  mediaUrls,
  mediaMimeTypes,
  allowedMediaOrigin,
  initialSelectedNoteTypeId,
  onCreateNoteType,
  onUpdateNoteType,
  onDeleteNoteType,
  onUploadStaticMediaAsset,
  onDeleteStaticMediaAsset,
}: NoteTypeEditorProps) {
  const [selectedId, setSelectedId] = useState<string>(
    initialSelectedNoteTypeId ?? noteTypes[0]?.id ?? "",
  );
  const [activeTab, setActiveTab] = useState<EditorTab>("templates");

  // Keep selectedId valid if Note Types list changes (e.g. after delete)
  useEffect(() => {
    if (noteTypes.length === 0) {
      setSelectedId("");
      return;
    }
    if (!noteTypes.some((nt) => nt.id === selectedId)) {
      setSelectedId(noteTypes[0]?.id ?? "");
    }
  }, [noteTypes, selectedId]);

  const selectedNoteType = useMemo(
    () => noteTypes.find((nt) => nt.id === selectedId) ?? null,
    [noteTypes, selectedId],
  );

  const selectedUsage: NoteTypeEditorUsageSummary = useMemo(
    () =>
      (selectedNoteType ? usageByNoteTypeId[selectedNoteType.id] : undefined) ?? {
        noteTypeId: selectedNoteType?.id ?? "",
        activeNoteCount: 0,
        trashedNoteCount: 0,
        activeCardCount: 0,
        sampleNotes: [],
      },
    [selectedNoteType, usageByNoteTypeId],
  );

  // Draft state for currently selected Note Type
  const [draftName, setDraftName] = useState("");
  const [draftCss, setDraftCss] = useState("");
  const [draftFields, setDraftFields] = useState<NoteFieldDefinition[]>([]);
  const [draftTemplates, setDraftTemplates] = useState<CardTemplate[]>([]);
  const [activeTemplateId, setActiveTemplateId] = useState<string>("");

  // Sync draft when switching Note Type or when the saved Note Type's updatedAt changes
  const syncedVersionRef = useRef<string>("");
  useEffect(() => {
    if (!selectedNoteType) {
      setDraftName("");
      setDraftCss("");
      setDraftFields([]);
      setDraftTemplates([]);
      setActiveTemplateId("");
      syncedVersionRef.current = "";
      return;
    }
    const versionKey = `${selectedNoteType.id}:${selectedNoteType.updatedAt}`;
    if (syncedVersionRef.current === versionKey) {
      return;
    }
    syncedVersionRef.current = versionKey;

    const sortedFields = reindexFields(
      [...selectedNoteType.fields].sort((a, b) => a.ordinal - b.ordinal),
    );
    const sortedTemplates = reindexTemplates(
      [...selectedNoteType.cardTemplates].sort((a, b) => a.ordinal - b.ordinal),
    );
    setDraftName(selectedNoteType.name);
    setDraftCss(selectedNoteType.css);
    setDraftFields(sortedFields);
    setDraftTemplates(sortedTemplates);
    setActiveTemplateId((prev) =>
      sortedTemplates.some((t) => t.id === prev) ? prev : (sortedTemplates[0]?.id ?? ""),
    );
  }, [selectedNoteType]);

  // Ensure activeTemplateId stays valid during template additions/removals
  useEffect(() => {
    if (draftTemplates.length === 0) {
      setActiveTemplateId("");
      return;
    }
    if (!draftTemplates.some((t) => t.id === activeTemplateId)) {
      setActiveTemplateId(draftTemplates[0]?.id ?? "");
    }
  }, [draftTemplates, activeTemplateId]);

  const activeTemplate = useMemo(
    () => draftTemplates.find((t) => t.id === activeTemplateId) ?? draftTemplates[0] ?? null,
    [draftTemplates, activeTemplateId],
  );

  // Modals & status feedback
  const [createDialogOpen, setCreateDialogOpen] = useState(false);
  const [newNoteTypeName, setNewNoteTypeName] = useState("");
  const [newNoteTypeKind, setNewNoteTypeKind] = useState<"standard" | "cloze">("standard");
  const [deleteConfirmOpen, setDeleteConfirmOpen] = useState(false);
  const [pendingOrphanImpact, setPendingOrphanImpact] = useState<OrphanConfirmationImpact | null>(
    null,
  );
  const [busy, setBusy] = useState(false);
  const [uploadingMedia, setUploadingMedia] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const createDialogRef = useRef<HTMLDivElement | null>(null);
  const deleteDialogRef = useRef<HTMLDivElement | null>(null);
  const orphanDialogRef = useRef<HTMLDivElement | null>(null);

  useModalFocusTrap({
    open: createDialogOpen,
    containerRef: createDialogRef,
    onClose: () => setCreateDialogOpen(false),
  });
  useModalFocusTrap({
    open: deleteConfirmOpen && Boolean(selectedNoteType),
    containerRef: deleteDialogRef,
    onClose: () => setDeleteConfirmOpen(false),
  });
  useModalFocusTrap({
    open: Boolean(pendingOrphanImpact),
    containerRef: orphanDialogRef,
    onClose: () => setPendingOrphanImpact(null),
  });

  const isDirty = useMemo(() => {
    if (!selectedNoteType) {
      return false;
    }
    const savedSnapshot = serializeDraftSnapshot(
      selectedNoteType.name,
      selectedNoteType.css,
      reindexFields([...selectedNoteType.fields].sort((a, b) => a.ordinal - b.ordinal)),
      reindexTemplates([...selectedNoteType.cardTemplates].sort((a, b) => a.ordinal - b.ordinal)),
    );
    const currentSnapshot = serializeDraftSnapshot(
      draftName,
      draftCss,
      draftFields,
      draftTemplates,
    );
    return savedSnapshot !== currentSnapshot;
  }, [selectedNoteType, draftName, draftCss, draftFields, draftTemplates]);

  const draftNoteType = useMemo<NoteType | null>(() => {
    if (!selectedNoteType) {
      return null;
    }
    return {
      ...selectedNoteType,
      name: draftName.trim() || selectedNoteType.name,
      css: draftCss,
      fields: draftFields,
      cardTemplates: draftTemplates,
    };
  }, [selectedNoteType, draftName, draftCss, draftFields, draftTemplates]);

  const referencedMediaIdsInDraft = useMemo(() => {
    if (!draftNoteType) {
      return new Set<string>();
    }
    return new Set(extractMediaAssetIdsFromNoteType(draftNoteType));
  }, [draftNoteType]);

  // Destructive impact warnings for field removals, kind changes, and template removals
  const destructiveWarnings = useMemo<string[]>(() => {
    if (!selectedNoteType) {
      return [];
    }
    const warnings: string[] = [];
    const totalNotes = selectedUsage.activeNoteCount + selectedUsage.trashedNoteCount;

    const draftFieldIds = new Set(draftFields.map((f) => f.id));
    const removedFields = selectedNoteType.fields.filter((f) => !draftFieldIds.has(f.id));
    if (removedFields.length > 0) {
      const names = removedFields.map((f) => `"${f.name}"`).join(", ");
      if (totalNotes > 0) {
        warnings.push(
          `Removing field${removedFields.length === 1 ? "" : "s"} ${names} will permanently drop their stored values across ${totalNotes} existing ${totalNotes === 1 ? "Note" : "Notes"} and may orphan Cards that rely on them.`,
        );
      } else {
        warnings.push(
          `Field${removedFields.length === 1 ? "" : "s"} ${names} removed. Make sure Card Templates do not still reference them.`,
        );
      }
    }

    if (totalNotes > 0) {
      const savedFieldById = new Map(selectedNoteType.fields.map((f) => [f.id, f]));
      const changedKindFields = draftFields.filter((f) => {
        const prev = savedFieldById.get(f.id);
        return prev !== undefined && prev.kind !== f.kind;
      });
      if (changedKindFields.length > 0) {
        const names = changedKindFields.map((f) => `"${f.name}"`).join(", ");
        warnings.push(
          `Changing field kind for ${names} re-sanitizes stored values across ${totalNotes} existing ${totalNotes === 1 ? "Note" : "Notes"} on save.`,
        );
      }
    }

    const draftTemplateIds = new Set(draftTemplates.map((t) => t.id));
    const removedTemplates = selectedNoteType.cardTemplates.filter(
      (t) => !draftTemplateIds.has(t.id),
    );
    if (removedTemplates.length > 0 && selectedUsage.activeNoteCount > 0) {
      const names = removedTemplates.map((t) => `"${t.name}"`).join(", ");
      warnings.push(
        `Removing Card Template${removedTemplates.length === 1 ? "" : "s"} ${names} will move matching active Cards to Trash as Orphaned Cards after confirmation.`,
      );
    }

    return warnings;
  }, [selectedNoteType, selectedUsage, draftFields, draftTemplates]);

  // Handlers
  const handleSelectNoteType = (noteTypeId: string) => {
    setErrorMessage(null);
    setStatusMessage(null);
    setPendingOrphanImpact(null);
    setSelectedId(noteTypeId);
  };

  const handleCreateSubmit = async (event: FormEvent) => {
    event.preventDefault();
    const trimmed = newNoteTypeName.trim();
    if (!trimmed) {
      setErrorMessage("Enter a name for the new Note Type.");
      return;
    }
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const payload = buildNewNoteTypeDraft(trimmed, newNoteTypeKind);
      const res = await onCreateNoteType(payload);
      setCreateDialogOpen(false);
      setNewNoteTypeName("");
      setSelectedId(res.noteTypeId);
      setStatusMessage(`Created Note Type "${trimmed}".`);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not create Note Type.");
    } finally {
      setBusy(false);
    }
  };

  const handleCloneSelected = async () => {
    if (!selectedNoteType) {
      return;
    }
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const cloneName = `${selectedNoteType.name} (Copy)`.slice(0, 120);
      const clonedFields: NoteFieldDefinition[] = reindexFields(
        [...selectedNoteType.fields]
          .sort((a, b) => a.ordinal - b.ordinal)
          .map((field) => ({
            ...field,
            id: generateClientId("fld"),
          })),
      );
      const clonedTemplates: CardTemplateInput[] = [...selectedNoteType.cardTemplates]
        .sort((a, b) => a.ordinal - b.ordinal)
        .map((tpl, index) => ({
          id: generateClientId("tpl"),
          name: tpl.name,
          ordinal: index,
          frontTemplate: tpl.frontTemplate,
          backTemplate: tpl.backTemplate,
          deckOverrideId: tpl.deckOverrideId,
        }));

      const res = await onCreateNoteType({
        name: cloneName,
        kind: selectedNoteType.kind,
        css: selectedNoteType.css,
        fields: clonedFields,
        cardTemplates: clonedTemplates,
      });
      setSelectedId(res.noteTypeId);
      setStatusMessage(`Cloned "${selectedNoteType.name}" as "${cloneName}".`);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not clone Note Type.");
    } finally {
      setBusy(false);
    }
  };

  const handleDeleteConfirm = async () => {
    if (!selectedNoteType) {
      return;
    }
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const deletedName = selectedNoteType.name;
      await onDeleteNoteType(selectedNoteType.id);
      setDeleteConfirmOpen(false);
      setStatusMessage(`Deleted Note Type "${deletedName}".`);
    } catch (error) {
      setDeleteConfirmOpen(false);
      setErrorMessage(error instanceof Error ? error.message : "Could not delete Note Type.");
    } finally {
      setBusy(false);
    }
  };

  const submitSave = async (confirmOrphanCards: boolean) => {
    if (!selectedNoteType) {
      return;
    }
    const trimmedName = draftName.trim();
    if (!trimmedName) {
      setErrorMessage("Note Type name cannot be empty.");
      return;
    }
    if (draftFields.length === 0) {
      setErrorMessage("A Note Type must define at least one field.");
      return;
    }
    if (draftTemplates.length === 0) {
      setErrorMessage("A Note Type must define at least one Card Template.");
      return;
    }

    setBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const result = await onUpdateNoteType({
        noteTypeId: selectedNoteType.id,
        name: trimmedName,
        css: draftCss,
        fields: reindexFields(draftFields),
        cardTemplates: reindexTemplates(draftTemplates).map((tpl) => ({
          id: tpl.id,
          name: tpl.name.trim() || `Card ${tpl.ordinal + 1}`,
          ordinal: tpl.ordinal,
          frontTemplate: tpl.frontTemplate,
          backTemplate: tpl.backTemplate,
          deckOverrideId: tpl.deckOverrideId,
        })),
        confirmOrphanCards,
      });

      if (!result.ok) {
        if (result.code === "ORPHAN_CONFIRMATION_REQUIRED" && result.impact) {
          setPendingOrphanImpact(result.impact);
          return;
        }
        setPendingOrphanImpact(null);
        setErrorMessage(result.error);
        return;
      }

      setPendingOrphanImpact(null);
      setStatusMessage(
        confirmOrphanCards
          ? `Saved "${trimmedName}" and moved Orphaned Cards to Trash.`
          : `Saved changes to "${trimmedName}".`,
      );
    } catch (error) {
      setPendingOrphanImpact(null);
      setErrorMessage(error instanceof Error ? error.message : "Could not save Note Type changes.");
    } finally {
      setBusy(false);
    }
  };

  const handleDiscardChanges = () => {
    if (!selectedNoteType) {
      return;
    }
    syncedVersionRef.current = "";
    const sortedFields = reindexFields(
      [...selectedNoteType.fields].sort((a, b) => a.ordinal - b.ordinal),
    );
    const sortedTemplates = reindexTemplates(
      [...selectedNoteType.cardTemplates].sort((a, b) => a.ordinal - b.ordinal),
    );
    setDraftName(selectedNoteType.name);
    setDraftCss(selectedNoteType.css);
    setDraftFields(sortedFields);
    setDraftTemplates(sortedTemplates);
    setActiveTemplateId(sortedTemplates[0]?.id ?? "");
    setPendingOrphanImpact(null);
    setErrorMessage(null);
    setStatusMessage("Discarded unsaved changes.");
  };

  // Field mutations
  const handleAddField = () => {
    const existingLower = new Set(draftFields.map((f) => f.name.trim().toLowerCase()));
    let num = draftFields.length + 1;
    while (existingLower.has(`field ${num}`)) {
      num += 1;
    }
    const nextField: NoteFieldDefinition = {
      id: generateClientId("fld"),
      name: `Field ${num}`,
      kind: "rich_text",
      ordinal: draftFields.length,
      sticky: false,
      rtl: false,
      isSortField: false,
    };
    setDraftFields((prev) => reindexFields([...prev, nextField]));
  };

  const handleUpdateField = (
    fieldId: string,
    patch: Partial<Omit<NoteFieldDefinition, "id" | "ordinal">>,
  ) => {
    setDraftFields((prev) =>
      reindexFields(
        prev.map((field) => {
          if (patch.isSortField === true) {
            return field.id === fieldId
              ? { ...field, ...patch, isSortField: true }
              : { ...field, isSortField: false };
          }
          return field.id === fieldId ? { ...field, ...patch } : field;
        }),
      ),
    );
  };

  const handleMoveField = (index: number, direction: -1 | 1) => {
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= draftFields.length) {
      return;
    }
    setDraftFields((prev) => {
      const next = [...prev];
      const [item] = next.splice(index, 1);
      if (item) {
        next.splice(targetIndex, 0, item);
      }
      return reindexFields(next);
    });
  };

  const handleRemoveField = (fieldId: string) => {
    if (draftFields.length <= 1) {
      return;
    }
    setDraftFields((prev) => reindexFields(prev.filter((f) => f.id !== fieldId)));
  };

  // Card Template mutations
  const canManageMultipleTemplates = selectedNoteType?.kind === "standard";

  const handleAddTemplate = () => {
    if (!selectedNoteType || !canManageMultipleTemplates) {
      return;
    }
    const firstField = draftFields[0]?.name ?? "Front";
    const secondField = draftFields[1]?.name ?? firstField;
    const nextNum = draftTemplates.length + 1;
    const newTemplate: CardTemplate = {
      id: generateClientId("tpl"),
      noteTypeId: selectedNoteType.id,
      name: `Card ${nextNum}`,
      ordinal: draftTemplates.length,
      frontTemplate: `{{${secondField}}}`,
      backTemplate: `{{FrontSide}}\n\n<hr id=answer>\n\n{{${firstField}}}`,
      deckOverrideId: null,
    };
    setDraftTemplates((prev) => reindexTemplates([...prev, newTemplate]));
    setActiveTemplateId(newTemplate.id);
  };

  const handleUpdateActiveTemplate = (
    patch: Partial<
      Pick<CardTemplate, "name" | "frontTemplate" | "backTemplate" | "deckOverrideId">
    >,
  ) => {
    if (!activeTemplate) {
      return;
    }
    setDraftTemplates((prev) =>
      prev.map((tpl) => (tpl.id === activeTemplate.id ? { ...tpl, ...patch } : tpl)),
    );
  };

  const handleMoveTemplate = (index: number, direction: -1 | 1) => {
    if (!canManageMultipleTemplates) {
      return;
    }
    const targetIndex = index + direction;
    if (targetIndex < 0 || targetIndex >= draftTemplates.length) {
      return;
    }
    setDraftTemplates((prev) => {
      const next = [...prev];
      const [item] = next.splice(index, 1);
      if (item) {
        next.splice(targetIndex, 0, item);
      }
      return reindexTemplates(next);
    });
  };

  const handleRemoveTemplate = (templateId: string) => {
    if (!canManageMultipleTemplates || draftTemplates.length <= 1) {
      return;
    }
    setDraftTemplates((prev) => reindexTemplates(prev.filter((tpl) => tpl.id !== templateId)));
  };

  const appendToFrontTemplate = (snippet: string) => {
    if (!activeTemplate) return;
    handleUpdateActiveTemplate({
      frontTemplate: activeTemplate.frontTemplate
        ? `${activeTemplate.frontTemplate}\n${snippet}`
        : snippet,
    });
  };

  const appendToBackTemplate = (snippet: string) => {
    if (!activeTemplate) return;
    handleUpdateActiveTemplate({
      backTemplate: activeTemplate.backTemplate
        ? `${activeTemplate.backTemplate}\n${snippet}`
        : snippet,
    });
  };

  const appendToSharedCss = (snippet: string) => {
    setDraftCss((prev) => (prev.trim().length > 0 ? `${prev}\n\n${snippet}` : snippet));
  };

  // Static template Media Asset upload & delete
  const handleFileSelected = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file || !onUploadStaticMediaAsset) {
      return;
    }
    setUploadingMedia(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      const uploaded = await onUploadStaticMediaAsset(file);
      setStatusMessage(
        `Uploaded static template Media Asset "${uploaded.mediaAsset.originalFilename}" (${uploaded.uri}). Insert it into CSS or a Card Template and save to pin it.`,
      );
    } catch (error) {
      setErrorMessage(
        error instanceof Error ? error.message : "Could not upload static template Media Asset.",
      );
    } finally {
      setUploadingMedia(false);
    }
  };

  const handleDeleteMediaAsset = async (asset: MediaAsset) => {
    if (!onDeleteStaticMediaAsset) {
      return;
    }
    setBusy(true);
    setErrorMessage(null);
    setStatusMessage(null);
    try {
      await onDeleteStaticMediaAsset(asset.id);
      setStatusMessage(`Deleted static template Media Asset "${asset.originalFilename}".`);
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : "Could not delete Media Asset.");
    } finally {
      setBusy(false);
    }
  };

  const activeTemplateIndex = activeTemplate
    ? draftTemplates.findIndex((t) => t.id === activeTemplate.id)
    : -1;

  return (
    <div className="space-y-5" data-testid="note-type-editor">
      {/* Page Header */}
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight text-foreground">Note Types</h1>
          <p className="text-sm text-muted-foreground">
            Customize per-User field schemas, Card Templates, shared CSS, Home Deck overrides, and
            static template Media Assets with live sandboxed previews.
          </p>
        </div>
        <Button
          type="button"
          data-testid="create-note-type-button"
          onClick={() => {
            setErrorMessage(null);
            setCreateDialogOpen(true);
          }}
        >
          + New Note Type
        </Button>
      </header>

      {/* Status & Error Banners */}
      {statusMessage ? (
        <div
          role="status"
          data-testid="note-type-status"
          className="rounded-lg border border-emerald-500/40 bg-emerald-500/10 px-4 py-2.5 text-sm text-emerald-900 dark:text-emerald-200"
        >
          {statusMessage}
        </div>
      ) : null}
      {errorMessage ? (
        <div
          role="alert"
          data-testid="note-type-error"
          className="rounded-lg border border-destructive/40 bg-destructive/10 px-4 py-2.5 text-sm text-destructive-text"
        >
          {errorMessage}
        </div>
      ) : null}

      {/* Main Layout: Note Type List + Editor Panel */}
      <div className="grid gap-5 lg:grid-cols-[260px_minmax(0,1fr)]">
        {/* Left List */}
        <aside
          aria-label="Collection Note Types"
          className="space-y-2 rounded-xl border border-border bg-card p-3 text-card-foreground shadow-xs"
        >
          <div className="flex items-center justify-between px-1">
            <h2 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              Your Note Types ({noteTypes.length})
            </h2>
          </div>
          {noteTypes.length === 0 ? (
            <p className="px-2 py-6 text-center text-xs text-muted-foreground">
              No Note Types yet. Create one to start authoring Notes.
            </p>
          ) : (
            <ul className="space-y-1" data-testid="note-type-list">
              {noteTypes.map((nt) => {
                const usage = usageByNoteTypeId[nt.id];
                const activeCount = usage?.activeNoteCount ?? 0;
                const trashedCount = usage?.trashedNoteCount ?? 0;
                const selected = nt.id === selectedNoteType?.id;
                return (
                  <li key={nt.id}>
                    <button
                      type="button"
                      data-testid={`note-type-item-${nt.id}`}
                      data-note-type-name={nt.name}
                      aria-current={selected ? "true" : undefined}
                      onClick={() => handleSelectNoteType(nt.id)}
                      className={cn(
                        "flex min-h-12 w-full flex-col items-start gap-1 rounded-lg border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                        selected
                          ? "border-primary/40 bg-accent text-accent-foreground"
                          : "border-transparent hover:bg-muted/60",
                      )}
                    >
                      <div className="flex w-full items-center justify-between gap-2">
                        <span className="truncate text-sm font-medium">{nt.name}</span>
                        <span className="shrink-0 rounded bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-secondary-foreground">
                          {NOTE_TYPE_KIND_LABELS[nt.kind]}
                        </span>
                      </div>
                      <span className="text-[11px] text-muted-foreground">
                        {nt.fields.length} {nt.fields.length === 1 ? "field" : "fields"} ·{" "}
                        {nt.cardTemplates.length}{" "}
                        {nt.cardTemplates.length === 1 ? "template" : "templates"} · {activeCount}{" "}
                        {activeCount === 1 ? "note" : "notes"}
                        {trashedCount > 0 ? ` (${trashedCount} in Trash)` : ""}
                      </span>
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </aside>

        {/* Right Editor & Preview Column */}
        {selectedNoteType && draftNoteType ? (
          <div className="min-w-0 space-y-5">
            {/* Note Type Header Bar */}
            <section className="space-y-4 rounded-xl border border-border bg-card p-4 text-card-foreground shadow-xs">
              <div className="flex flex-wrap items-end justify-between gap-3">
                <label className="min-w-[220px] flex-1 space-y-1">
                  <span className="text-xs font-medium text-muted-foreground">
                    Note Type name ({NOTE_TYPE_KIND_LABELS[selectedNoteType.kind]})
                  </span>
                  <input
                    type="text"
                    data-testid="note-type-name-input"
                    value={draftName}
                    maxLength={120}
                    onChange={(event) => setDraftName(event.target.value)}
                    className="min-h-10 w-full rounded-md border border-input bg-background px-3 text-sm font-medium text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  />
                </label>

                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-testid="clone-note-type-button"
                    disabled={busy}
                    onClick={() => void handleCloneSelected()}
                  >
                    Clone
                  </Button>
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    data-testid="delete-note-type-button"
                    className="text-destructive-text"
                    disabled={busy}
                    onClick={() => {
                      setErrorMessage(null);
                      setDeleteConfirmOpen(true);
                    }}
                  >
                    Delete
                  </Button>
                  {isDirty ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={handleDiscardChanges}
                    >
                      Discard
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    size="sm"
                    data-testid="save-note-type-button"
                    disabled={busy || !isDirty}
                    onClick={() => void submitSave(false)}
                  >
                    {busy ? "Saving…" : "Save changes"}
                  </Button>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3 text-xs text-muted-foreground">
                <span data-testid="note-type-usage-summary">
                  {selectedUsage.activeNoteCount} active{" "}
                  {selectedUsage.activeNoteCount === 1 ? "Note" : "Notes"} ·{" "}
                  {selectedUsage.activeCardCount} active{" "}
                  {selectedUsage.activeCardCount === 1 ? "Card" : "Cards"}
                  {selectedUsage.trashedNoteCount > 0
                    ? ` · ${selectedUsage.trashedNoteCount} trashed ${selectedUsage.trashedNoteCount === 1 ? "Note" : "Notes"}`
                    : ""}
                </span>
                {isDirty ? (
                  <span className="font-medium text-amber-700 dark:text-amber-300">
                    Unsaved changes
                  </span>
                ) : (
                  <span>All changes saved</span>
                )}
              </div>

              {/* Destructive Impact Warnings */}
              {destructiveWarnings.length > 0 ? (
                <div
                  role="status"
                  data-testid="destructive-impact-warnings"
                  className="space-y-1 rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2.5 text-xs text-amber-900 dark:text-amber-200"
                >
                  <p className="font-semibold">Destructive edit impact warning</p>
                  <ul className="list-disc space-y-1 pl-4">
                    {destructiveWarnings.map((warning) => (
                      <li key={warning}>{warning}</li>
                    ))}
                  </ul>
                </div>
              ) : null}

              {/* Editor Tabs */}
              <div
                role="tablist"
                aria-label="Note Type editor sections"
                className="flex flex-wrap gap-1 border-b border-border pb-2"
              >
                {(
                  [
                    {
                      id: "templates",
                      label: `Card Templates & CSS (${draftTemplates.length})`,
                    },
                    {
                      id: "fields",
                      label: `Fields (${draftFields.length})`,
                    },
                    {
                      id: "media",
                      label: `Static Media Assets (${staticMediaAssets.length})`,
                    },
                  ] as const
                ).map((tab) => (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    data-testid={`editor-tab-${tab.id}`}
                    aria-selected={activeTab === tab.id}
                    onClick={() => setActiveTab(tab.id)}
                    className={cn(
                      "min-h-10 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      activeTab === tab.id
                        ? "bg-primary text-primary-foreground"
                        : "bg-muted/60 text-muted-foreground hover:bg-muted hover:text-foreground",
                    )}
                  >
                    {tab.label}
                  </button>
                ))}
              </div>

              {/* TAB 1: Card Templates & Shared CSS */}
              {activeTab === "templates" ? (
                <div className="space-y-4" data-testid="templates-panel">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {draftTemplates.map((tpl, index) => (
                        <button
                          key={tpl.id}
                          type="button"
                          data-testid={`template-tab-${index}`}
                          aria-pressed={activeTemplate?.id === tpl.id}
                          onClick={() => setActiveTemplateId(tpl.id)}
                          className={cn(
                            "min-h-9 rounded-md border px-3 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                            activeTemplate?.id === tpl.id
                              ? "border-primary bg-primary/10 text-foreground"
                              : "border-border bg-background text-muted-foreground hover:text-foreground",
                          )}
                        >
                          {index + 1}. {tpl.name || `Card ${index + 1}`}
                        </button>
                      ))}
                    </div>

                    {canManageMultipleTemplates ? (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-testid="add-template-button"
                          onClick={handleAddTemplate}
                        >
                          + Add Card Template
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          aria-label="Move template earlier"
                          disabled={activeTemplateIndex <= 0}
                          onClick={() => handleMoveTemplate(activeTemplateIndex, -1)}
                        >
                          ←
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          aria-label="Move template later"
                          disabled={
                            activeTemplateIndex === -1 ||
                            activeTemplateIndex >= draftTemplates.length - 1
                          }
                          onClick={() => handleMoveTemplate(activeTemplateIndex, 1)}
                        >
                          →
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="sm"
                          data-testid="remove-template-button"
                          className="text-destructive-text"
                          disabled={draftTemplates.length <= 1 || !activeTemplate}
                          onClick={() => activeTemplate && handleRemoveTemplate(activeTemplate.id)}
                        >
                          Remove template
                        </Button>
                      </div>
                    ) : (
                      <p className="text-xs text-muted-foreground">
                        {selectedNoteType.kind === "cloze"
                          ? "Cloze Note Types generate one Card per cloze ordinal (c1, c2, …) from a single Card Template."
                          : "Card Template count is managed by this Note Type kind."}
                      </p>
                    )}
                  </div>

                  {activeTemplate ? (
                    <div className="space-y-4">
                      <div className="grid gap-3 sm:grid-cols-2">
                        <label className="space-y-1 text-xs">
                          <span className="font-medium text-foreground">Card Template name</span>
                          <input
                            type="text"
                            data-testid="template-name-input"
                            value={activeTemplate.name}
                            onChange={(event) =>
                              handleUpdateActiveTemplate({ name: event.target.value })
                            }
                            className="min-h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          />
                        </label>

                        <label className="space-y-1 text-xs">
                          <span className="font-medium text-foreground">
                            Home Deck override (optional)
                          </span>
                          <select
                            data-testid="template-deck-override-select"
                            value={activeTemplate.deckOverrideId ?? ""}
                            onChange={(event) =>
                              handleUpdateActiveTemplate({
                                deckOverrideId: event.target.value ? event.target.value : null,
                              })
                            }
                            className="min-h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            <option value="">None (use Note&apos;s Home Deck)</option>
                            {activeDecks.map((deck) => (
                              <option key={deck.id} value={deck.id}>
                                {deck.path}
                              </option>
                            ))}
                          </select>
                        </label>
                      </div>

                      {/* Front HTML */}
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label
                            htmlFor="front-template-editor"
                            className="text-xs font-medium text-foreground"
                          >
                            Front Template HTML (unsanitized, sandbox-isolated)
                          </label>
                          <div className="flex flex-wrap gap-1">
                            {draftFields.map((field) => {
                              const token =
                                selectedNoteType.kind === "cloze" && field.kind === "cloze_text"
                                  ? `{{cloze:${field.name}}}`
                                  : `{{${field.name}}}`;
                              return (
                                <button
                                  key={field.id}
                                  type="button"
                                  onClick={() => appendToFrontTemplate(token)}
                                  className="rounded border border-border bg-muted/60 px-2 py-0.5 font-mono text-[11px] text-foreground hover:bg-muted"
                                >
                                  + {token}
                                </button>
                              );
                            })}
                          </div>
                        </div>
                        <textarea
                          id="front-template-editor"
                          data-testid="front-template-textarea"
                          rows={5}
                          value={activeTemplate.frontTemplate}
                          onChange={(event) =>
                            handleUpdateActiveTemplate({ frontTemplate: event.target.value })
                          }
                          spellCheck={false}
                          className="w-full rounded-md border border-input bg-background p-3 font-mono text-xs leading-relaxed text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        />
                      </div>

                      {/* Back HTML */}
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label
                            htmlFor="back-template-editor"
                            className="text-xs font-medium text-foreground"
                          >
                            Back Template HTML (unsanitized, sandbox-isolated)
                          </label>
                          <div className="flex flex-wrap gap-1">
                            <button
                              type="button"
                              onClick={() => appendToBackTemplate("{{FrontSide}}")}
                              className="rounded border border-border bg-muted/60 px-2 py-0.5 font-mono text-[11px] text-foreground hover:bg-muted"
                            >
                              + {"{{FrontSide}}"}
                            </button>
                            <button
                              type="button"
                              onClick={() => appendToBackTemplate("<hr id=answer>")}
                              className="rounded border border-border bg-muted/60 px-2 py-0.5 font-mono text-[11px] text-foreground hover:bg-muted"
                            >
                              + {"<hr id=answer>"}
                            </button>
                            {draftFields.map((field) => (
                              <button
                                key={field.id}
                                type="button"
                                onClick={() => appendToBackTemplate(`{{${field.name}}}`)}
                                className="rounded border border-border bg-muted/60 px-2 py-0.5 font-mono text-[11px] text-foreground hover:bg-muted"
                              >
                                + {`{{${field.name}}}`}
                              </button>
                            ))}
                          </div>
                        </div>
                        <textarea
                          id="back-template-editor"
                          data-testid="back-template-textarea"
                          rows={6}
                          value={activeTemplate.backTemplate}
                          onChange={(event) =>
                            handleUpdateActiveTemplate({ backTemplate: event.target.value })
                          }
                          spellCheck={false}
                          className="w-full rounded-md border border-input bg-background p-3 font-mono text-xs leading-relaxed text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        />
                      </div>

                      {/* Shared CSS */}
                      <div className="space-y-1.5">
                        <label
                          htmlFor="shared-css-editor"
                          className="block text-xs font-medium text-foreground"
                        >
                          Shared Card CSS (applies to all Card Templates in this Note Type; use{" "}
                          <code className="rounded bg-muted px-1">.nightMode</code> for dark styles)
                        </label>
                        <textarea
                          id="shared-css-editor"
                          data-testid="shared-css-textarea"
                          rows={6}
                          value={draftCss}
                          onChange={(event) => setDraftCss(event.target.value)}
                          spellCheck={false}
                          className="w-full rounded-md border border-input bg-background p-3 font-mono text-xs leading-relaxed text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        />
                      </div>
                    </div>
                  ) : null}
                </div>
              ) : null}

              {/* TAB 2: Fields Configuration */}
              {activeTab === "fields" ? (
                <div className="space-y-3" data-testid="fields-panel">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-xs text-muted-foreground">
                      Configure field names, kinds, sort field, default sticky state, and RTL
                      direction. Renaming a field preserves existing Note values.
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      data-testid="add-field-button"
                      onClick={handleAddField}
                    >
                      + Add field
                    </Button>
                  </div>

                  <div className="space-y-2">
                    {draftFields.map((field, index) => (
                      <div
                        key={field.id}
                        data-testid={`field-row-${index}`}
                        className="rounded-lg border border-border bg-background/60 p-3"
                      >
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="w-6 text-center font-mono text-xs text-muted-foreground">
                            {index + 1}
                          </span>
                          <input
                            type="text"
                            aria-label={`Field ${index + 1} name`}
                            data-testid={`field-name-input-${index}`}
                            value={field.name}
                            maxLength={120}
                            onChange={(event) =>
                              handleUpdateField(field.id, { name: event.target.value })
                            }
                            className="min-h-9 min-w-[160px] flex-1 rounded-md border border-input bg-background px-2.5 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          />
                          <select
                            aria-label={`Field ${index + 1} kind`}
                            data-testid={`field-kind-select-${index}`}
                            value={field.kind}
                            onChange={(event) =>
                              handleUpdateField(field.id, {
                                kind: event.target.value as NoteFieldKind,
                              })
                            }
                            className="min-h-9 rounded-md border border-input bg-background px-2.5 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                          >
                            {(Object.keys(FIELD_KIND_LABELS) as NoteFieldKind[]).map((kind) => (
                              <option key={kind} value={kind}>
                                {FIELD_KIND_LABELS[kind]}
                              </option>
                            ))}
                          </select>

                          <div className="flex items-center gap-1">
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              aria-label={`Move ${field.name} up`}
                              disabled={index === 0}
                              onClick={() => handleMoveField(index, -1)}
                            >
                              ↑
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              aria-label={`Move ${field.name} down`}
                              disabled={index === draftFields.length - 1}
                              onClick={() => handleMoveField(index, 1)}
                            >
                              ↓
                            </Button>
                            <Button
                              type="button"
                              variant="outline"
                              size="sm"
                              data-testid={`remove-field-button-${index}`}
                              aria-label={`Remove ${field.name}`}
                              className="text-destructive-text"
                              disabled={draftFields.length <= 1}
                              onClick={() => handleRemoveField(field.id)}
                            >
                              Remove
                            </Button>
                          </div>
                        </div>

                        <div className="mt-2.5 flex flex-wrap items-center gap-4 pl-8 text-xs text-muted-foreground">
                          <label className="inline-flex cursor-pointer items-center gap-1.5">
                            <input
                              type="radio"
                              name={`sort-field-${selectedNoteType.id}`}
                              data-testid={`field-sort-radio-${index}`}
                              checked={Boolean(field.isSortField)}
                              onChange={() => handleUpdateField(field.id, { isSortField: true })}
                            />
                            <span>Sort field</span>
                          </label>
                          <label className="inline-flex cursor-pointer items-center gap-1.5">
                            <input
                              type="checkbox"
                              data-testid={`field-sticky-checkbox-${index}`}
                              checked={field.sticky}
                              onChange={(event) =>
                                handleUpdateField(field.id, { sticky: event.target.checked })
                              }
                            />
                            <span>Default sticky</span>
                          </label>
                          <label className="inline-flex cursor-pointer items-center gap-1.5">
                            <input
                              type="checkbox"
                              data-testid={`field-rtl-checkbox-${index}`}
                              checked={field.rtl}
                              onChange={(event) =>
                                handleUpdateField(field.id, { rtl: event.target.checked })
                              }
                            />
                            <span>Right-to-left (RTL)</span>
                          </label>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              ) : null}

              {/* TAB 3: Static Template Media Assets */}
              {activeTab === "media" ? (
                <div className="space-y-4" data-testid="static-media-panel">
                  <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-dashed border-border bg-muted/30 p-3">
                    <div className="space-y-0.5 text-xs">
                      <p className="font-medium text-foreground">
                        Upload static template Media Assets (fonts, backgrounds, decorative icons,
                        audio)
                      </p>
                      <p className="text-muted-foreground">
                        Stored privately as{" "}
                        <code className="rounded bg-muted px-1">openstudy-media://&lt;id&gt;</code>,
                        marked as static template assets for{" "}
                        <code className="rounded bg-muted px-1">_</code>-prefix .apkg export, and
                        automatically pinned against unused-media GC while referenced.
                      </p>
                    </div>
                    {onUploadStaticMediaAsset ? (
                      <div>
                        <input
                          ref={fileInputRef}
                          type="file"
                          data-testid="static-media-file-input"
                          accept="image/png,image/jpeg,image/gif,image/webp,image/avif,image/bmp,audio/*,video/mp4,video/webm,video/ogg,.woff2,.woff,.ttf,.otf,font/*"
                          onChange={(event) => void handleFileSelected(event)}
                          className="sr-only"
                        />
                        <Button
                          type="button"
                          size="sm"
                          data-testid="upload-static-media-button"
                          disabled={uploadingMedia}
                          onClick={() => fileInputRef.current?.click()}
                        >
                          {uploadingMedia ? "Uploading…" : "Upload Media Asset"}
                        </Button>
                      </div>
                    ) : null}
                  </div>

                  {staticMediaAssets.length === 0 ? (
                    <p className="py-6 text-center text-xs text-muted-foreground">
                      No static template Media Assets uploaded yet.
                    </p>
                  ) : (
                    <ul className="space-y-2" data-testid="static-media-list">
                      {staticMediaAssets.map((asset) => {
                        const uri = formatMediaAssetUri(asset.id);
                        const signedUrl = mediaUrls?.[asset.id];
                        const isImage = asset.mimeType.startsWith("image/");
                        const isFont = asset.mimeType.startsWith("font/");
                        const isAudioOrVideo =
                          asset.mimeType.startsWith("audio/") ||
                          asset.mimeType.startsWith("video/");
                        const isPinnedInDraft = referencedMediaIdsInDraft.has(asset.id);

                        return (
                          <li
                            key={asset.id}
                            data-testid={`static-media-item-${asset.id}`}
                            className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-background/70 p-3"
                          >
                            <div className="flex min-w-0 items-center gap-3">
                              {isImage && signedUrl ? (
                                <img
                                  src={signedUrl}
                                  alt={asset.originalFilename}
                                  className="h-11 w-11 shrink-0 rounded-md border border-border object-cover"
                                />
                              ) : (
                                <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-md border border-border bg-muted font-mono text-[10px] font-semibold uppercase text-muted-foreground">
                                  {isFont ? "FONT" : isAudioOrVideo ? "AV" : "FILE"}
                                </div>
                              )}
                              <div className="min-w-0 space-y-0.5 text-xs">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="truncate font-medium text-foreground">
                                    {asset.originalFilename}
                                  </span>
                                  {asset.isStaticTemplateAsset ? (
                                    <span className="rounded bg-secondary px-1.5 py-0.5 text-[10px] font-medium text-secondary-foreground">
                                      Static (_export)
                                    </span>
                                  ) : null}
                                  {isPinnedInDraft ? (
                                    <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-[10px] font-medium text-emerald-800 dark:text-emerald-200">
                                      Pinned in Note Type
                                    </span>
                                  ) : null}
                                </div>
                                <p className="truncate font-mono text-[11px] text-muted-foreground">
                                  {uri} · {asset.mimeType} · {formatByteSize(asset.byteSize)}
                                </p>
                              </div>
                            </div>

                            <div className="flex flex-wrap items-center gap-1.5">
                              {isImage ? (
                                <>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    data-testid={`insert-front-media-${asset.id}`}
                                    onClick={() => {
                                      appendToFrontTemplate(
                                        `<img src="${uri}" alt="${asset.originalFilename.replace(/"/g, "")}">`,
                                      );
                                      setActiveTab("templates");
                                    }}
                                  >
                                    Insert Front
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    data-testid={`insert-back-media-${asset.id}`}
                                    onClick={() => {
                                      appendToBackTemplate(
                                        `<img src="${uri}" alt="${asset.originalFilename.replace(/"/g, "")}">`,
                                      );
                                      setActiveTab("templates");
                                    }}
                                  >
                                    Insert Back
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    data-testid={`insert-css-media-${asset.id}`}
                                    onClick={() => {
                                      appendToSharedCss(
                                        `.card {\n  background-image: url("${uri}");\n  background-repeat: no-repeat;\n  background-position: top right;\n}`,
                                      );
                                      setActiveTab("templates");
                                    }}
                                  >
                                    Insert CSS
                                  </Button>
                                </>
                              ) : isFont ? (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  data-testid={`insert-css-media-${asset.id}`}
                                  onClick={() => {
                                    const family = sanitizeFontFamilyName(asset.originalFilename);
                                    appendToSharedCss(
                                      `@font-face {\n  font-family: "${family}";\n  src: url("${uri}");\n}\n.card {\n  font-family: "${family}", system-ui, sans-serif;\n}`,
                                    );
                                    setActiveTab("templates");
                                  }}
                                >
                                  Insert @font-face (CSS)
                                </Button>
                              ) : isAudioOrVideo ? (
                                <>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    data-testid={`insert-front-media-${asset.id}`}
                                    onClick={() => {
                                      appendToFrontTemplate(`[sound:${uri}]`);
                                      setActiveTab("templates");
                                    }}
                                  >
                                    Insert [sound:] Front
                                  </Button>
                                  <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    data-testid={`insert-back-media-${asset.id}`}
                                    onClick={() => {
                                      appendToBackTemplate(`[sound:${uri}]`);
                                      setActiveTab("templates");
                                    }}
                                  >
                                    Insert [sound:] Back
                                  </Button>
                                </>
                              ) : null}

                              {onDeleteStaticMediaAsset ? (
                                <Button
                                  type="button"
                                  variant="outline"
                                  size="sm"
                                  className="text-destructive-text"
                                  disabled={busy}
                                  onClick={() => void handleDeleteMediaAsset(asset)}
                                >
                                  Delete
                                </Button>
                              ) : null}
                            </div>
                          </li>
                        );
                      })}
                    </ul>
                  )}
                </div>
              ) : null}
            </section>

            {/* Always-Visible Live Side-by-Side Front/Back Preview & Template Diagnostics */}
            <NoteTypeLivePreview
              draftNoteType={draftNoteType}
              savedFields={selectedNoteType.fields}
              activeTemplate={activeTemplate}
              sampleNotes={selectedUsage.sampleNotes}
              mediaUrls={mediaUrls}
              mediaMimeTypes={mediaMimeTypes}
              allowedMediaOrigin={allowedMediaOrigin}
            />
          </div>
        ) : null}
      </div>

      {/* Create Note Type Dialog */}
      {createDialogOpen ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <button
            type="button"
            tabIndex={-1}
            aria-label="Close create Note Type backdrop"
            onClick={() => setCreateDialogOpen(false)}
            className="fixed inset-0 bg-black/50"
          />
          <div
            ref={createDialogRef}
            role="dialog"
            aria-modal="true"
            aria-label="Create Note Type"
            data-testid="create-note-type-dialog"
            className="relative z-10 w-full max-w-md space-y-4 rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl"
          >
            <h2 className="text-base font-semibold">Create Note Type</h2>
            <form onSubmit={(event) => void handleCreateSubmit(event)} className="space-y-4">
              <label className="block space-y-1 text-xs">
                <span className="font-medium text-foreground">Name</span>
                <input
                  type="text"
                  data-testid="new-note-type-name-input"
                  value={newNoteTypeName}
                  maxLength={120}
                  placeholder="e.g. Vocabulary, Medical Cloze"
                  onChange={(event) => setNewNoteTypeName(event.target.value)}
                  className="min-h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                />
              </label>

              <label className="block space-y-1 text-xs">
                <span className="font-medium text-foreground">Kind</span>
                <select
                  data-testid="new-note-type-kind-select"
                  value={newNoteTypeKind}
                  onChange={(event) =>
                    setNewNoteTypeKind(event.target.value as "standard" | "cloze")
                  }
                  className="min-h-10 w-full rounded-md border border-input bg-background px-3 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  <option value="standard">Standard (Front / Back templates)</option>
                  <option value="cloze">Cloze ({"{{c1::...}}"} deletions)</option>
                </select>
              </label>

              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setCreateDialogOpen(false)}>
                  Cancel
                </Button>
                <Button type="submit" data-testid="confirm-create-note-type-button" disabled={busy}>
                  {busy ? "Creating…" : "Create Note Type"}
                </Button>
              </div>
            </form>
          </div>
        </div>
      ) : null}

      {/* Delete Note Type Confirmation Dialog */}
      {deleteConfirmOpen && selectedNoteType ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <button
            type="button"
            tabIndex={-1}
            aria-label="Close delete Note Type backdrop"
            onClick={() => setDeleteConfirmOpen(false)}
            className="fixed inset-0 bg-black/50"
          />
          <div
            ref={deleteDialogRef}
            role="dialog"
            aria-modal="true"
            aria-label="Delete Note Type"
            data-testid="delete-note-type-dialog"
            className="relative z-10 w-full max-w-md space-y-4 rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl"
          >
            <h2 className="text-base font-semibold">
              Delete &ldquo;{selectedNoteType.name}&rdquo;?
            </h2>
            <p className="text-sm text-muted-foreground">
              {selectedUsage.activeNoteCount + selectedUsage.trashedNoteCount > 0
                ? `This Note Type is currently referenced by ${selectedUsage.activeNoteCount} active and ${selectedUsage.trashedNoteCount} trashed Note(s). Deleting a referenced Note Type is blocked until all referencing Notes are permanently purged from Trash.`
                : "This permanently removes the Note Type and its Card Templates from your Collection."}
            </p>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setDeleteConfirmOpen(false)}>
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                data-testid="confirm-delete-note-type-button"
                disabled={busy}
                onClick={() => void handleDeleteConfirm()}
              >
                {busy ? "Deleting…" : "Delete Note Type"}
              </Button>
            </div>
          </div>
        </div>
      ) : null}

      {/* Save-time Orphaned Card Impact Confirmation Modal (ADR-0005) */}
      {pendingOrphanImpact ? (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <button
            type="button"
            tabIndex={-1}
            aria-label="Close Orphaned Card confirmation backdrop"
            onClick={() => setPendingOrphanImpact(null)}
            className="fixed inset-0 bg-black/50"
          />
          <div
            ref={orphanDialogRef}
            role="dialog"
            aria-modal="true"
            aria-label="Confirm Orphaned Cards"
            data-testid="orphan-confirmation-modal"
            className="relative z-10 w-full max-w-lg space-y-4 rounded-xl border border-border bg-card p-5 text-card-foreground shadow-xl"
          >
            <div className="space-y-1">
              <h2 className="text-base font-semibold text-foreground">
                Move {pendingOrphanImpact.affectedCount} Orphaned{" "}
                {pendingOrphanImpact.affectedCount === 1 ? "Card" : "Cards"} to Trash?
              </h2>
              <p className="text-sm text-muted-foreground">
                This update stops generating{" "}
                <strong className="text-foreground">{pendingOrphanImpact.affectedCount}</strong>{" "}
                active {pendingOrphanImpact.affectedCount === 1 ? "Card" : "Cards"}. Confirming will
                move them to Trash as Orphaned Cards. If you restore the template condition before
                they are purged, their Scheduling State will be reactivated intact.
              </p>
            </div>

            <div className="max-h-48 overflow-y-auto rounded-lg border border-border bg-muted/40 p-2.5">
              <ul className="space-y-1 text-xs">
                {pendingOrphanImpact.affectedCards.slice(0, 12).map((entry) => (
                  <li
                    key={entry.cardId}
                    className="flex items-center justify-between gap-2 rounded bg-background px-2 py-1"
                  >
                    <span className="font-medium text-foreground">{entry.templateName}</span>
                    <span className="font-mono text-[11px] text-muted-foreground">
                      Note {entry.noteId.slice(0, 8)}
                    </span>
                  </li>
                ))}
                {pendingOrphanImpact.affectedCount > 12 ? (
                  <li className="px-2 py-1 text-muted-foreground">
                    …and {pendingOrphanImpact.affectedCount - 12} more Orphaned Cards
                  </li>
                ) : null}
              </ul>
            </div>

            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setPendingOrphanImpact(null)}>
                Cancel
              </Button>
              <Button
                type="button"
                variant="destructive"
                data-testid="confirm-orphan-save-button"
                disabled={busy}
                onClick={() => void submitSave(true)}
              >
                {busy
                  ? "Saving…"
                  : `Move ${pendingOrphanImpact.affectedCount} Orphaned ${pendingOrphanImpact.affectedCount === 1 ? "Card" : "Cards"} to Trash`}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
