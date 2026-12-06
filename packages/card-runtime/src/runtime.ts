import { type CardTemplate, type Note, type NoteType, splitHierarchyPath } from "@openstudy/domain";
import {
  formatClozeCardDisplayName,
  getPrimaryClozeTemplate,
  listClozeCards,
  parseClozeGenerationKey,
  parseClozeOrdinalFieldName,
} from "./cloze";
import {
  analyzeTtsFilters,
  analyzeTypeFilters,
  applyFilterChain,
  type ClozeFilterContext,
  extractAudioCues,
  extractSpeakableTtsText,
  type FilterValue,
  renderFilterValueToHtml,
  serializeAnkiTtsDirective,
  stripAvDirectives,
  stripTypeInputFromFrontSide,
  TYPE_DIFF_SLOT_MARKER,
  TYPE_INPUT_HTML,
} from "./filters";
import { gradeTypeInAnswer, normalizeTypeInText } from "./grade";
import { escapeHtmlText, stripHtmlToPlainText } from "./html-utils";
import {
  formatImageOcclusionCardDisplayName,
  formatImageOcclusionFallbackName,
  getPrimaryImageOcclusionField,
  getPrimaryImageOcclusionTemplate,
  listImageOcclusionCards,
  renderImageOcclusionFieldHtml,
} from "./image-occlusion";
import {
  doesStandardFrontGenerateCard,
  isFieldNonEmpty,
  lookupNoteField,
  parseTemplate,
  type TemplateNode,
} from "./mustache";
import { extractMediaAssetIds } from "./sanitize";
import type {
  CardInteractiveControl,
  CardRuntime,
  CardSpec,
  CardSubmission,
  GradeCardResult,
  PrepareCardInput,
  PreparedCard,
  TypeInGradingSpec,
} from "./types";

function assertStandardNoteType(noteType: NoteType): void {
  if (noteType.kind !== "standard") {
    throw new Error(
      `CardRuntime currently supports "standard" Note Types; "${noteType.kind}" is not yet implemented.`,
    );
  }
}

export function listStandardCards(
  noteType: NoteType,
  note: Pick<Note, "fields">,
): readonly CardSpec[] {
  assertStandardNoteType(noteType);

  const definedFieldNames = noteType.fields.map((field) => field.name);
  const sortedTemplates = [...noteType.cardTemplates].sort((a, b) => a.ordinal - b.ordinal);
  const specs: CardSpec[] = [];

  for (const template of sortedTemplates) {
    if (doesStandardFrontGenerateCard(template.frontTemplate, note.fields, definedFieldNames)) {
      specs.push({
        generationKey: template.id,
        templateId: template.id,
        templateName: template.name,
        ordinal: template.ordinal,
        deckOverrideId: template.deckOverrideId,
      });
    }
  }

  return specs;
}

export function listCardsSync(noteType: NoteType, note: Pick<Note, "fields">): readonly CardSpec[] {
  if (noteType.kind === "standard") {
    return listStandardCards(noteType, note);
  }
  if (noteType.kind === "cloze") {
    return listClozeCards(noteType, note);
  }
  if (noteType.kind === "image_occlusion") {
    return listImageOcclusionCards(noteType, note);
  }
  throw new Error(
    `CardRuntime currently supports "standard", "cloze", and "image_occlusion" Note Types; "${noteType.kind}" is not yet implemented.`,
  );
}

export async function listCards(
  noteType: NoteType,
  note: Pick<Note, "fields">,
): Promise<readonly CardSpec[]> {
  return listCardsSync(noteType, note);
}

export function resolveCardTemplateName(noteType: NoteType, generationKey: string): string {
  if (noteType.kind === "cloze") {
    const ordinal = parseClozeGenerationKey(generationKey);
    const primary = getPrimaryClozeTemplate(noteType);
    if (ordinal !== null && primary) {
      return formatClozeCardDisplayName(primary.name, ordinal);
    }
  }
  if (noteType.kind === "image_occlusion") {
    const primary = getPrimaryImageOcclusionTemplate(noteType);
    if (primary) {
      return formatImageOcclusionFallbackName(primary.name, generationKey);
    }
  }
  const template = noteType.cardTemplates.find((tpl) => tpl.id === generationKey);
  return template?.name ?? generationKey;
}

