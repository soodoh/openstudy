/**
 * Sandbox attribute for the opaque iframe hosting rendered cards (ADR-0010).
 */
export const CARD_SANDBOX_POLICY = "allow-scripts";

/**
 * Content-Security-Policy every document that hosts a Card iframe must carry (ADR-0010).
 * The sandbox cannot stop a frame from navigating itself, so a Card script could otherwise
 * leave through `location`, a meta refresh, or a link. The embedder's `frame-src` governs
 * those navigations; the `srcdoc` Card document itself is never fetched, so it still loads.
 */
export const CARD_HOST_CSP = "frame-src 'none'";

export { activeCardDeckOverride, findFallbackActiveDeckId } from "./card-home-deck";
export {
  formatClozeGenerationKey,
  listClozeCards,
  parseClozeGenerationKey,
} from "./cloze";
export {
  type DiagnoseCardTemplateInput,
  diagnoseCardTemplate,
  type TemplateDiagnostic,
  type TemplateDiagnosticCode,
  type TemplateDiagnosticSeverity,
} from "./diagnostics";
export { gradeTypeInAnswer, normalizeTypeInText } from "./grade";
export {
  decodeHtmlEntities,
  escapeHtmlAttribute,
  escapeHtmlText,
  parseHtmlTagAttributes,
  stripHtmlToPlainText,
} from "./html-utils";
export {
  listImageOcclusionCards,
  quantizeImageOcclusionSvgCoord,
  renderImageOcclusionFieldHtml,
} from "./image-occlusion";
export { containsMathJax, MATHJAX_SKIP_HTML_TAGS } from "./mathjax";
export {
  type ExtractMediaAssetIdsInput,
  extractMediaAssetIds,
  extractMediaAssetIdsFromCss,
  extractMediaAssetIdsFromHtml,
  extractMediaAssetIdsFromImageOcclusion,
  extractMediaAssetIdsFromNote,
  extractMediaAssetIdsFromNoteType,
  extractMediaAssetIdsFromText,
  formatMediaAssetUri,
  type ImageOcclusionMediaPayload,
  isValidMediaAssetId,
  OPENSTUDY_MEDIA_SCHEME,
  parseMediaAssetUri,
  rewriteAudioCues,
  rewriteMediaAssetUris,
  rewriteMediaReferencesInCss,
  rewriteMediaReferencesInHtml,
} from "./media-references";
export { doesStandardFrontGenerateCard, isFieldNonEmpty, parseTemplate } from "./mustache";
export {
  type ConversionCardChanges,
  type ConversionCardPlan,
  type NoteCardPlan,
  type NoteCardPlanInput,
  planConversionCardChanges,
  planNoteCards,
} from "./note-card-plan";
export {
  imageOcclusionNoteFieldError,
  type PlannedCardMigration,
  type PlannedNewCardCreation,
  type PlannedOrphanedCard,
  type PlannedTrashedCardCollision,
  planNoteTypeConversion,
  validateNoteTypeConversionMapping,
} from "./note-type-conversion";
export {
  cardRuntime,
  createCardRuntime,
  grade,
  listCards,
  listCardsSync,
  listStandardCards,
  prepare,
  resolveCardMediaAssetIds,
  resolveCardTemplateName,
} from "./runtime";
export {
  sanitizeNoteFieldHtml,
  sanitizeNoteFields,
} from "./sanitize";
export { buildSearchableFieldMaps, computeNoteMediaFlags } from "./searchable-note";
export type {
  AudioCue,
  CardBackPayload,
  CardDeckContext,
  CardFacePayload,
  CardInteractiveControl,
  CardRenderOutput,
  CardRuntime,
  CardSpec,
  CardSubmission,
  GradeCardResult,
  PrepareCardInput,
  PreparedCard,
  SoundAudioCue,
  TtsAudioCue,
  TypeInControlMetadata,
  TypeInGradingSpec,
} from "./types";
