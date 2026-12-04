/**
 * Sandbox attribute for the opaque iframe hosting rendered cards (ADR-0010).
 */
export const CARD_SANDBOX_POLICY = "allow-scripts";

export { gradeTypeInAnswer, normalizeTypeInText } from "./grade";
export {
  decodeHtmlEntities,
  escapeHtmlAttribute,
  escapeHtmlText,
  stripHtmlToPlainText,
} from "./html-utils";
export { doesStandardFrontGenerateCard, isFieldNonEmpty, parseTemplate } from "./mustache";
export {
  cardRuntime,
  createCardRuntime,
  grade,
  listCards,
  listStandardCards,
  prepare,
} from "./runtime";
export {
  type ExtractMediaAssetIdsInput,
  extractMediaAssetIds,
  extractMediaAssetIdsFromText,
  OPENSTUDY_MEDIA_SCHEME,
  sanitizeNoteFieldHtml,
  sanitizeNoteFields,
} from "./sanitize";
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
  TypeInControlMetadata,
  TypeInGradingSpec,
} from "./types";