interface RenderContext {
  readonly side: "front" | "back";
  readonly activeClozeOrdinal: number | null;
  readonly activeImageOcclusionGroupId: string | null;
  readonly fields: Readonly<Record<string, string>>;
  readonly fieldKindsByLowerName: ReadonlyMap<string, string>;
  readonly specialFields: Readonly<Record<string, string>>;
  readonly frontSideForBack: string;
  typeInRecorded: boolean;
  typeInSpec: TypeInGradingSpec | null;
  readonly controls: CardInteractiveControl[];
}

function resolveRawFieldValue(
  ctx: RenderContext,
  fieldName: string,
): { value: string; isHtml: boolean; exists: boolean } {
  if (fieldName === "FrontSide") {
    return {
      value: ctx.side === "back" ? ctx.frontSideForBack : "",
      isHtml: true,
      exists: ctx.side === "back",
    };
  }
  if (Object.hasOwn(ctx.specialFields, fieldName)) {
    return {
      value: ctx.specialFields[fieldName] ?? "",
      isHtml: false,
      exists: true,
    };
  }
  const lookup = lookupNoteField(ctx.fields, fieldName);
  if (!lookup.found) {
    return { value: "", isHtml: false, exists: false };
  }
  const fieldKind = ctx.fieldKindsByLowerName.get(lookup.canonicalName.toLowerCase());
  if (fieldKind === "image_occlusion") {
    const groupId = ctx.activeImageOcclusionGroupId ?? "";
    return {
      value: renderImageOcclusionFieldHtml(lookup.value, groupId, ctx.side),
      isHtml: true,
      exists: true,
    };
  }
  const isHtml = fieldKind !== "plain_text";
  return { value: lookup.value, isHtml, exists: true };
}

function isSectionTruthy(ctx: RenderContext, fieldName: string): boolean {
  if (ctx.activeClozeOrdinal !== null) {
    const ordinalCond = parseClozeOrdinalFieldName(fieldName);
    if (ordinalCond !== null) {
      return ordinalCond === ctx.activeClozeOrdinal;
    }
  }
  const resolved = resolveRawFieldValue(ctx, fieldName);
  return isFieldNonEmpty(resolved.value);
}

function normalizeExpectedTypeAnswer(filtered: FilterValue): string {
  const withoutAv = stripAvDirectives(filtered.value);
  const plain = filtered.isHtml ? stripHtmlToPlainText(withoutAv) : withoutAv;
  return plain.replace(/\r?\n/g, " ").trim();
}

function computeExpectedTypeAnswer(
  resolved: { value: string; isHtml: boolean },
  remainingFilters: readonly string[],
  fieldName: string,
  activeClozeOrdinal: number | null,
): string {
  if (activeClozeOrdinal !== null) {
    const mappedFilters = remainingFilters.map((filter) =>
      filter.toLowerCase() === "cloze" ? "cloze-only" : filter,
    );
    const filtered = applyFilterChain(
      { value: resolved.value, isHtml: resolved.isHtml },
      mappedFilters,
      fieldName,
      { activeOrdinal: activeClozeOrdinal, side: "back" },
    );
    return normalizeExpectedTypeAnswer(filtered);
  }

  const innerFiltered = applyFilterChain(
    { value: resolved.value, isHtml: resolved.isHtml },
    remainingFilters,
    fieldName,
  );
  return normalizeExpectedTypeAnswer(innerFiltered);
}

