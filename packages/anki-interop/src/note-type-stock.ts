import {
  BUILTIN_NOTE_TYPES,
  type NoteTypeKind,
  type SeededBuiltInNoteTypeKind,
} from "@openstudy/domain";
import {
  ANKI_IO_BACK,
  ANKI_IO_CSS,
  ANKI_IO_FIELDS,
  ANKI_IO_FRONT,
} from "./native-image-occlusion-export";
import type { AnkiNotetype, AnkiNotetypeKind, AnkiOriginalStockKind } from "./types";

export const ANKI_NOTE_TYPE_KIND: Record<NoteTypeKind, AnkiNotetypeKind | null> = {
  standard: "normal",
  cloze: "cloze",
  image_occlusion: "cloze",
  programmable: null,
};

export const ANKI_STOCK_KIND: Record<SeededBuiltInNoteTypeKind, AnkiOriginalStockKind> = {
  basic: "basic",
  basic_reversed: "basic_and_reversed",
  basic_optional_reversed: "basic_optional_reversed",
  basic_type_in: "basic_typing",
  cloze: "cloze",
  image_occlusion: "image_occlusion",
};

export function matchAnkiBuiltInNoteType(source: AnkiNotetype) {
  const spec = BUILTIN_NOTE_TYPES.find(
    ({ builtInKind, name }) =>
      ANKI_STOCK_KIND[builtInKind] === source.originalStockKind && name === source.name,
  );
  if (!spec) return undefined;
  const isIo = spec.kind === "image_occlusion";
  if (
    source.kind !== ANKI_NOTE_TYPE_KIND[spec.kind] ||
    source.css !== (isIo ? ANKI_IO_CSS : spec.css) ||
    source.sortFieldIndex !==
      (isIo ? 2 : spec.fields.findIndex(({ isSortField }) => isSortField)) ||
    source.fields.length !== (isIo ? ANKI_IO_FIELDS.length : spec.fields.length) ||
    source.templates.length !== spec.cardTemplates.length
  )
    return undefined;
  const fieldsMatch = source.fields.every(({ name, ordinal, rtl, sticky, plainText, tag }) => {
    if (isIo)
      return name === ANKI_IO_FIELDS[ordinal] && tag === ordinal && !rtl && !sticky && !plainText;
    const field = spec.fields[ordinal];
    return (
      field &&
      field.name === name &&
      field.rtl === rtl &&
      field.sticky === sticky &&
      plainText === (field.kind === "plain_text") &&
      tag === null
    );
  });
  const templatesMatch = source.templates.every(
    ({ name, ordinal, targetDeckId, questionFormat, answerFormat }) => {
      const template = spec.cardTemplates[ordinal];
      return (
        template &&
        template.name === name &&
        targetDeckId === null &&
        questionFormat === (isIo ? ANKI_IO_FRONT : template.frontTemplate) &&
        answerFormat === (isIo ? ANKI_IO_BACK : template.backTemplate)
      );
    },
  );
  return fieldsMatch && templatesMatch ? spec : undefined;
}
