import { type Note, type NoteType, splitHierarchyPath } from "@openstudy/domain";
import {
  analyzeTtsFilters,
  analyzeTypeFilters,
  applyFilterChain,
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

export async function listCards(
  noteType: NoteType,
  note: Pick<Note, "fields">,
): Promise<readonly CardSpec[]> {
  return listStandardCards(noteType, note);
}

interface RenderContext {
  readonly side: "front" | "back";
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
  const isHtml = fieldKind !== "plain_text";
  return { value: lookup.value, isHtml, exists: true };
}

function isSectionTruthy(ctx: RenderContext, fieldName: string): boolean {
  const resolved = resolveRawFieldValue(ctx, fieldName);
  return isFieldNonEmpty(resolved.value);
}

function normalizeExpectedTypeAnswer(filtered: FilterValue): string {
  const withoutAv = stripAvDirectives(filtered.value);
  const plain = filtered.isHtml ? stripHtmlToPlainText(withoutAv) : withoutAv;
  return plain.replace(/\r?\n/g, " ").trim();
}

function renderTemplateNodes(nodes: readonly TemplateNode[], ctx: RenderContext): string {
  const parts: string[] = [];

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
        const innerFiltered = applyFilterChain(
          { value: resolved.value, isHtml: resolved.isHtml },
          typeAnalysis.remainingFilters,
          node.fieldName,
        );
        const expectedAnswer = normalizeExpectedTypeAnswer(innerFiltered);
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
          const innerFiltered = applyFilterChain(
            { value: resolved.value, isHtml: resolved.isHtml },
            typeAnalysis.remainingFilters,
            node.fieldName,
          );
          ctx.typeInSpec = {
            fieldName: node.fieldName,
            expectedAnswer: normalizeExpectedTypeAnswer(innerFiltered),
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
    );
    parts.push(renderFilterValueToHtml(filtered));
  }

  return parts.join("");
}

function buildDefaultUnansweredTypeHtml(expectedAnswer: string): string {
  return `<div class="openstudy-type-result" data-openstudy-type-result><code id="typeans"><span class="typeMissed">${escapeHtmlText(expectedAnswer)}</span></code></div>`;
}

export async function prepare(input: PrepareCardInput): Promise<PreparedCard> {
  const { noteType, note, generationKey, deckContext } = input;
  assertStandardNoteType(noteType);

  const template = noteType.cardTemplates.find((tpl) => tpl.id === generationKey);
  if (!template) {
    throw new Error(
      `Card Template "${generationKey}" not found on Note Type "${noteType.name}" (${noteType.id}).`,
    );
  }

  const deckSegments = splitHierarchyPath(deckContext.deckPath);
  const subdeckName =
    deckContext.subdeckName ?? deckSegments[deckSegments.length - 1] ?? deckContext.deckPath;

  const specialFields: Record<string, string> = {
    Deck: deckContext.deckPath,
    Subdeck: subdeckName,
    Tags: note.tags.join(" "),
    Type: noteType.name,
    Card: template.name,
    CardFlag: "",
  };

  const fieldKindsByLowerName = new Map(
    noteType.fields.map((field) => [field.name.toLowerCase(), field.kind]),
  );

  // Render Front
  const frontAst = parseTemplate(template.frontTemplate);
  const frontCtx: RenderContext = {
    side: "front",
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
  const frontMediaAssetIds = extractMediaAssetIds({
    htmlSnippets: [frontAudioExtracted.html],
    cssSnippets: [noteType.css],
    extraAssetIds: frontAudioExtracted.audio
      .map((cue) => (cue.kind === "sound" ? cue.mediaAssetId : null))
      .filter((id): id is string => id !== null),
  });

  // Prepare FrontSide for back: already has front [sound:] and [anki:tts] extracted so front audio
  // and TTS never replay on Back, and strips front type-in <input> + front replay buttons.
  const frontSideForBack = stripTypeInputFromFrontSide(frontAudioExtracted.html);

  // Render Back
  const backAst = parseTemplate(template.backTemplate);
  const backCtx: RenderContext = {
    side: "back",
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
  const typeInSpec = backCtx.typeInSpec;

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

  const allMediaAssetIds = extractMediaAssetIds({
    htmlSnippets: [rawFrontHtml, rawBackHtml],
    cssSnippets: [noteType.css],
    extraAssetIds: [
      ...frontAudioExtracted.audio.map((c) => (c.kind === "sound" ? c.mediaAssetId : null)),
      ...backAudioExtracted.audio.map((c) => (c.kind === "sound" ? c.mediaAssetId : null)),
    ].filter((id): id is string => id !== null),
  });

  return {
    generationKey,
    noteTypeKind: noteType.kind,
    templateName: template.name,
    seed: input.seed ?? `${generationKey}:0`,
    css: noteType.css,
    front: {
      html: frontAudioExtracted.html,
      css: noteType.css,
      audio: frontAudioExtracted.audio,
      mediaAssetIds: frontMediaAssetIds,
      controls: frontCtx.controls,
      hasTypeIn: frontCtx.controls.some((c) => c.kind === "type_in"),
    },
    back: {
      html: backHtml,
      css: noteType.css,
      audio: backAudioExtracted.audio,
      mediaAssetIds: backMediaAssetIds,
    },
    mediaAssetIds: allMediaAssetIds,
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