function renderTemplateNodes(nodes: readonly TemplateNode[], ctx: RenderContext): string {
  const parts: string[] = [];
  const clozeContext: ClozeFilterContext | undefined =
    ctx.activeClozeOrdinal !== null
      ? { activeOrdinal: ctx.activeClozeOrdinal, side: ctx.side }
      : undefined;

  for (const node of nodes) {
    if (node.type === "text") {
      parts.push(node.value);
      continue;
    }

    if (node.type === "section") {
      const truthy = isSectionTruthy(ctx, node.fieldName);
      if ((node.kind === "positive" && truthy) || (node.kind === "negative" && !truthy)) {
        parts.push(renderTemplateNodes(node.children, ctx));
      }
      continue;
    }

    // Field node
    const typeAnalysis = analyzeTypeFilters(node.filters);
    const resolved = resolveRawFieldValue(ctx, node.fieldName);

    if (typeAnalysis.isTypeFilter) {
      // Max 1 active type: control per card
      if (ctx.side === "front") {
        if (ctx.typeInRecorded) {
          continue;
        }
        ctx.typeInRecorded = true;
        const expectedAnswer = computeExpectedTypeAnswer(
          resolved,
          typeAnalysis.remainingFilters,
          node.fieldName,
          ctx.activeClozeOrdinal,
        );
        ctx.typeInSpec = {
          fieldName: node.fieldName,
          expectedAnswer,
          ignoreCase: typeAnalysis.ignoreCase,
          ignoreCombining: typeAnalysis.ignoreCombining,
        };
        ctx.controls.push({
          kind: "type_in",
          fieldName: node.fieldName,
          ignoreCase: typeAnalysis.ignoreCase,
          ignoreCombining: typeAnalysis.ignoreCombining,
        });
        // STRICT Front/Back separation: never embed expectedAnswer in front HTML
        parts.push(TYPE_INPUT_HTML);
      } else {
        // Back side: place diff slot for first type: tag
        if (ctx.typeInRecorded) {
          continue;
        }
        ctx.typeInRecorded = true;
        if (!ctx.typeInSpec) {
          ctx.typeInSpec = {
            fieldName: node.fieldName,
            expectedAnswer: computeExpectedTypeAnswer(
              resolved,
              typeAnalysis.remainingFilters,
              node.fieldName,
              ctx.activeClozeOrdinal,
            ),
            ignoreCase: typeAnalysis.ignoreCase,
            ignoreCombining: typeAnalysis.ignoreCombining,
          };
        }
        parts.push(TYPE_DIFF_SLOT_MARKER);
      }
      continue;
    }

    const ttsAnalysis = analyzeTtsFilters(node.filters);
    if (ttsAnalysis.isTtsFilter && ttsAnalysis.options) {
      const innerFiltered = applyFilterChain(
        { value: resolved.value, isHtml: resolved.isHtml },
        ttsAnalysis.remainingFilters,
        node.fieldName,
        clozeContext,
      );
      const speakableText = extractSpeakableTtsText(innerFiltered);
      if (speakableText) {
        parts.push(serializeAnkiTtsDirective(ttsAnalysis.options, speakableText));
      }
      continue;
    }

    const filtered = applyFilterChain(
      { value: resolved.value, isHtml: resolved.isHtml },
      node.filters,
      node.fieldName,
      clozeContext,
    );
    parts.push(renderFilterValueToHtml(filtered));
  }

  return parts.join("");
}

function buildDefaultUnansweredTypeHtml(expectedAnswer: string): string {
  return `<div class="openstudy-type-result" data-openstudy-type-result><code id="typeans"><span class="typeMissed">${escapeHtmlText(expectedAnswer)}</span></code></div>`;
}

