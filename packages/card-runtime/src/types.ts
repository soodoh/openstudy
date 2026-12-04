import type { AttemptGradingResult, Note, NoteType, NoteTypeKind } from "@openstudy/domain";

export interface CardRenderOutput {
  html: string;
  css: string;
}

export interface CardSpec {
  readonly generationKey: string;
  readonly templateId: string;
  readonly templateName: string;
  readonly ordinal: number;
  readonly deckOverrideId: string | null;
}

export interface CardDeckContext {
  readonly deckPath: string;
  readonly subdeckName?: string;
}

export interface PrepareCardInput {
  readonly noteType: NoteType;
  readonly note: Pick<Note, "fields" | "tags">;
  readonly generationKey: string;
  readonly deckContext: CardDeckContext;
  readonly seed?: string;
}

export interface AudioCue {
  readonly index: number;
  readonly src: string;
  readonly mediaAssetId: string | null;
}

export interface TypeInControlMetadata {
  readonly kind: "type_in";
  readonly fieldName: string;
  readonly ignoreCase: boolean;
  readonly ignoreCombining: boolean;
}

export type CardInteractiveControl = TypeInControlMetadata;

/**
 * Front face payload safe to transmit immediately to the opaque iframe on card mount.
 * Never contains back-only HTML or Type-in expected answers.
 */
export interface CardFacePayload {
  readonly html: string;
  readonly css: string;
  readonly audio: readonly AudioCue[];
  readonly mediaAssetIds: readonly string[];
  readonly controls: readonly CardInteractiveControl[];
  readonly hasTypeIn: boolean;
}

/**
 * Back face payload held on the host until reveal or Type-in submission.
 */
export interface CardBackPayload {
  readonly html: string;
  readonly css: string;
  readonly audio: readonly AudioCue[];
  readonly mediaAssetIds: readonly string[];
}

export interface TypeInGradingSpec {
  readonly fieldName: string;
  readonly expectedAnswer: string;
  readonly ignoreCase: boolean;
  readonly ignoreCombining: boolean;
}

export interface PreparedCard {
  readonly generationKey: string;
  readonly noteTypeKind: NoteTypeKind;
  readonly templateName: string;
  readonly seed: string;
  readonly css: string;
  readonly front: CardFacePayload;
  readonly back: CardBackPayload;
  readonly mediaAssetIds: readonly string[];
  /**
   * Host-only Type-in grading spec (never included in `front`).
   */
  readonly typeIn: TypeInGradingSpec | null;
}

export interface CardSubmission {
  readonly submittedAnswer: string;
}

export interface GradeCardResult {
  readonly seed: string;
  readonly submittedAnswer: string;
  readonly gradingResult: AttemptGradingResult;
  readonly diffHtml: string;
  readonly backHtml: string;
}

export interface CardRuntime {
  listCards(noteType: NoteType, note: Pick<Note, "fields">): Promise<readonly CardSpec[]>;
  prepare(input: PrepareCardInput): Promise<PreparedCard>;
  grade(prepared: PreparedCard, submission: CardSubmission): Promise<GradeCardResult>;
}
