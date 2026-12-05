import type { NoteType } from "@openstudy/domain";
import {
  NoteEditor,
  type NoteEditorCustomFieldRegistry,
  type NoteEditorDeckOption,
  type NoteEditorDuplicateResult,
  type NoteEditorResolvedMedia,
} from "./note-editor";
import type { NoteEditorUploadedMedia } from "./rich-text-field-editor";

export type NoteComposerDeckOption = NoteEditorDeckOption;
export type NoteComposerDuplicateResult = NoteEditorDuplicateResult;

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
  readonly allowedMediaOrigin?: string | null;
  readonly customFieldEditors?: NoteEditorCustomFieldRegistry;
  readonly onCheckDuplicate?: (
    noteTypeId: string,
    sortFieldValue: string,
  ) => Promise<NoteComposerDuplicateResult> | NoteComposerDuplicateResult;
  readonly onUploadMedia?: (file: File) => Promise<NoteEditorUploadedMedia>;
  readonly onResolveMediaUrls?: (
    mediaAssetIds: readonly string[],
  ) => Promise<NoteEditorResolvedMedia> | NoteEditorResolvedMedia;
  readonly onSubmit: (payload: NoteComposerSubmitPayload) => Promise<NoteComposerSubmitResult>;
  readonly onClose?: () => void;
}

/**
 * Create-mode Note Composer backed by the unified TipTap `NoteEditor`.
 */
export function StandardNoteComposer({
  onCheckDuplicate,
  onSubmit,
  ...rest
}: StandardNoteComposerProps) {
  return (
    <NoteEditor
      {...rest}
      mode="create"
      onCheckDuplicate={
        onCheckDuplicate
          ? (noteTypeId, sortFieldValue) => onCheckDuplicate(noteTypeId, sortFieldValue)
          : undefined
      }
      onSubmit={async (payload) => {
        const result = await onSubmit({
          noteTypeId: payload.noteTypeId,
          deckId: payload.deckId,
          fields: payload.fields,
          tags: payload.tags,
        });
        return {
          status: "saved",
          noteId: result.noteId,
          cardCount: result.cardCount,
          deckPath: result.deckPath,
        };
      }}
    />
  );
}