function resolveTemplateForPrepare(
  noteType: NoteType,
  note: Pick<Note, "fields">,
  generationKey: string,
): {
  template: CardTemplate;
  templateName: string;
  activeClozeOrdinal: number | null;
  activeImageOcclusionGroupId: string | null;
} {
  switch (noteType.kind) {
    case "standard": {
      const template = noteType.cardTemplates.find((tpl) => tpl.id === generationKey);
      if (!template) {
        throw new Error(
          `Card Template "${generationKey}" not found on Note Type "${noteType.name}" (${noteType.id}).`,
        );
      }
      return {
        template,
        templateName: template.name,
        activeClozeOrdinal: null,
        activeImageOcclusionGroupId: null,
      };
    }
    case "cloze": {
      const activeClozeOrdinal = parseClozeGenerationKey(generationKey);
      if (activeClozeOrdinal === null) {
        throw new Error(
          `Invalid Cloze generationKey "${generationKey}" for Note Type "${noteType.name}" (${noteType.id}). Expected "c1", "c2", etc.`,
        );
      }
      const template = getPrimaryClozeTemplate(noteType);
      if (!template) {
        throw new Error(
          `Cloze Note Type "${noteType.name}" (${noteType.id}) has no Card Template.`,
        );
      }
      return {
        template,
        templateName: formatClozeCardDisplayName(template.name, activeClozeOrdinal),
        activeClozeOrdinal,
        activeImageOcclusionGroupId: null,
      };
    }
    case "image_occlusion": {
      if (!generationKey || generationKey.trim().length === 0) {
        throw new Error(
          `Invalid Image Occlusion generationKey "${generationKey}" for Note Type "${noteType.name}" (${noteType.id}).`,
        );
      }
      const template = getPrimaryImageOcclusionTemplate(noteType);
      if (!template) {
        throw new Error(
          `Image Occlusion Note Type "${noteType.name}" (${noteType.id}) has no Card Template.`,
        );
      }
      const ioField = getPrimaryImageOcclusionField(noteType);
      const matchingSpec = ioField
        ? listImageOcclusionCards(noteType, note).find(
            (spec) => spec.generationKey === generationKey,
          )
        : undefined;
      return {
        template,
        templateName:
          matchingSpec?.templateName ?? formatImageOcclusionCardDisplayName(template.name, 1, null),
        activeClozeOrdinal: null,
        activeImageOcclusionGroupId: generationKey,
      };
    }
    case "programmable":
      throw new Error(
        'CardRuntime currently supports "standard", "cloze", and "image_occlusion" Note Types; "programmable" is not yet implemented.',
      );
    default: {
      const exhaustive: never = noteType.kind;
      throw new Error(`Unsupported Note Type kind: ${exhaustive}`);
    }
  }
}

function renderCardFaces(input: PrepareCardInput) {
  const { noteType, note, generationKey, deckContext } = input;
  const { template, templateName, activeClozeOrdinal, activeImageOcclusionGroupId } =
    resolveTemplateForPrepare(noteType, note, generationKey);

  const deckSegments = splitHierarchyPath(deckContext.deckPath);
  const subdeckName =
    deckContext.subdeckName ?? deckSegments[deckSegments.length - 1] ?? deckContext.deckPath;

  const specialFields: Record<string, string> = {
    Deck: deckContext.deckPath,
    Subdeck: subdeckName,
    Tags: note.tags.join(" "),
    Type: noteType.name,
    Card: templateName,
    CardFlag: "",
  };

  const fieldKindsByLowerName = new Map(
    noteType.fields.map((field) => [field.name.toLowerCase(), field.kind]),
  );

  // Render Front
  const frontAst = parseTemplate(template.frontTemplate);
  const frontCtx: RenderContext = {
    side: "front",
    activeClozeOrdinal,
    activeImageOcclusionGroupId,
    fields: note.fields,
    fieldKindsByLowerName,
    specialFields,
    frontSideForBack: "",
    typeInRecorded: false,
    typeInSpec: null,
    controls: [],
  };

  const rawFrontHtml = renderTemplateNodes(frontAst, frontCtx);
  const frontAudioExtracted = extractAudioCues(rawFrontHtml, {
    mediaMimeTypes: input.mediaMimeTypes,
  });

  // Prepare FrontSide for back: already has front [sound:] and [anki:tts] extracted so front audio
  // and TTS never replay on Back, and strips front type-in <input> + front replay buttons.
  const frontSideForBack = stripTypeInputFromFrontSide(frontAudioExtracted.html);

  // Render Back
  const backAst = parseTemplate(template.backTemplate);
  const backCtx: RenderContext = {
    side: "back",
    activeClozeOrdinal,
    activeImageOcclusionGroupId,
    fields: note.fields,
    fieldKindsByLowerName,
    specialFields,
    frontSideForBack,
    typeInRecorded: false,
    typeInSpec: frontCtx.typeInSpec,
    controls: [],
  };

  const rawBackHtml = renderTemplateNodes(backAst, backCtx);
  const backAudioExtracted = extractAudioCues(rawBackHtml, {
    mediaMimeTypes: input.mediaMimeTypes,
  });
  return {
    templateName,
    rawFrontHtml,
    rawBackHtml,
    frontAudioExtracted,
    backAudioExtracted,
    controls: frontCtx.controls,
    typeInSpec: backCtx.typeInSpec,
  };
}

