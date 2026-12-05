import type {
  BrowserCardColumnKey,
  BrowserInspectorPosition,
  BrowserMode,
  BrowserNoteColumnKey,
  BrowserPreferences,
  BrowserPreferencesPatch,
  BrowserSortDirection,
  Card,
  CardQueueState,
  Note,
  NoteType,
  SearchDiagnostic,
  SearchFilterChip,
  SearchIsState,
  StudyDay,
} from "@openstudy/domain";
import type { CardInfoDetails } from "./card-scheduling-info-panel";
import type {
  NoteEditorCustomFieldRegistry,
  NoteEditorDeckOption,
  NoteEditorDuplicateResult,
  NoteEditorResolvedMedia,
  NoteEditorSubmitPayload,
  NoteEditorSubmitResult,
} from "./note-editor";
import type { NoteEditorUploadedMedia } from "./rich-text-field-editor";

export interface BrowserDeckFacetItem {
  readonly id: string;
  readonly name: string;
  readonly path: string;
  readonly depth: number;
  readonly hasChildren: boolean;
  readonly cardCount: number;
  readonly noteCount: number;
}

export interface BrowserTagFacetItem {
  readonly name: string;
  readonly fullTag: string;
  readonly depth: number;
  readonly cardCount: number;
  readonly noteCount: number;
  readonly children: readonly BrowserTagFacetItem[];
}

export interface BrowserNoteTypeFacetItem {
  readonly id: string;
  readonly name: string;
  readonly cardCount: number;
  readonly noteCount: number;
}

export interface BrowserSidebarFacets {
  readonly decks: readonly BrowserDeckFacetItem[];
  readonly tags: readonly BrowserTagFacetItem[];
  readonly untaggedCardCount: number;
  readonly untaggedNoteCount: number;
  readonly noteTypes: readonly BrowserNoteTypeFacetItem[];
  readonly states: Readonly<Record<SearchIsState, number>>;
}

