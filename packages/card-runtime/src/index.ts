/**
 * Sandbox attribute for the opaque iframe hosting rendered cards (ADR-0010).
 */
export const CARD_SANDBOX_POLICY = "allow-scripts";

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
export { containsMathJax } from "./mathjax";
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
export { describeOrphanedCards, reconcileNoteCards } from "./note-card-reconciliation";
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