function renderedCardMediaIds(faces: ReturnType<typeof renderCardFaces>, css: string) {
  return extractMediaAssetIds({
    htmlSnippets: [faces.rawFrontHtml, faces.rawBackHtml],
    cssSnippets: [css],
    extraAssetIds: [...faces.frontAudioExtracted.audio, ...faces.backAudioExtracted.audio]
      .map((cue) => (cue.kind === "sound" ? cue.mediaAssetId : null))
      .filter((id): id is string => id !== null),
  });
}

/** Canonical media on the resolved faces, including Note Type CSS and host-owned audio. */
export function resolveCardMediaAssetIds(input: PrepareCardInput): readonly string[] {
  return renderedCardMediaIds(renderCardFaces(input), input.noteType.css);
}

export async function prepare(input: PrepareCardInput): Promise<PreparedCard> {
  const { noteType, generationKey } = input;
  const faces = renderCardFaces(input);
  const { templateName, frontAudioExtracted, backAudioExtracted, controls, typeInSpec } = faces;
  const frontMediaAssetIds = extractMediaAssetIds({
    htmlSnippets: [frontAudioExtracted.html],
    cssSnippets: [noteType.css],
    extraAssetIds: frontAudioExtracted.audio
      .map((cue) => (cue.kind === "sound" ? cue.mediaAssetId : null))
      .filter((id): id is string => id !== null),
  });

  const backHtml = typeInSpec
    ? backAudioExtracted.html.replace(
        TYPE_DIFF_SLOT_MARKER,
        buildDefaultUnansweredTypeHtml(typeInSpec.expectedAnswer),
      )
    : backAudioExtracted.html;

  const backMediaAssetIds = extractMediaAssetIds({
    htmlSnippets: [backHtml],
    cssSnippets: [noteType.css],
    extraAssetIds: backAudioExtracted.audio
      .map((cue) => (cue.kind === "sound" ? cue.mediaAssetId : null))
      .filter((id): id is string => id !== null),
  });

  return {
    generationKey,
    noteTypeKind: noteType.kind,
    templateName,
    seed: input.seed ?? `${generationKey}:0`,
    css: noteType.css,
    front: {
      html: frontAudioExtracted.html,
      css: noteType.css,
      audio: frontAudioExtracted.audio,
      mediaAssetIds: frontMediaAssetIds,
      controls,
      hasTypeIn: controls.some((c) => c.kind === "type_in"),
    },
    back: {
      html: backHtml,
      css: noteType.css,
      audio: backAudioExtracted.audio,
      mediaAssetIds: backMediaAssetIds,
    },
    mediaAssetIds: renderedCardMediaIds(faces, noteType.css),
    typeIn: typeInSpec,
  };
}

const TYPE_RESULT_BLOCK_PATTERN =
  /<div class="openstudy-type-result" data-openstudy-type-result>[\s\S]*?<\/div>/;

export async function grade(
  prepared: PreparedCard,
  submission: CardSubmission,
): Promise<GradeCardResult> {
  if (!prepared.typeIn) {
    const normalizedSubmitted = normalizeTypeInText(submission.submittedAnswer);
    return {
      seed: prepared.seed,
      submittedAnswer: normalizedSubmitted,
      gradingResult: {
        passed: true,
        expected: "",
        submitted: normalizedSubmitted,
        segments: [],
      },
      diffHtml: "",
      backHtml: prepared.back.html,
    };
  }

  const computed = gradeTypeInAnswer(prepared.typeIn, submission.submittedAnswer);
  const wrappedDiff = `<div class="openstudy-type-result" data-openstudy-type-result>${computed.diffHtml}</div>`;
  const backHtml = TYPE_RESULT_BLOCK_PATTERN.test(prepared.back.html)
    ? prepared.back.html.replace(TYPE_RESULT_BLOCK_PATTERN, () => wrappedDiff)
    : `${prepared.back.html}\n${wrappedDiff}`;

  return {
    seed: prepared.seed,
    submittedAnswer: computed.normalizedSubmitted,
    gradingResult: computed.gradingResult,
    diffHtml: computed.diffHtml,
    backHtml,
  };
}

export function createCardRuntime(): CardRuntime {
  return {
    listCards,
    prepare,
    grade,
  };
}

export const cardRuntime: CardRuntime = createCardRuntime();
