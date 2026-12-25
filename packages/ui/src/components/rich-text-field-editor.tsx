import Subscript from "@tiptap/extension-subscript";
import Superscript from "@tiptap/extension-superscript";
import { Table, TableCell, TableHeader, TableRow } from "@tiptap/extension-table";
import { Placeholder } from "@tiptap/extensions";
import { EditorContent, useEditor } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import {
  type ChangeEvent,
  type ClipboardEvent,
  type DragEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { validateExternalHref } from "../lib/card-sandbox";
import { useIsomorphicLayoutEffect } from "../lib/focus-trap";
import {
  classifyUploadableMediaFile,
  findCurrentClozeOrdinal,
  findNextClozeOrdinal,
  formatUploadedMediaSnippet,
  insertMathJaxDelimiters,
  normalizeEditorHtml,
  wrapTextInCloze,
} from "../lib/note-editor-helpers";
import { matchShortcutById } from "../lib/shortcuts";
import {
  ClozeHighlightExtension,
  createMediaUrlRegistry,
  OpenStudyImage,
  SoundCueHighlightExtension,
} from "../lib/tiptap-extensions";
import { cn } from "../lib/utils";
import {
  CodeIcon,
  LinkIcon,
  ListIcon,
  ListOrderedIcon,
  PaperclipIcon,
  SubscriptIcon,
  SuperscriptIcon,
  TableIcon,
} from "./icons";

export interface NoteEditorUploadedMedia {
  readonly mediaAssetId: string;
  readonly uri: string;
  readonly url: string;
  readonly expiresAt: number | null;
  readonly mimeType: string;
  readonly originalFilename: string;
}

export interface RichTextFieldEditorProps {
  readonly id: string;
  readonly labelId: string;
  readonly fieldName: string;
  readonly value: string;
  readonly onChange: (html: string) => void;
  readonly enableCloze?: boolean;
  readonly rtl?: boolean;
  readonly disabled?: boolean;
  readonly placeholder?: string;
  readonly mediaUrls?: Readonly<Record<string, string>>;
  readonly onUploadMedia?: (file: File) => Promise<NoteEditorUploadedMedia>;
  readonly onRegisterMedia?: (media: NoteEditorUploadedMedia) => void;
  readonly onRequestSubmit?: () => void;
}

function extractFilesFromTransfer(dataTransfer: DataTransfer | null): File[] {
  if (!dataTransfer) {
    return [];
  }
  const files: File[] = [];
  if (dataTransfer.files && dataTransfer.files.length > 0) {
    for (let i = 0; i < dataTransfer.files.length; i += 1) {
      const f = dataTransfer.files.item(i);
      if (f) {
        files.push(f);
      }
    }
  }
  if (files.length === 0 && dataTransfer.items) {
    for (let i = 0; i < dataTransfer.items.length; i += 1) {
      const item = dataTransfer.items[i];
      if (item && item.kind === "file") {
        const f = item.getAsFile();
        if (f) {
          files.push(f);
        }
      }
    }
  }
  return files;
}

const TOOLBAR_BTN_CLASS =
  "inline-flex h-7 min-w-7 pointer-coarse:min-w-11 items-center justify-center rounded px-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-40";

export function RichTextFieldEditor({
  id,
  labelId,
  fieldName,
  value,
  onChange,
  enableCloze = false,
  rtl = false,
  disabled = false,
  placeholder,
  mediaUrls,
  onUploadMedia,
  onRegisterMedia,
  onRequestSubmit,
}: RichTextFieldEditorProps) {
  const [rawHtmlMode, setRawHtmlMode] = useState(false);
  const [linkBarOpen, setLinkBarOpen] = useState(false);
  const [linkDraft, setLinkDraft] = useState("");
  const [linkError, setLinkError] = useState<string | null>(null);
  const [uploadingCount, setUploadingCount] = useState(0);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isDragOver, setIsDragOver] = useState(false);
  const [, setToolbarTick] = useState(0);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const rawTextareaRef = useRef<HTMLTextAreaElement | null>(null);
  const lastEmittedHtmlRef = useRef<string>(value);
  const onChangeRef = useRef(onChange);
  const onUploadMediaRef = useRef(onUploadMedia);
  const onRegisterMediaRef = useRef(onRegisterMedia);
  const onRequestSubmitRef = useRef(onRequestSubmit);
  const enableClozeRef = useRef(enableCloze);
  const disabledRef = useRef(disabled);
  const valueRef = useRef(value);

  onChangeRef.current = onChange;
  onUploadMediaRef.current = onUploadMedia;
  onRegisterMediaRef.current = onRegisterMedia;
  onRequestSubmitRef.current = onRequestSubmit;
  enableClozeRef.current = enableCloze;
  disabledRef.current = disabled;
  valueRef.current = value;

  const mediaUrlRegistry = useMemo(() => createMediaUrlRegistry(), []);

  useEffect(() => {
    mediaUrlRegistry.update(mediaUrls ?? {});
  }, [mediaUrlRegistry, mediaUrls]);

  const extensions = useMemo(
    () => [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        link: {
          openOnClick: false,
          autolink: true,
          HTMLAttributes: {
            rel: "noopener noreferrer",
            target: "_blank",
          },
        },
      }),
      Subscript,
      Superscript,
      Table.configure({ resizable: false }),
      TableRow,
      TableHeader,
      TableCell,
      OpenStudyImage.configure({
        inline: true,
        allowBase64: false,
        mediaUrlRegistry,
      }),
      Placeholder.configure({
        placeholder:
          placeholder ??
          (enableCloze
            ? `Enter ${fieldName} (select text and press Cloze or Cmd/Ctrl+Shift+C)...`
            : `Enter ${fieldName}...`),
      }),
      SoundCueHighlightExtension,
      ...(enableCloze ? [ClozeHighlightExtension] : []),
    ],
    [enableCloze, fieldName, mediaUrlRegistry, placeholder],
  );

  // Forward ref for async upload helper used inside TipTap editorProps
  const handleFilesUploadRef = useRef<
    (files: File[], targetMode: "wysiwyg" | "raw") => Promise<void>
  >(async () => {});
  const triggerClozeRef = useRef<(mode: "next" | "same") => void>(() => {});
  const toggleRawHtmlRef = useRef<() => void>(() => {});

  const editor = useEditor({
    immediatelyRender: false,
    editable: !disabled,
    extensions,
    content: value || "",
    editorProps: {
      attributes: {
        id: `${id}-wysiwyg`,
        role: "textbox",
        "aria-multiline": "true",
        "aria-labelledby": labelId,
        dir: rtl ? "rtl" : "auto",
        "data-field-name": fieldName,
        "data-editor-mode": "wysiwyg",
        class: "openstudy-tiptap px-3 py-2",
      },
      handleKeyDown: (_view, event) => {
        if (matchShortcutById(event, "editor.save")) {
          event.preventDefault();
          event.stopPropagation();
          onRequestSubmitRef.current?.();
          return true;
        }
        if (matchShortcutById(event, "editor.toggle_raw_html")) {
          event.preventDefault();
          toggleRawHtmlRef.current();
          return true;
        }
        if (enableClozeRef.current && matchShortcutById(event, "editor.same_cloze")) {
          event.preventDefault();
          triggerClozeRef.current("same");
          return true;
        }
        if (enableClozeRef.current && matchShortcutById(event, "editor.next_cloze")) {
          event.preventDefault();
          triggerClozeRef.current("next");
          return true;
        }
        return false;
      },
      handlePaste: (_view, event) => {
        if (disabledRef.current || !onUploadMediaRef.current) {
          return false;
        }
        const files = extractFilesFromTransfer(event.clipboardData);
        if (files.length === 0) {
          return false;
        }
        event.preventDefault();
        void handleFilesUploadRef.current(files, "wysiwyg");
        return true;
      },
      handleDrop: (_view, _event, _slice, _moved) => {
        // File drops are handled uniformly by the container onDrop handler (works across
        // WYSIWYG, Raw HTML, and synthetic DragEvents without coordinate constraints).
        return false;
      },
    },
    onUpdate: ({ editor: activeEditor }) => {
      const normalized = normalizeEditorHtml(activeEditor.getHTML());
      lastEmittedHtmlRef.current = normalized;
      onChangeRef.current(normalized);
      setToolbarTick((tick) => tick + 1);
    },
    onSelectionUpdate: () => {
      setToolbarTick((tick) => tick + 1);
    },
  });

  // Sync disabled state onto TipTap editor before passive unmount cleanups (such as
  // NoteEditorOrphanDialog focus restoration) run, without firing a spurious onUpdate.
  useIsomorphicLayoutEffect(() => {
    if (editor) {
      editor.setEditable(!disabled, false);
    }
  }, [editor, disabled]);

  // Sync external `value` changes (e.g. sticky reset after submit or switching Notes in edit mode)
  useEffect(() => {
    if (!editor || rawHtmlMode) {
      return;
    }
    if (value !== lastEmittedHtmlRef.current) {
      lastEmittedHtmlRef.current = value;
      editor.commands.setContent(value || "", { emitUpdate: false });
    }
  }, [editor, value, rawHtmlMode]);

  const insertRawTextareaText = useCallback((snippet: string, cursorOffsetFromEnd = 0) => {
    const textarea = rawTextareaRef.current;
    const current = valueRef.current;
    const start = textarea ? textarea.selectionStart : current.length;
    const end = textarea ? textarea.selectionEnd : current.length;
    const next = `${current.slice(0, start)}${snippet}${current.slice(end)}`;
    lastEmittedHtmlRef.current = next;
    onChangeRef.current(next);
    if (textarea) {
      const nextCursor = start + snippet.length - cursorOffsetFromEnd;
      window.requestAnimationFrame(() => {
        textarea.focus();
        textarea.setSelectionRange(nextCursor, nextCursor);
      });
    }
  }, []);

  const handleFilesUpload = useCallback(
    async (files: File[], targetMode: "wysiwyg" | "raw") => {
      const uploader = onUploadMediaRef.current;
      if (!uploader || disabledRef.current || files.length === 0) {
        return;
      }

      setUploadError(null);
      setUploadingCount((count) => count + files.length);

      try {
        for (const file of files) {
          const classified = classifyUploadableMediaFile({ type: file.type, name: file.name });
          if (!classified.ok) {
            setUploadError(classified.error);
            continue;
          }

          try {
            const uploaded = await uploader(file);
            onRegisterMediaRef.current?.(uploaded);

            if (targetMode === "raw" || !editor) {
              const snippet = formatUploadedMediaSnippet({
                mediaAssetId: uploaded.mediaAssetId,
                mimeType: uploaded.mimeType,
                originalFilename: uploaded.originalFilename,
              });
              insertRawTextareaText(snippet);
            } else if (classified.category === "image") {
              editor
                .chain()
                .focus()
                .setImage({
                  src: uploaded.uri,
                  alt: uploaded.originalFilename || "Image",
                })
                .run();
            } else {
              editor.chain().focus().insertContent(`[sound:${uploaded.uri}]`).run();
            }
          } catch (error) {
            setUploadError(
              error instanceof Error ? error.message : `Could not upload "${file.name}".`,
            );
          }
        }
      } finally {
        setUploadingCount((count) => Math.max(0, count - files.length));
      }
    },
    [editor, insertRawTextareaText],
  );
  handleFilesUploadRef.current = handleFilesUpload;

  const triggerCloze = useCallback(
    (mode: "next" | "same") => {
      if (!enableCloze || disabled) {
        return;
      }

      if (rawHtmlMode || !editor) {
        const current = valueRef.current;
        const textarea = rawTextareaRef.current;
        const start = textarea ? textarea.selectionStart : current.length;
        const end = textarea ? textarea.selectionEnd : current.length;
        const selected = current.slice(start, end);
        const ordinal =
          mode === "same" ? findCurrentClozeOrdinal(current) : findNextClozeOrdinal(current);
        const wrapped = wrapTextInCloze(selected, ordinal);
        const cursorBack = selected.length === 0 ? 2 : 0;
        insertRawTextareaText(wrapped, cursorBack);
        return;
      }

      const fullText = editor.state.doc.textContent;
      const ordinal =
        mode === "same" ? findCurrentClozeOrdinal(fullText) : findNextClozeOrdinal(fullText);
      const { from, to } = editor.state.selection;
      const selected = editor.state.doc.textBetween(from, to, "\n");
      const wrapped = wrapTextInCloze(selected, ordinal);
      const chain = editor.chain().focus().insertContentAt({ from, to }, wrapped);
      if (selected.length === 0) {
        const innerCursorPos = from + wrapped.length - 2;
        chain.setTextSelection(innerCursorPos);
      }
      chain.run();
    },
    [disabled, editor, enableCloze, insertRawTextareaText, rawHtmlMode],
  );
  triggerClozeRef.current = triggerCloze;

  const insertMathJax = useCallback(
    (mode: "inline" | "display") => {
      if (disabled) {
        return;
      }
      if (rawHtmlMode || !editor) {
        const textarea = rawTextareaRef.current;
        const current = valueRef.current;
        const start = textarea ? textarea.selectionStart : current.length;
        const end = textarea ? textarea.selectionEnd : current.length;
        const selected = current.slice(start, end);
        const { text, cursorOffsetFromEnd } = insertMathJaxDelimiters(selected, mode);
        insertRawTextareaText(text, cursorOffsetFromEnd);
        return;
      }

      const { from, to } = editor.state.selection;
      const selected = editor.state.doc.textBetween(from, to, "\n");
      const { text, cursorOffsetFromEnd } = insertMathJaxDelimiters(selected, mode);
      const chain = editor.chain().focus().insertContentAt({ from, to }, text);
      if (cursorOffsetFromEnd > 0) {
        chain.setTextSelection(from + text.length - cursorOffsetFromEnd);
      }
      chain.run();
    },
    [disabled, editor, insertRawTextareaText, rawHtmlMode],
  );

  // Keep focus inside the field immediately ONLY when toggling between WYSIWYG and Raw HTML
  const prevRawHtmlModeRef = useRef(rawHtmlMode);
  useEffect(() => {
    if (prevRawHtmlModeRef.current === rawHtmlMode) {
      return;
    }
    prevRawHtmlModeRef.current = rawHtmlMode;
    if (rawHtmlMode) {
      rawTextareaRef.current?.focus();
    } else if (editor) {
      editor.commands.focus();
    }
  }, [rawHtmlMode, editor]);

  const toggleRawHtml = useCallback(() => {
    setLinkBarOpen(false);
    setRawHtmlMode((prev) => {
      const next = !prev;
      if (!next && editor) {
        // Switching Raw HTML -> WYSIWYG: sync current raw value into TipTap cleanly
        lastEmittedHtmlRef.current = valueRef.current;
        editor.commands.setContent(valueRef.current || "", { emitUpdate: false });
      }
      return next;
    });
  }, [editor]);
  toggleRawHtmlRef.current = toggleRawHtml;

  const handleOpenLinkBar = () => {
    if (!editor || rawHtmlMode) {
      return;
    }
    const existingHref = (editor.getAttributes("link").href as string | undefined) ?? "";
    setLinkDraft(existingHref);
    setLinkError(null);
    setLinkBarOpen((open) => !open);
  };

  const handleApplyLink = () => {
    if (!editor) {
      return;
    }
    const trimmed = linkDraft.trim();
    if (!trimmed) {
      editor.chain().focus().unsetLink().run();
      setLinkBarOpen(false);
      setLinkError(null);
      return;
    }
    const safeHref = trimmed.startsWith("#") ? trimmed : validateExternalHref(trimmed);
    if (!safeHref) {
      setLinkError("Enter a valid http://, https://, mailto:, or # anchor link.");
      return;
    }
    editor.chain().focus().extendMarkRange("link").setLink({ href: safeHref }).run();
    setLinkBarOpen(false);
    setLinkError(null);
  };

  const handleFileInputChange = (event: ChangeEvent<HTMLInputElement>) => {
    const selected = event.target.files ? Array.from(event.target.files) : [];
    event.target.value = "";
    if (selected.length > 0) {
      void handleFilesUpload(selected, rawHtmlMode ? "raw" : "wysiwyg");
    }
  };

  const handleRawKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (matchShortcutById(event, "editor.save")) {
      event.preventDefault();
      event.stopPropagation();
      onRequestSubmit?.();
      return;
    }
    if (matchShortcutById(event, "editor.toggle_raw_html")) {
      event.preventDefault();
      toggleRawHtml();
      return;
    }
    if (enableCloze && matchShortcutById(event, "editor.same_cloze")) {
      event.preventDefault();
      triggerCloze("same");
      return;
    }
    if (enableCloze && matchShortcutById(event, "editor.next_cloze")) {
      event.preventDefault();
      triggerCloze("next");
    }
  };

  const handleRawPaste = (event: ClipboardEvent<HTMLTextAreaElement>) => {
    if (disabled || !onUploadMedia) {
      return;
    }
    const files = extractFilesFromTransfer(event.clipboardData);
    if (files.length === 0) {
      return;
    }
    event.preventDefault();
    void handleFilesUpload(files, "raw");
  };

  const handleContainerDragOver = (event: DragEvent<HTMLDivElement>) => {
    if (disabled || !onUploadMedia) {
      return;
    }
    if (event.dataTransfer?.types.includes("Files")) {
      event.preventDefault();
      setIsDragOver(true);
    }
  };

  const handleContainerDragLeave = (event: DragEvent<HTMLDivElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setIsDragOver(false);
    }
  };

  const handleContainerDrop = (event: DragEvent<HTMLDivElement>) => {
    setIsDragOver(false);
    if (disabled || !onUploadMedia) {
      return;
    }
    const files = extractFilesFromTransfer(event.dataTransfer);
    if (files.length === 0) {
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    void handleFilesUpload(files, rawHtmlMode ? "raw" : "wysiwyg");
  };

  const currentPlainText = rawHtmlMode ? value : (editor?.state.doc.textContent ?? value);
  const nextClozeOrdinal = enableCloze ? findNextClozeOrdinal(currentPlainText) : 1;
  const sameClozeOrdinal = enableCloze ? findCurrentClozeOrdinal(currentPlainText) : 1;
  const inTable = Boolean(editor?.isActive("table"));

  return (
    <section
      aria-label={`${fieldName} editor`}
      data-testid={`rich-field-${fieldName}`}
      onDragOver={handleContainerDragOver}
      onDragLeave={handleContainerDragLeave}
      onDrop={handleContainerDrop}
      className={cn(
        "overflow-hidden rounded-md border bg-background transition-colors",
        isDragOver
          ? "border-ring ring-2 ring-ring/40"
          : "border-input focus-within:ring-2 focus-within:ring-ring",
        disabled && "opacity-70",
      )}
    >
      {/* Formatting, Cloze, MathJax, Media & Raw HTML toolbar */}
      <div
        role="toolbar"
        aria-label={`${fieldName} formatting`}
        onMouseDown={(event) => {
          // Keep ProseMirror selection and storedMarks intact when clicking toolbar controls
          if ((event.target as HTMLElement | null)?.closest("button")) {
            event.preventDefault();
          }
        }}
        className="flex flex-wrap items-center gap-0.5 border-b border-border bg-muted/40 px-1.5 py-1"
      >
        {/* Text formatting (WYSIWYG) */}
        <button
          type="button"
          title="Bold"
          aria-label={`Bold (${fieldName})`}
          aria-pressed={!rawHtmlMode && Boolean(editor?.isActive("bold"))}
          disabled={disabled || rawHtmlMode || !editor}
          onClick={() => editor?.chain().focus().toggleBold().run()}
          className={cn(
            TOOLBAR_BTN_CLASS,
            !rawHtmlMode && editor?.isActive("bold")
              ? "bg-primary text-primary-foreground"
              : "text-foreground hover:bg-accent",
          )}
        >
          <span className="font-bold">B</span>
        </button>

        <button
          type="button"
          title="Italic"
          aria-label={`Italic (${fieldName})`}
          aria-pressed={!rawHtmlMode && Boolean(editor?.isActive("italic"))}
          disabled={disabled || rawHtmlMode || !editor}
          onClick={() => editor?.chain().focus().toggleItalic().run()}
          className={cn(
            TOOLBAR_BTN_CLASS,
            !rawHtmlMode && editor?.isActive("italic")
              ? "bg-primary text-primary-foreground"
              : "text-foreground hover:bg-accent",
          )}
        >
          <span className="italic">I</span>
        </button>

        <button
          type="button"
          title="Underline"
          aria-label={`Underline (${fieldName})`}
          aria-pressed={!rawHtmlMode && Boolean(editor?.isActive("underline"))}
          disabled={disabled || rawHtmlMode || !editor}
          onClick={() => editor?.chain().focus().toggleUnderline().run()}
          className={cn(
            TOOLBAR_BTN_CLASS,
            !rawHtmlMode && editor?.isActive("underline")
              ? "bg-primary text-primary-foreground"
              : "text-foreground hover:bg-accent",
          )}
        >
          <span className="underline">U</span>
        </button>

        <button
          type="button"
          title="Strikethrough"
          aria-label={`Strikethrough (${fieldName})`}
          aria-pressed={!rawHtmlMode && Boolean(editor?.isActive("strike"))}
          disabled={disabled || rawHtmlMode || !editor}
          onClick={() => editor?.chain().focus().toggleStrike().run()}
          className={cn(
            TOOLBAR_BTN_CLASS,
            !rawHtmlMode && editor?.isActive("strike")
              ? "bg-primary text-primary-foreground"
              : "text-foreground hover:bg-accent",
          )}
        >
          <span className="line-through">S</span>
        </button>

        <button
          type="button"
          title="Superscript"
          aria-label={`Superscript (${fieldName})`}
          aria-pressed={!rawHtmlMode && Boolean(editor?.isActive("superscript"))}
          disabled={disabled || rawHtmlMode || !editor}
          onClick={() => editor?.chain().focus().toggleSuperscript().run()}
          className={cn(
            TOOLBAR_BTN_CLASS,
            !rawHtmlMode && editor?.isActive("superscript")
              ? "bg-primary text-primary-foreground"
              : "text-foreground hover:bg-accent",
          )}
        >
          <SuperscriptIcon className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          title="Subscript"
          aria-label={`Subscript (${fieldName})`}
          aria-pressed={!rawHtmlMode && Boolean(editor?.isActive("subscript"))}
          disabled={disabled || rawHtmlMode || !editor}
          onClick={() => editor?.chain().focus().toggleSubscript().run()}
          className={cn(
            TOOLBAR_BTN_CLASS,
            !rawHtmlMode && editor?.isActive("subscript")
              ? "bg-primary text-primary-foreground"
              : "text-foreground hover:bg-accent",
          )}
        >
          <SubscriptIcon className="h-3.5 w-3.5" />
        </button>

        <span className="mx-0.5 h-4 w-px bg-border" aria-hidden="true" />

        <button
          type="button"
          title="Bullet list"
          aria-label={`Bullet list (${fieldName})`}
          aria-pressed={!rawHtmlMode && Boolean(editor?.isActive("bulletList"))}
          disabled={disabled || rawHtmlMode || !editor}
          onClick={() => editor?.chain().focus().toggleBulletList().run()}
          className={cn(
            TOOLBAR_BTN_CLASS,
            !rawHtmlMode && editor?.isActive("bulletList")
              ? "bg-primary text-primary-foreground"
              : "text-foreground hover:bg-accent",
          )}
        >
          <ListIcon className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          title="Ordered list"
          aria-label={`Ordered list (${fieldName})`}
          aria-pressed={!rawHtmlMode && Boolean(editor?.isActive("orderedList"))}
          disabled={disabled || rawHtmlMode || !editor}
          onClick={() => editor?.chain().focus().toggleOrderedList().run()}
          className={cn(
            TOOLBAR_BTN_CLASS,
            !rawHtmlMode && editor?.isActive("orderedList")
              ? "bg-primary text-primary-foreground"
              : "text-foreground hover:bg-accent",
          )}
        >
          <ListOrderedIcon className="h-3.5 w-3.5" />
        </button>

        <button
          type="button"
          title="Insert table"
          aria-label={`Insert table (${fieldName})`}
          aria-pressed={!rawHtmlMode && inTable}
          disabled={disabled || rawHtmlMode || !editor}
          onClick={() => {
            if (!editor) return;
            if (editor.isActive("table")) {
              editor.chain().focus().deleteTable().run();
            } else {
              editor.chain().focus().insertTable({ rows: 2, cols: 2, withHeaderRow: true }).run();
            }
          }}
          className={cn(
            TOOLBAR_BTN_CLASS,
            !rawHtmlMode && inTable
              ? "bg-primary text-primary-foreground"
              : "text-foreground hover:bg-accent",
          )}
        >
          <TableIcon className="h-3.5 w-3.5" />
        </button>

        {!rawHtmlMode && inTable ? (
          <>
            <button
              type="button"
              title="Add table row"
              aria-label={`Add table row (${fieldName})`}
              disabled={disabled || !editor}
              onClick={() => editor?.chain().focus().addRowAfter().run()}
              className={cn(TOOLBAR_BTN_CLASS, "text-foreground hover:bg-accent")}
            >
              +Row
            </button>
            <button
              type="button"
              title="Add table column"
              aria-label={`Add table column (${fieldName})`}
              disabled={disabled || !editor}
              onClick={() => editor?.chain().focus().addColumnAfter().run()}
              className={cn(TOOLBAR_BTN_CLASS, "text-foreground hover:bg-accent")}
            >
              +Col
            </button>
          </>
        ) : null}

        <button
          type="button"
          title="Insert or edit link"
          aria-label={`Link (${fieldName})`}
          aria-pressed={!rawHtmlMode && (linkBarOpen || Boolean(editor?.isActive("link")))}
          disabled={disabled || rawHtmlMode || !editor}
          onClick={handleOpenLinkBar}
          className={cn(
            TOOLBAR_BTN_CLASS,
            !rawHtmlMode && (linkBarOpen || editor?.isActive("link"))
              ? "bg-primary text-primary-foreground"
              : "text-foreground hover:bg-accent",
          )}
        >
          <LinkIcon className="h-3.5 w-3.5" />
        </button>

        {onUploadMedia ? (
          <>
            <button
              type="button"
              title="Attach image, audio, or video (or paste/drop directly)"
              aria-label={`Attach media (${fieldName})`}
              disabled={disabled}
              onClick={() => fileInputRef.current?.click()}
              className={cn(TOOLBAR_BTN_CLASS, "text-foreground hover:bg-accent")}
            >
              <PaperclipIcon className="h-3.5 w-3.5" />
            </button>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/png,image/jpeg,image/gif,image/webp,image/avif,image/bmp,audio/*,video/*"
              className="hidden"
              tabIndex={-1}
              onChange={handleFileInputChange}
            />
          </>
        ) : null}

        <span className="mx-0.5 h-4 w-px bg-border" aria-hidden="true" />

        {/* MathJax insertion helpers */}
        <button
          type="button"
          title="Insert inline MathJax \\(...\\)"
          aria-label={`Inline MathJax (${fieldName})`}
          disabled={disabled}
          onClick={() => insertMathJax("inline")}
          className={cn(TOOLBAR_BTN_CLASS, "font-mono text-[11px] text-foreground hover:bg-accent")}
        >
          \(…\)
        </button>
        <button
          type="button"
          title="Insert display MathJax \\[...\\]"
          aria-label={`Display MathJax (${fieldName})`}
          disabled={disabled}
          onClick={() => insertMathJax("display")}
          className={cn(TOOLBAR_BTN_CLASS, "font-mono text-[11px] text-foreground hover:bg-accent")}
        >
          \[…\]
        </button>

        {/* Cloze controls (for cloze_text fields) */}
        {enableCloze ? (
          <>
            <span className="mx-0.5 h-4 w-px bg-border" aria-hidden="true" />
            <button
              type="button"
              title={`Wrap in next Cloze deletion c${nextClozeOrdinal} (Cmd/Ctrl+Shift+C)`}
              aria-label={`Cloze next ordinal (${fieldName}): c${nextClozeOrdinal}`}
              disabled={disabled}
              onClick={() => triggerCloze("next")}
              className={cn(
                TOOLBAR_BTN_CLASS,
                "gap-1 border border-ring/30 bg-ring/10 px-2 font-mono text-[11px] text-foreground hover:bg-ring/20",
              )}
            >
              <span>[c{nextClozeOrdinal}]</span>
            </button>
            <button
              type="button"
              title={`Wrap in same Cloze ordinal c${sameClozeOrdinal} (Cmd/Ctrl+Shift+Alt+C)`}
              aria-label={`Cloze same ordinal (${fieldName}): c${sameClozeOrdinal}`}
              disabled={disabled}
              onClick={() => triggerCloze("same")}
              className={cn(
                TOOLBAR_BTN_CLASS,
                "gap-1 px-2 font-mono text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground",
              )}
            >
              <span>c{sameClozeOrdinal}+</span>
            </button>
          </>
        ) : null}

        {/* Per-field Raw HTML toggle */}
        <button
          type="button"
          title="Toggle Raw HTML (Cmd/Ctrl+Shift+H)"
          aria-label={`Raw HTML (${fieldName})`}
          aria-pressed={rawHtmlMode}
          disabled={disabled}
          onClick={toggleRawHtml}
          className={cn(
            TOOLBAR_BTN_CLASS,
            "ml-auto gap-1 px-2 font-mono text-[11px]",
            rawHtmlMode
              ? "bg-primary text-primary-foreground"
              : "text-muted-foreground hover:bg-accent hover:text-foreground",
          )}
        >
          <CodeIcon className="h-3.5 w-3.5" />
          <span>HTML</span>
        </button>
      </div>

      {/* Inline link editor bar */}
      {linkBarOpen && !rawHtmlMode ? (
        <div className="flex flex-wrap items-center gap-1.5 border-b border-border bg-muted/20 px-2 py-1.5">
          <input
            type="url"
            aria-label={`Link URL (${fieldName})`}
            value={linkDraft}
            onChange={(event) => {
              setLinkDraft(event.target.value);
              if (linkError) setLinkError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                handleApplyLink();
              } else if (event.key === "Escape") {
                event.preventDefault();
                setLinkBarOpen(false);
              }
            }}
            placeholder="https://example.com"
            className="h-8 min-w-[180px] flex-1 rounded border border-input bg-background px-2 text-xs text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          />
          <button
            type="button"
            onClick={handleApplyLink}
            className="h-8 rounded bg-primary px-2.5 text-xs font-medium text-primary-foreground hover:opacity-90"
          >
            Apply
          </button>
          <button
            type="button"
            onClick={() => {
              editor?.chain().focus().unsetLink().run();
              setLinkBarOpen(false);
              setLinkError(null);
            }}
            className="h-8 rounded border border-border bg-background px-2 text-xs text-muted-foreground hover:text-foreground"
          >
            Remove
          </button>
          {linkError ? (
            <p role="alert" className="w-full text-[11px] text-destructive-text">
              {linkError}
            </p>
          ) : null}
        </div>
      ) : null}

      {/* Editor surface: TipTap WYSIWYG or per-field Raw HTML textarea */}
      {rawHtmlMode ? (
        <textarea
          ref={rawTextareaRef}
          id={id}
          rows={4}
          dir="ltr"
          disabled={disabled}
          aria-labelledby={labelId}
          data-field-name={fieldName}
          data-editor-mode="raw-html"
          value={value}
          onChange={(event) => {
            const next = event.target.value;
            lastEmittedHtmlRef.current = next;
            onChange(next);
          }}
          onKeyDown={handleRawKeyDown}
          onPaste={handleRawPaste}
          placeholder={`Raw HTML for ${fieldName} (sanitized on save)...`}
          className="block w-full resize-y bg-background px-3 py-2 font-mono text-xs text-foreground focus:outline-none"
        />
      ) : (
        <div className="cursor-text bg-background">
          <EditorContent editor={editor} />
        </div>
      )}

      {/* Upload status / error feedback */}
      {uploadingCount > 0 ? (
        <div
          role="status"
          aria-live="polite"
          className="border-t border-border bg-secondary/40 px-3 py-1 text-xs text-muted-foreground"
        >
          Uploading {uploadingCount} Media {uploadingCount === 1 ? "Asset" : "Assets"}...
        </div>
      ) : null}

      {uploadError ? (
        <div
          role="alert"
          className="flex items-center justify-between gap-2 border-t border-destructive/30 bg-destructive/10 px-3 py-1.5 text-xs text-destructive-text"
        >
          <span>{uploadError}</span>
          <button
            type="button"
            onClick={() => setUploadError(null)}
            className="underline hover:opacity-80"
          >
            Dismiss
          </button>
        </div>
      ) : null}
    </section>
  );
}