export interface BrowserCardRowItem {
  readonly cardId: string;
  readonly noteId: string;
  readonly sortField: string;
  readonly templateName: string;
  readonly noteTypeId: string;
  readonly noteTypeName: string;
  readonly homeDeckId: string;
  readonly homeDeckPath: string;
  readonly state: CardQueueState;
  readonly dueAt: number | null;
  readonly dueDay: StudyDay | null;
  readonly newPosition: number;
  readonly scheduledDays: number | null;
  readonly stability: number | null;
  readonly difficulty: number | null;
  readonly retrievability: number | null;
  readonly reps: number;
  readonly lapses: number;
  readonly suspended: boolean;
  readonly buriedUntilDay: StudyDay | null;
  readonly buryKind: "manual" | "sibling" | null;
  readonly isCurrentlyBuried: boolean;
  readonly isDue: boolean;
  readonly isFiltered: boolean;
  readonly tags: readonly string[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface BrowserNoteRowItem {
  readonly noteId: string;
  readonly primaryCardId: string | null;
  readonly sortField: string;
  readonly noteTypeId: string;
  readonly noteTypeName: string;
  readonly cardCount: number;
  readonly homeDecks: readonly string[];
  readonly tags: readonly string[];
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface BrowserNoteDetailSnapshot {
  readonly revision: number;
  readonly note: Note;
  readonly noteType: NoteType;
  readonly cards: readonly Card[];
}

export interface BrowserColumnMetadata<TKey extends string> {
  readonly key: TKey;
  readonly label: string;
  readonly isDefault: boolean;
  readonly minWidthPx: number;
  readonly align?: "left" | "right";
}

export const BROWSER_CARD_COLUMNS: readonly BrowserColumnMetadata<BrowserCardColumnKey>[] = [
  { key: "sortField", label: "Sort Field", isDefault: true, minWidthPx: 200 },
  { key: "templateName", label: "Card Template", isDefault: true, minWidthPx: 120 },
  { key: "homeDeck", label: "Home Deck", isDefault: true, minWidthPx: 140 },
  { key: "due", label: "Due", isDefault: true, minWidthPx: 110 },
  { key: "state", label: "State", isDefault: true, minWidthPx: 110 },
  {
    key: "intervalStability",
    label: "Interval / Stability",
    isDefault: true,
    minWidthPx: 130,
    align: "right",
  },
  { key: "lapses", label: "Lapses", isDefault: true, minWidthPx: 75, align: "right" },
  { key: "tags", label: "Tags", isDefault: true, minWidthPx: 140 },
  { key: "difficulty", label: "Difficulty", isDefault: false, minWidthPx: 90, align: "right" },
  {
    key: "retrievability",
    label: "Retrievability",
    isDefault: false,
    minWidthPx: 105,
    align: "right",
  },
  { key: "reps", label: "Reps", isDefault: false, minWidthPx: 70, align: "right" },
  { key: "noteType", label: "Note Type", isDefault: false, minWidthPx: 130 },
  { key: "createdAt", label: "Created", isDefault: false, minWidthPx: 110 },
  { key: "updatedAt", label: "Modified", isDefault: false, minWidthPx: 110 },
];

export const BROWSER_NOTE_COLUMNS: readonly BrowserColumnMetadata<BrowserNoteColumnKey>[] = [
  { key: "sortField", label: "Sort Field", isDefault: true, minWidthPx: 220 },
  { key: "noteType", label: "Note Type", isDefault: true, minWidthPx: 140 },
  { key: "cardCount", label: "Cards", isDefault: true, minWidthPx: 75, align: "right" },
  { key: "tags", label: "Tags", isDefault: true, minWidthPx: 160 },
  { key: "updatedAt", label: "Modified", isDefault: true, minWidthPx: 120 },
  { key: "homeDecks", label: "Home Decks", isDefault: false, minWidthPx: 160 },
  { key: "createdAt", label: "Created", isDefault: false, minWidthPx: 120 },
];

export const BROWSER_QUICK_STATES: readonly {
  readonly state: SearchIsState;
  readonly label: string;
}[] = [
  { state: "new", label: "New" },
  { state: "learn", label: "Learning" },
  { state: "review", label: "Review" },
  { state: "due", label: "Due" },
  { state: "suspended", label: "Suspended" },
  { state: "buried", label: "Buried" },
  { state: "leech", label: "Leech" },
  { state: "filtered", label: "Filtered" },
];

export interface BrowserInspectorCallbacks {
  readonly decks: readonly NoteEditorDeckOption[];
  readonly existingTags: readonly string[];
  readonly customFieldEditors?: NoteEditorCustomFieldRegistry;
  readonly onLoadNoteDetail: (noteId: string) => Promise<BrowserNoteDetailSnapshot>;
  readonly onLoadCardInfo: (cardId: string) => Promise<CardInfoDetails>;
  readonly onSaveNote: (
    noteId: string,
    payload: NoteEditorSubmitPayload,
    baseRevision: number,
  ) => Promise<NoteEditorSubmitResult & { readonly updatedDetail?: BrowserNoteDetailSnapshot }>;
  readonly onCheckDuplicate?: (
    noteTypeId: string,
    sortFieldValue: string,
    excludeNoteId?: string,
  ) => Promise<NoteEditorDuplicateResult>;
  readonly onUploadMedia?: (file: File) => Promise<NoteEditorUploadedMedia>;
  readonly onResolveMediaUrls?: (
    mediaAssetIds: readonly string[],
  ) => Promise<NoteEditorResolvedMedia>;
}

export interface CollectionBrowserProps {
  readonly mode: BrowserMode;
  readonly query: string;
  readonly valid: boolean;
  readonly diagnostics: readonly SearchDiagnostic[];
  readonly chips: readonly SearchFilterChip[];
  readonly sortBy: BrowserCardColumnKey | BrowserNoteColumnKey;
  readonly sortDirection: BrowserSortDirection;
  readonly preferences: BrowserPreferences;
  readonly totalActiveCards: number;
  readonly totalActiveNotes: number;
  readonly totalMatched: number;
  readonly cards: readonly BrowserCardRowItem[];
  readonly notes: readonly BrowserNoteRowItem[];
  readonly facets: BrowserSidebarFacets;
  readonly loading?: boolean;
  readonly error?: string | null;
  readonly trashHref?: string;
  readonly onNavigateTrash?: () => void;
  readonly onModeChange: (mode: BrowserMode) => void;
  readonly onQueryChange: (query: string) => void;
  readonly onSortChange: (
    sortBy: BrowserCardColumnKey | BrowserNoteColumnKey,
    sortDirection: BrowserSortDirection,
  ) => void;
  readonly onPreferencesChange: (patch: BrowserPreferencesPatch) => void;
  readonly onSaveAsFilteredDeck?: (query: string) => void;
  readonly inspector: BrowserInspectorCallbacks;
  readonly initialInspectorPosition?: BrowserInspectorPosition;
}
