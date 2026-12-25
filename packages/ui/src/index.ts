export {
  ActiveReview,
  type ActiveReviewCardAction,
  type ActiveReviewCardFront,
  type ActiveReviewCounts,
  type ActiveReviewLiveAnnouncement,
  type ActiveReviewProps,
  type ActiveReviewRatingPreview,
  type ActiveReviewRatingPreviews,
  type ActiveReviewRevealState,
  type ActiveReviewStatus,
  type ActiveReviewToast,
  type ActiveReviewUndoSummary,
} from "./components/active-review";
export {
  AllCaughtUpScreen,
  type AllCaughtUpScreenProps,
} from "./components/all-caught-up-screen";
export {
  AppShell,
  type AppShellLinkProps,
  type AppShellProps,
  type AppShellUser,
  syncHubLabel,
} from "./components/app-shell";
export {
  type AudioPlaybackStatus,
  AudioPlayerDock,
  type AudioPlayerDockHandle,
  type AudioPlayerDockProps,
} from "./components/audio-player-dock";
export {
  BluetoothKeepAwakeSwitch,
  type BluetoothKeepAwakeSwitchProps,
} from "./components/bluetooth-keep-awake-switch";
export {
  BrowserBulkActionBar,
  type BrowserBulkActionBarProps,
} from "./components/browser-bulk-action-bar";
export {
  BrowserChangeNoteTypeDialog,
  type BrowserChangeNoteTypeDialogProps,
  type BrowserChangeNoteTypePreviewResult,
  type BrowserChangeNoteTypeSubmitPayload,
  type BrowserNoteTypeOption,
} from "./components/browser-change-note-type-dialog";
export {
  BrowserFilterSidebar,
  type BrowserFilterSidebarProps,
} from "./components/browser-filter-sidebar";
export {
  BrowserFindReplaceDialog,
  type BrowserFindReplaceDialogProps,
  type BrowserFindReplacePreviewResult,
  type BrowserFindReplacePreviewSampleItem,
  type BrowserFindReplaceSubmitPayload,
} from "./components/browser-find-replace-dialog";
export {
  BrowserInspector,
  type BrowserInspectorProps,
  type BrowserInspectorSelection,
  type BrowserInspectorTab,
} from "./components/browser-inspector";
export {
  BrowserResultsTable,
  type BrowserResultsTableProps,
} from "./components/browser-results-table";
export {
  BrowserSearchBar,
  type BrowserSearchBarProps,
} from "./components/browser-search-bar";
export {
  BrowserTrashConfirmDialog,
  type BrowserTrashConfirmDialogProps,
} from "./components/browser-trash-confirm-dialog";
export {
  BROWSER_CARD_COLUMNS,
  BROWSER_NOTE_COLUMNS,
  BROWSER_QUICK_STATES,
  type BrowserBulkActionCallbacks,
  type BrowserBulkActionExecutionResult,
  type BrowserCardRowItem,
  type BrowserColumnMetadata,
  type BrowserDeckFacetItem,
  type BrowserInspectorCallbacks,
  type BrowserNoteDetailSnapshot,
  type BrowserNoteRowItem,
  type BrowserNoteTypeFacetItem,
  type BrowserSaveNoteResult,
  type BrowserSidebarFacets,
  type BrowserTagFacetItem,
  type CollectionBrowserProps,
} from "./components/browser-types";
export { Button, type ButtonProps, buttonVariants } from "./components/button";
export {
  type CardInfoDetails,
  CardInfoDialog,
  type CardInfoDialogProps,
  type CardInfoReviewRow,
} from "./components/card-info-dialog";
export {
  CardSchedulingInfoPanel,
  type CardSchedulingInfoPanelProps,
} from "./components/card-scheduling-info-panel";
export {
  CardStage,
  type CardStageAudioEvent,
  type CardStageBlockedLinkEvent,
  type CardStageExternalLinkEvent,
  type CardStageHandle,
  type CardStageHintRevealedEvent,
  type CardStageIoInteractionEvent,
  type CardStageMediaErrorEvent,
  type CardStageProps,
  type CardStageShortcutEvent,
  type CardStageSide,
  type CardStageSwipeGestureEvent,
} from "./components/card-stage";
export {
  CleanupSettingsCard,
  type CleanupSettingsCardProps,
} from "./components/cleanup-settings-card";
export { CollectionBrowser } from "./components/collection-browser";
export {
  CommandPalette,
  type CommandPaletteDeckTarget,
  type CommandPaletteFilteredDeckTarget,
  type CommandPaletteProps,
} from "./components/command-palette";
export {
  type CustomStudyCreateOrRebuildFilteredDeckPayload,
  type CustomStudyDeckOption,
  CustomStudyDialog,
  type CustomStudyDialogProps,
  type CustomStudyIncreaseLimitsPayload,
} from "./components/custom-study-dialog";
export {
  DeckOverridesDialog,
  type DeckOverridesDialogProps,
  type DeckOverridesTarget,
} from "./components/deck-overrides-dialog";
export {
  type DeckOverviewExamDeadlineStatus,
  DeckOverviewScreen,
  type DeckOverviewScreenProps,
  type DeckOverviewTarget,
} from "./components/deck-overview-screen";
export {
  DeckPresetEasyDaysEditor,
  type DeckPresetEasyDaysEditorProps,
} from "./components/deck-preset-easy-days-editor";
export {
  type DeckPresetAssignedDeck,
  DeckPresetManager,
  type DeckPresetManagerProps,
} from "./components/deck-preset-manager";
export {
  DeckPresetRescheduleDialog,
  type DeckPresetRescheduleDialogProps,
  type DeckPresetReschedulePreviewSummary,
  type DeckPresetRescheduleSampleRow,
} from "./components/deck-preset-reschedule-dialog";
export {
  DeckTree,
  type DeckTreeItem,
  type DeckTreeItemCounts,
  type DeckTreeProps,
} from "./components/deck-tree";
export { DecksEmptyState, type DecksEmptyStateProps } from "./components/decks-empty-state";
export { EditNoteDrawer, type EditNoteDrawerProps } from "./components/edit-note-drawer";
export {
  ExamDeadlineDialog,
  type ExamDeadlineDialogProps,
  type ExamDeadlineDialogTarget,
  type ExamDeadlineInheritedInfo,
} from "./components/exam-deadline-dialog";
export {
  FilteredDeckBuilderDialog,
  type FilteredDeckBuilderDialogProps,
  type FilteredDeckBuilderPreview,
  type FilteredDeckBuilderPreviewFilter,
  type FilteredDeckBuilderSubmitPayload,
} from "./components/filtered-deck-builder-dialog";
export {
  type FilteredDeckSectionItem,
  FilteredDecksSection,
  type FilteredDecksSectionProps,
} from "./components/filtered-decks-section";
export { ImageOcclusionFieldEditor } from "./components/image-occlusion-field-editor";
export {
  Modal,
  type ModalPlacement,
  type ModalProps,
  type ModalRole,
} from "./components/modal";
export {
  NoteEditor,
  type NoteEditorCustomFieldRegistry,
  type NoteEditorDeckOption,
  type NoteEditorDuplicateResult,
  type NoteEditorFieldProps,
  type NoteEditorInitialNote,
  type NoteEditorOrphanedCardInfo,
  type NoteEditorProps,
  type NoteEditorResolvedMedia,
  type NoteEditorSubmitPayload,
  type NoteEditorSubmitResult,
} from "./components/note-editor";
export {
  type NoteTypeCreatePayload,
  NoteTypeEditor,
  type NoteTypeEditorDeckOption,
  type NoteTypeEditorProps,
  type NoteTypeEditorSampleNote,
  type NoteTypeEditorUsageSummary,
  type NoteTypeSaveResult,
  type NoteTypeUpdatePayload,
  type NoteTypeUploadMediaResult,
} from "./components/note-type-editor";
export {
  ResetCardsDialog,
  type ResetCardsDialogProps,
  type ResetCardsDialogSubmitPayload,
} from "./components/reset-cards-dialog";
export {
  type NoteEditorUploadedMedia,
  RichTextFieldEditor,
  type RichTextFieldEditorProps,
} from "./components/rich-text-field-editor";
export { ScrollRegion, type ScrollRegionProps } from "./components/scroll-region";
export {
  SetDueDateDialog,
  type SetDueDateDialogProps,
  type SetDueDateDialogSubmitPayload,
} from "./components/set-due-date-dialog";
export {
  ShortcutCheatSheetDialog,
  type ShortcutCheatSheetDialogProps,
  ShortcutKeycaps,
} from "./components/shortcut-cheat-sheet-dialog";
export {
  type ShortcutBindingSpec,
  type ShortcutRegistryContextValue,
  ShortcutRegistryProvider,
  type ShortcutRegistryProviderProps,
  useMacPlatform,
  useOptionalShortcutRegistry,
  useShortcutBindings,
} from "./components/shortcut-provider";
export {
  type NoteComposerDeckOption,
  type NoteComposerDuplicateResult,
  type NoteComposerSubmitPayload,
  type NoteComposerSubmitResult,
  StandardNoteComposer,
  type StandardNoteComposerProps,
} from "./components/standard-note-composer";
export {
  type AutomaticTimezonePreview,
  StudyDaySettingsCard,
  type StudyDaySettingsCardProps,
} from "./components/study-day-settings-card";
export {
  StudyPreferencesSettingsCard,
  type StudyPreferencesSettingsCardProps,
} from "./components/study-preferences-settings-card";
export {
  type ThemeContextValue,
  ThemeProvider,
  type ThemeProviderProps,
  useTheme,
} from "./components/theme-provider";
export { ThemeSwitcher, type ThemeSwitcherProps } from "./components/theme-switcher";
export {
  detectBrowserTimezone,
  formatInitialAutomaticTimezoneDescription,
  type PreselectedTimezoneState,
  resolveInitialTimezoneChoice,
  TimezoneField,
  type TimezoneFieldProps,
  TimezoneModeField,
  type TimezoneModeFieldProps,
  timezoneInputError,
  usePreselectedTimezone,
} from "./components/timezone-field";
export {
  type TrashFilterTab,
  TrashManager,
  type TrashManagerActiveDeckOption,
  type TrashManagerCardItem,
  type TrashManagerDeckItem,
  type TrashManagerItem,
  type TrashManagerNoteItem,
  type TrashManagerOrphanedCardItem,
  type TrashManagerProps,
  type TrashPurgePayload,
  type TrashRestorePayload,
} from "./components/trash-manager";
export {
  formatCountdownLabel,
  type UpcomingExamDeadlineItem,
  UpcomingExamDeadlinesStrip,
  type UpcomingExamDeadlinesStripProps,
} from "./components/upcoming-exam-deadlines-strip";
export {
  BLUETOOTH_KEEP_AWAKE_EVENT,
  BLUETOOTH_KEEP_AWAKE_STORAGE_KEY,
  type BluetoothKeepAwakeController,
  type BluetoothKeepAwakeControllerOptions,
  type BluetoothKeepAwakeState,
  createBluetoothKeepAwakeController,
  type KeepAwakeAudioContextConstructor,
  type KeepAwakeAudioContextLike,
  parseBluetoothKeepAwakePreference,
  readStoredBluetoothKeepAwake,
  writeStoredBluetoothKeepAwake,
} from "./lib/bluetooth-keep-awake";
export {
  type BuildCardSandboxCspOptions,
  type BuildCardSandboxSrcdocOptions,
  buildCardSandboxCsp,
  buildCardSandboxSrcdoc,
  CARD_HOST_CSP,
  CARD_SANDBOX_POLICY,
  type CardSandboxFrameMessage,
  type CardSandboxHostMessage,
  type CardSandboxMediaBlobs,
  type CardSandboxShortcutMessage,
  type CardSandboxThemeTokens,
  MISSING_MEDIA_PLACEHOLDER_HTML,
  OPENSTUDY_CARD_THEME_TOKENS,
  validateExternalHref,
} from "./lib/card-sandbox";
export {
  COMMAND_PALETTE_GROUPS,
  type CommandPaletteGroup,
  type CommandPaletteGroupMeta,
  type CommandPaletteItem,
  filterCommandPaletteItems,
  scoreFuzzyMatch,
} from "./lib/command-palette";
export {
  classifyEasyDayWeight,
  didEasyDaysChange,
  didFsrsWeightsChange,
  didSchedulingParametersChange,
  type EasyDayMode,
  formatFsrsWeightsInput,
  formatStepsMinutesInput,
  getRecommendedRescheduleMode,
  getSupportedTimezoneOptions,
  parseFsrsWeightsInput,
  parseStepsMinutesInput,
  WEEKDAY_ORDER,
  weightFromEasyDayMode,
} from "./lib/deck-preset-helpers";
export {
  getFocusableElements,
  type UseModalFocusTrapOptions,
  useModalFocusTrap,
} from "./lib/focus-trap";
export {
  createEllipseFromDrag,
  createHistory,
  createPolygonFromPoints,
  createRectFromDrag,
  getShapeBoundingBox,
  groupShapesById,
  type ImageOcclusionHistoryState,
  movePolygonVertex,
  pushHistory,
  type ResizeHandle,
  redoHistory,
  replaceBaseImagePreservingGroups,
  resizeEllipseShape,
  resizeRectShape,
  rotateShape,
  roundExtent,
  roundUnit,
  type ShapeBoundingBox,
  translateShape,
  undoHistory,
  ungroupShapesById,
} from "./lib/image-occlusion-editor";
export {
  type LoadMathJaxBundleOptions,
  loadMathJaxBundleBlob,
  OPENSTUDY_MATHJAX_ASSET_PATH,
} from "./lib/mathjax";
export {
  type ClassifyMediaFileResult,
  type ClozeTextRange,
  classifyUploadableMediaFile,
  findClozeRangesInText,
  findCurrentClozeOrdinal,
  findNextClozeOrdinal,
  findSoundCueRangesInText,
  formatUploadedMediaSnippet,
  insertMathJaxDelimiters,
  normalizeEditorHtml,
  type SoundCueTextRange,
  type UploadableMediaCategory,
  wrapTextInCloze,
} from "./lib/note-editor-helpers";
export {
  cancelReviewSwipe,
  computeSwipeCommitThreshold,
  type EndReviewSwipeResult,
  endReviewSwipe,
  INITIAL_REVIEW_SWIPE_STATE,
  isSwipeSuppressedDomTarget,
  isSwipeSuppressedElement,
  type MoveReviewSwipeInput,
  moveReviewSwipe,
  type ReviewSwipeDirection,
  type ReviewSwipeRating,
  type ReviewSwipeState,
  type StartReviewSwipeInput,
  SWIPE_ACTIVATE_THRESHOLD_PX,
  SWIPE_MAX_COMMIT_THRESHOLD_PX,
  SWIPE_MAX_VISUAL_OFFSET_PX,
  SWIPE_MIN_COMMIT_THRESHOLD_PX,
  type SwipeInspectableElement,
  startReviewSwipe,
} from "./lib/review-swipe";
export {
  type CreateScreenWakeLockControllerOptions,
  createScreenWakeLockController,
  type ScreenWakeLockController,
  type ScreenWakeLockDocumentLike,
  type ScreenWakeLockNavigatorLike,
  type ScreenWakeLockState,
  type WakeLockApiLike,
  type WakeLockSentinelLike,
} from "./lib/screen-wake-lock";
export {
  type CreateShortcutManagerOptions,
  createShortcutManager,
  detectMacPlatform,
  formatPrimaryShortcutLabel,
  formatShortcutBinding,
  formatShortcutComboTokens,
  formatShortcutLabel,
  getShortcutDefinition,
  getShortcutDefinitionsByScope,
  isEditableTarget,
  isInteractiveControlTarget,
  matchShortcutById,
  matchShortcutCombo,
  type NavigatorPlatformLike,
  SHORTCUT_DEFINITIONS,
  SHORTCUT_SCOPES,
  type ShortcutBinding,
  type ShortcutDefinition,
  type ShortcutDispatchContext,
  type ShortcutDispatchResult,
  type ShortcutHandler,
  type ShortcutId,
  type ShortcutKeyCombo,
  type ShortcutKeyEventLike,
  type ShortcutManager,
  type ShortcutRegistrationOptions,
  type ShortcutScope,
  type ShortcutScopeMeta,
} from "./lib/shortcuts";
export {
  cancelSpeechSynthesis,
  createSpeechUtterance,
  resolvePreferredSpeechVoice,
  type SpeechUtteranceConstructor,
  type SpeechUtteranceLike,
  type SpeechVoiceLike,
} from "./lib/speech-synthesis";
export {
  applyThemeToDocument,
  getSystemPrefersDark,
  parseThemePreference,
  type ResolvedTheme,
  readStoredThemePreference,
  resolveTheme,
  THEME_INIT_SCRIPT,
  THEME_PREFERENCES,
  THEME_STORAGE_KEY,
  type ThemePreference,
  writeStoredThemePreference,
} from "./lib/theme";
export { cn } from "./lib/utils";
export {
  computeVirtualWindow,
  type UseVirtualListOptions,
  type UseVirtualListResult,
  useVirtualList,
  type VirtualWindow,
  type VirtualWindowInput,
} from "./lib/virtual-list";
export {
  computeVisualViewportMetrics,
  KEYBOARD_OPEN_THRESHOLD_PX,
  readVisualViewportMetrics,
  subscribeVisualViewportMetrics,
  type VisualViewportLike,
  type VisualViewportMetrics,
  type VisualViewportWindowLike,
} from "./lib/visual-viewport";
