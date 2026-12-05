import { createHash } from "node:crypto";
import {
  escapeHtmlAttribute,
  listCardsSync,
  parseClozeGenerationKey,
  stripHtmlToPlainText,
} from "@openstudy/card-runtime";
import {
  type Card,
  DEFAULT_DECK_PRESET_CONFIG,
  type Deck,
  type DeckPreset,
  type FilteredDeck,
  getDeckAncestorIds,
  type ImageOcclusionPayload,
  type MediaAsset,
  type Note,
  type NoteType,
  parseImageOcclusionPayload,
  resolveDeckPath,
} from "@openstudy/domain";
import { normalizeFsrsWeights } from "@openstudy/scheduler";
import { type AnkiArchiveContent, ankiFieldChecksum, writeAnkiArchive } from "./archive-writer";
import type { AnkiNoteTypeBinding } from "./content-import";
import {
  ANKI_EMPTY_DECK_COMMON,
  encodeAnkiDeckPreset,
  encodeAnkiFilteredDeck,
} from "./deck-export";
import { allocateAnkiNames, ankiNameKey } from "./export-names";
import {
  type AnkiExportOptions,
  type AnkiExportReport,
  includesAnkiExportScheduling,
} from "./export-report";
import { type ExportFinding, planAnkiExportMedia, type ReadExportMedia } from "./media-export";
import { MAX_CLOZE_NUMBER } from "./native-image-occlusion";
import {
  ANKI_IO_BACK,
  ANKI_IO_CSS,
  ANKI_IO_FIELDS,
  ANKI_IO_FRONT,
  encodeNativeAnkiImageOcclusion,
} from "./native-image-occlusion-export";
import { ANKI_NOTE_TYPE_KIND, ANKI_STOCK_KIND } from "./note-type-stock";
import { type AnkiExportReview, encodeAnkiReviews } from "./review-export";
import {
  type AnkiExportClock,
  createAnkiExportClock,
  encodeAnkiCardSchedule,
} from "./scheduling-export";
import type { AnkiDeck, AnkiNotetype, AnkiNotetypeField } from "./types";

export interface AnkiExportCollection {
  readonly timestampMs: number;
  readonly rolloverHour?: number;
  readonly timezone?: string;
  readonly decks: readonly Deck[];
  readonly presets: readonly DeckPreset[];
  readonly filteredDecks: readonly FilteredDeck[];
  readonly noteTypes: readonly NoteType[];
  readonly notes: readonly Note[];
  readonly cards: readonly Card[];
  readonly reviews?: readonly AnkiExportReview[];
  readonly noteTypeBindings?: ReadonlyMap<string, AnkiNoteTypeBinding>;
  readonly originalNoteGuids: ReadonlyMap<string, string>;
  readonly mediaAssets: readonly MediaAsset[];
}

function byId<T extends { id: string }>(records: readonly T[]): Map<string, T> {
  return new Map(records.map((record) => [record.id, record]));
}

// Anki Check Database treats Note and Card IDs as creation timestamps. Use a fixed
// historical range so the mapping stays the same across exports, replacements and clock
// changes. These synthetic dates intentionally do not stand in for actual creation time.
const ANKI_ID_START_MS = Date.UTC(2006, 0, 1);
const ANKI_ID_RANGE_MS = Date.UTC(2020, 0, 1) - ANKI_ID_START_MS;

function ankiIdCandidate(kind: string, id: string, salt: number) {
  const hash = createHash("sha256")
    .update(JSON.stringify([kind, id, salt]))
    .digest()
    .readUIntBE(0, 6);
  return kind === "Card" || kind === "Note" ? ANKI_ID_START_MS + (hash % ANKI_ID_RANGE_MS) : hash;
}

export function primaryAnkiId(kind: "Card" | "Note", id: string): number {
  return ankiIdCandidate(kind, id, 0);
}

function ankiIds(ids: Iterable<string>, kind: string, defaultId?: string) {
  const mapping = new Map<string, number>();
  const used = new Set<number>([1]);
  for (const id of [...ids].sort()) {
    if (id === defaultId) {
      mapping.set(id, 1);
      continue;
    }
    let salt = 0;
    let candidate: number;
    do {
      candidate = ankiIdCandidate(kind, id, salt++);
    } while (candidate < 2 || used.has(candidate));
    used.add(candidate);
    mapping.set(id, candidate);
  }
  return (id: string): number => {
    const mapped = mapping.get(id);
    if (mapped === undefined) throw new Error(`Missing Anki ${kind} ID`);
    return mapped;
  };
}

export function allocateAnkiCardIds(activeCardIds: Iterable<string>) {
  return ankiIds(activeCardIds, "Card");
}

export function allocateAnkiNoteIds(activeNoteIds: Iterable<string>) {
  return ankiIds(activeNoteIds, "Note");
}

function noteGuids(collection: AnkiExportCollection, finding: ExportFinding) {
  const reserved = new Set(collection.originalNoteGuids.values());
  const generated = new Set<string>();
  const counts = new Map<string, number>();
  for (const guid of collection.originalNoteGuids.values())
    counts.set(guid, (counts.get(guid) ?? 0) + 1);
  const digits = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
  return (id: string) => {
    const imported = collection.originalNoteGuids.get(id);
    if (imported?.trim() && !imported.includes("\x00") && counts.get(imported) === 1)
      return imported;
    if (imported)
      finding("degradation", "Invalid or ambiguous imported Anki Note GUIDs were replaced.");
    for (let salt = 0; ; salt++) {
      let value = createHash("sha256")
        .update(JSON.stringify(["note-guid", id, salt]))
        .digest()
        .readBigUInt64BE();
      let guid = "";
      do {
        guid += digits[Number(value % 62n)];
        value /= 62n;
      } while (value);
      if (!reserved.has(guid) && !generated.has(guid)) {
        generated.add(guid);
        return guid;
      }
    }
  };
}

function collectScope(decks: ReadonlyMap<string, Deck>, options: AnkiExportOptions) {
  if (options.scope.format === "colpkg") return new Set(decks.keys());
  const requested = new Set(options.scope.deckIds);
  if (!requested.size || [...requested].some((id) => !decks.has(id))) return null;
  return new Set(
    [...decks.keys()].filter(
      (id) =>
        requested.has(id) ||
        getDeckAncestorIds(id, decks).some((parentId) => requested.has(parentId)),
    ),
  );
}

type MemberBindings = AnkiNoteTypeBinding["fields"];

function exportMemberId(nativeId: string, source: MemberBindings, kind: string): bigint | null {
  const bound = source.find((member) => member.nativeId === nativeId);
  return bound?.sourceId
    ? BigInt(bound.sourceId)
    : bound
      ? null
      : BigInt(ankiIds([nativeId], kind)(nativeId));
}

function nativeOcclusionFields(type: NoteType, binding: MemberBindings) {
  const canonicalFields = ANKI_IO_FIELDS.flatMap((name, tag) => {
    const field = type.fields.find((field) => field.name === name);
    if (!field && tag === 4) return [];
    return [{ name, tag, id: field?.id ?? name }];
  });
  // Verified incoming roles can be localized or reordered; only the image role has no
  // native Note field. Fill that role at the gap rather than reassigning bound ordinals.
  const ordinals = new Set(binding.map(({ ordinal }) => ordinal));
  const imageOrdinal = canonicalFields.findIndex((_, index) => !ordinals.has(index));
  const canPreserve =
    binding.length === canonicalFields.length - 1 &&
    imageOrdinal >= 0 &&
    ordinals.size === binding.length &&
    binding.every(({ ordinal }) => ordinal >= 0 && ordinal < canonicalFields.length) &&
    canonicalFields.every(
      ({ id, tag }) => tag === 1 || binding.some(({ nativeId }) => nativeId === id),
    );
  if (!canPreserve) return canonicalFields;
  const usedNames = new Set(binding.map(({ name }) => ankiNameKey(name)));
  let imageName = "Image";
  for (let suffix = 2; usedNames.has(ankiNameKey(imageName)); suffix++)
    imageName = `Image (${suffix})`;
  return canonicalFields
    .map((field) => {
      const bound = binding.find(({ nativeId }) => nativeId === field.id);
      return {
        ...field,
        name: field.tag === 1 ? imageName : (bound?.name ?? field.name),
        order: field.tag === 1 ? imageOrdinal : (bound?.ordinal ?? field.tag),
      };
    })
    .sort((a, b) => a.order - b.order);
}

function projectNoteType(
  type: NoteType,
  id: number,
  name: string,
  renamedTemplates: Set<string>,
  binding: AnkiNoteTypeBinding | undefined,
  targetDeck: (id: string | null) => number | null,
  media: ReturnType<typeof planAnkiExportMedia>,
  finding: ExportFinding,
): AnkiNotetype {
  const kind = ANKI_NOTE_TYPE_KIND[type.kind];
  if (!kind) throw new Error("Unsupported Anki Note Type kind");
  const isIo = type.kind === "image_occlusion";
  const modifiedSecs = Math.floor(type.updatedAt / 1000);
  const wireFields = isIo
    ? nativeOcclusionFields(type, binding?.fields ?? []).map((field) => ({
        ...field,
        sticky: false,
        rtl: false,
        kind: "rich_text",
        isSortField: field.tag === 2,
      }))
    : type.fields
        .toSorted((a, b) => a.ordinal - b.ordinal)
        .map((field) => ({ ...field, tag: null }));
  const fields: AnkiNotetypeField[] = wireFields.map((field, ordinal) => ({
    ordinal,
    name: field.name,
    id: exportMemberId(
      field.id,
      field.tag === 1 ? [] : (binding?.fields ?? []),
      `field:${type.id}`,
    ),
    sticky: field.sticky,
    rtl: field.rtl,
    fontName: "Arial",
    fontSize: 20,
    description: "",
    plainText: field.kind === "plain_text",
    collapsed: false,
    excludeFromSearch: field.tag === 0 || field.tag === 1,
    tag: field.tag,
    preventDeletion: field.tag !== null && field.tag < 4,
  }));
  const nameByTag = new Map(fields.map(({ name, tag }) => [tag, name]));
  const occlusionFace = (face: string) =>
    face.replace(
      /\{\{([#/]?)(cloze:)?(Occlusion|Image|Header|Back Extra)\}\}/g,
      (_match, section: string, filter: string | undefined, key: (typeof ANKI_IO_FIELDS)[number]) =>
        `{{${section}${filter ?? ""}${nameByTag.get(ANKI_IO_FIELDS.indexOf(key)) ?? key}}}`,
    );
  const sortedTemplates = type.cardTemplates.toSorted((a, b) => a.ordinal - b.ordinal);
  const templateNames = allocateAnkiNames(sortedTemplates);
  const templates = sortedTemplates.map((template, ordinal) => {
    const name = templateNames.get(template.id) ?? template.name;
    if (name !== template.name) {
      renamedTemplates.add(ankiNameKey(template.name));
      finding("degradation", "Duplicate Card Template names were renamed for Anki.");
    }
    return {
      ordinal,
      name,
      modifiedSecs,
      questionFormat: isIo
        ? occlusionFace(ANKI_IO_FRONT)
        : media.rewriteHtml(template.frontTemplate),
      answerFormat: isIo ? occlusionFace(ANKI_IO_BACK) : media.rewriteHtml(template.backTemplate),
      browserQuestionFormat: "",
      browserAnswerFormat: "",
      targetDeckId: targetDeck(template.deckOverrideId),
      browserFontName: "",
      browserFontSize: 0,
      id: exportMemberId(template.id, binding?.templates ?? [], `template:${type.id}`),
    };
  });
  if (isIo) {
    finding(
      "degradation",
      "Native Image Occlusion uses Anki mask styling and geometry precision; presentation and shape labels may differ.",
    );
  } else if (
    templates.some(({ questionFormat, answerFormat }) =>
      /\b(?:pycmd|bridgeCommand|AnkiDroidJS)\b/.test(questionFormat + answerFormat),
    )
  ) {
    finding(
      "degradation",
      "Retained Card Template hooks may require features or add-ons unavailable in the receiving Anki client.",
    );
  }
  return {
    id,
    name,
    modifiedSecs,
    kind,
    sortFieldIndex: Math.max(
      0,
      wireFields.findIndex((field) => field.isSortField),
    ),
    css: isIo ? ANKI_IO_CSS : media.rewriteCss(type.css),
    latexPre: "",
    latexPost: "",
    latexSvg: false,
    originalId: null,
    originalStockKind: isIo
      ? "image_occlusion"
      : type.builtInKind
        ? ANKI_STOCK_KIND[type.builtInKind]
        : "unknown",
    requirements: [],
    fields,
    templates,
  };
}

function projectDecks(
  collection: AnkiExportCollection,
  types: ReadonlyMap<string, NoteType>,
  active: ReadonlyMap<string, Deck>,
  scope: ReadonlySet<string>,
  format: "apkg" | "colpkg",
  clock: AnkiExportClock | null,
  finding: ExportFinding,
) {
  const ids = new Set(scope);
  for (const type of types.values())
    for (const template of type.cardTemplates) {
      if (template.deckOverrideId && active.has(template.deckOverrideId))
        ids.add(template.deckOverrideId);
      else if (template.deckOverrideId)
        finding("omission", "Card Template Home Deck overrides to unavailable Decks were omitted.");
    }
  for (const id of ids) for (const parentId of getDeckAncestorIds(id, active)) ids.add(parentId);
  const deckId = ankiIds(
    [...active.keys(), ...collection.filteredDecks.map(({ id }) => id)],
    "Deck",
    [...active.values()].find(({ isDefault }) => isDefault)?.id,
  );
  const presetId = ankiIds(
    collection.presets.map(({ id }) => id),
    "Deck Preset",
    collection.presets.find(({ isDefault }) => isDefault)?.id,
  );
  const siblings = new Map<string | null, Deck[]>();
  for (const deck of active.values()) {
    const list = siblings.get(deck.parentDeckId);
    if (list) list.push(deck);
    else siblings.set(deck.parentDeckId, [deck]);
  }
  const mappedDecks = new Map<string, Deck>();
  for (const group of siblings.values()) {
    const names = allocateAnkiNames(
      group.toSorted(
        (a, b) => Number(b.isDefault) - Number(a.isDefault) || a.id.localeCompare(b.id),
      ),
    );
    for (const deck of group)
      mappedDecks.set(deck.id, { ...deck, name: names.get(deck.id) ?? deck.name });
  }
  const renamedDeckPaths = new Set<string>();
  const exportedPresets = new Set<string>();
  const decks: AnkiDeck[] = [];
  for (const id of ids) {
    const deck = active.get(id);
    if (!deck) continue;
    exportedPresets.add(deck.presetId);
    const { dailyLimits, todayDailyLimits, desiredRetention, examDeadline } = deck.overrides;
    const datedLimits = todayDailyLimits ?? (dailyLimits?.studyDay ? dailyLimits : undefined);
    const activeLimits =
      clock && datedLimits?.studyDay === clock.studyDay ? datedLimits : undefined;
    if (datedLimits && !activeLimits)
      finding("omission", "Expired or excluded today-only Deck limits were omitted.");
    const todayLimit = (limit: number | null | undefined) =>
      clock && limit != null ? { limit, today: clock.studyDayIndex } : null;
    if (examDeadline) finding("omission", "Exam Deadlines were omitted.");
    const name = resolveDeckPath(id, mappedDecks);
    const originalPath = resolveDeckPath(id, active);
    if (originalPath !== name) {
      renamedDeckPaths.add(ankiNameKey(originalPath));
      finding("degradation", "Duplicate Deck paths were renamed for Anki.");
    }
    decks.push({
      id: deckId(id),
      name,
      modifiedSecs: Math.floor(deck.updatedAt / 1000),
      kind: "normal",
      common: ANKI_EMPTY_DECK_COMMON,
      configId: presetId(deck.presetId),
      extendNew: 0,
      extendReview: 0,
      description: "",
      markdownDescription: false,
      reviewLimit: dailyLimits?.studyDay ? null : (dailyLimits?.reviewsPerDay ?? null),
      newLimit: dailyLimits?.studyDay ? null : (dailyLimits?.newPerDay ?? null),
      reviewLimitToday: todayLimit(activeLimits?.reviewsPerDay),
      newLimitToday: todayLimit(activeLimits?.newPerDay),
      desiredRetention: desiredRetention ?? null,
    });
  }
  const global =
    collection.presets.find(({ isDefault }) => isDefault)?.config ?? DEFAULT_DECK_PRESET_CONFIG;
  const deckConfigs = collection.presets
    .filter(({ id }) => format === "colpkg" || exportedPresets.has(id))
    .map((preset) => {
      const { blob, issues } = encodeAnkiDeckPreset(
        clock
          ? { ...preset.config, fsrsWeights: normalizeFsrsWeights(preset.config) }
          : preset.config,
      );
      for (const issue of issues) finding("degradation", issue);
      if (
        preset.config.newCardsIgnoreReviewLimit !== global.newCardsIgnoreReviewLimit ||
        preset.config.learnAheadMinutes !== global.learnAheadMinutes
      )
        finding(
          "degradation",
          "Anki stores Learn Ahead and New Card review-limit behavior globally; the default Deck Preset's values were used.",
        );
      return {
        ...blob,
        id: presetId(preset.id),
        name: preset.name,
        modifiedSecs: Math.floor(preset.updatedAt / 1000),
      };
    });
  return {
    decks,
    deckConfigs,
    deckId,
    targetDeck: (id: string | null) => (id && ids.has(id) ? deckId(id) : null),
    global,
    renamedDeckPaths,
  };
}

function appendFilteredDecks(
  collection: AnkiExportCollection,
  deckData: ReturnType<typeof projectDecks>,
  format: "apkg" | "colpkg",
  renamedNoteTypes: ReadonlySet<string>,
  renamedTemplates: ReadonlySet<string>,
  finding: ExportFinding,
) {
  const { decks, deckId, renamedDeckPaths } = deckData;
  const names = new Set(decks.map(({ name }) => ankiNameKey(name)));
  if (format === "colpkg") {
    for (const deck of collection.filteredDecks) {
      const encoded = encodeAnkiFilteredDeck(deck, deckId(deck.id), {
        renamedDeckPaths,
        renamedNoteTypes,
        renamedTemplates,
      });
      const name = ankiNameKey(deck.name);
      if (!encoded || deck.name.includes("::") || names.has(name)) {
        finding(
          "omission",
          "Filtered Deck definitions with unsupported searches or conflicting names were omitted.",
        );
        continue;
      }
      names.add(name);
      decks.push(encoded);
    }
  } else
    finding(
      "omission",
      "Filtered Deck definitions are only included in full Collection exports.",
      collection.filteredDecks.length,
    );
}

function normalizeField(value: string, finding: ExportFinding): string {
  if (/\[(?:latex|\$\$?)\]/i.test(value))
    finding(
      "degradation",
      "LaTeX source was retained without compiled output; it may require a compatible Anki client.",
    );
  if (!value.includes("\x00") && !value.includes("\x1f")) return value;
  finding("degradation", "Anki field separators or NUL characters were removed from Note fields.");
  return value.replaceAll("\x00", "").replaceAll("\x1f", "");
}

function exportCardOrdinals(
  type: NoteType,
  specs: ReturnType<typeof listCardsSync>,
  occlusionOrdinals: ReadonlyMap<string, number> | undefined,
): ReadonlyMap<string, number> | null {
  const kind = type.kind;
  switch (kind) {
    case "standard":
      return new Map(
        type.cardTemplates
          .toSorted((a, b) => a.ordinal - b.ordinal)
          .map(({ id }, index) => [id, index]),
      );
    case "cloze":
      return new Map(
        specs.flatMap(({ generationKey }) => {
          const ordinal = parseClozeGenerationKey(generationKey);
          return ordinal && ordinal <= MAX_CLOZE_NUMBER
            ? [[generationKey, ordinal - 1] as const]
            : [];
        }),
      );
    case "image_occlusion":
      return occlusionOrdinals ?? null;
    case "programmable":
      return null;
    default: {
      const exhaustive: never = kind;
      throw new Error(`Unhandled Note Type kind: ${String(exhaustive)}`);
    }
  }
}

export function createAnkiExport(
  collection: AnkiExportCollection,
  options: AnkiExportOptions,
  readMedia: ReadExportMedia,
) {
  const findings = new Map<string, AnkiExportReport["findings"][number]>();
  const finding: ExportFinding = (kind, reason, count = 1) => {
    if (count > 0)
      findings.set(reason, { kind, reason, count: (findings.get(reason)?.count ?? 0) + count });
  };
  const activeDecks = byId(collection.decks.filter(({ trashedAt }) => trashedAt === null));
  const scope = collectScope(activeDecks, options);
  if (!scope) throw new InvalidAnkiExportScope("Select at least one active Deck to export.");
  const full = options.scope.format === "colpkg";
  const clock = includesAnkiExportScheduling(options)
    ? createAnkiExportClock(
        collection.timestampMs,
        collection.timezone ?? "UTC",
        collection.rolloverHour ?? 4,
      )
    : null;
  const presetsById = byId(collection.presets);
  const activeNotes = byId(collection.notes.filter(({ trashedAt }) => trashedAt === null));
  const typesById = byId(collection.noteTypes);
  const scopedCards = new Map<string, Card[]>();
  for (const card of collection.cards) {
    if (card.trashedAt !== null || !scope.has(card.deckId) || !activeNotes.has(card.noteId))
      continue;
    const existing = scopedCards.get(card.noteId);
    if (existing) existing.push(card);
    else scopedCards.set(card.noteId, [card]);
  }
  const selectedNotes: Note[] = [];
  const ioByNote = new Map<
    string,
    {
      payload: ImageOcclusionPayload;
      encoding: NonNullable<ReturnType<typeof encodeNativeAnkiImageOcclusion>>;
    }
  >();
  const types = new Map<string, NoteType>();
  if (full)
    for (const type of collection.noteTypes)
      if (ANKI_NOTE_TYPE_KIND[type.kind]) types.set(type.id, type);
  for (const note of activeNotes.values()) {
    if (!scopedCards.has(note.id)) {
      if (full) finding("omission", "Active Notes with no exportable Cards were omitted.");
      continue;
    }
    const type = typesById.get(note.noteTypeId);
    if (!type || !ANKI_NOTE_TYPE_KIND[type.kind]) {
      finding("omission", "Notes using unavailable or programmable Note Types were omitted.");
      continue;
    }
    if (type.kind === "image_occlusion") {
      const field = type.fields.find(({ kind }) => kind === "image_occlusion");
      const parsed = field && parseImageOcclusionPayload(note.fields[field.name] ?? "");
      const payload = parsed?.ok ? parsed.value : null;
      const encoding = payload && encodeNativeAnkiImageOcclusion(payload);
      if (!payload || !encoding) {
        finding(
          "omission",
          "Image Occlusion Notes with geometry or group counts Anki cannot represent were omitted.",
        );
        continue;
      }
      ioByNote.set(note.id, { payload, encoding });
    }
    selectedNotes.push(note);
    types.set(type.id, type);
  }
  finding(
    "degradation",
    "Anki uses synthetic creation dates for exported Notes and Cards. Creation dates and order added are not preserved.",
    selectedNotes.length,
  );
  if (full)
    finding(
      "omission",
      "Programmable Note Types are not supported in Anki exports.",
      collection.noteTypes.filter(({ kind }) => kind === "programmable").length,
    );
  const media = planAnkiExportMedia(
    selectedNotes,
    types,
    collection.mediaAssets,
    options.includeMedia,
    readMedia,
    finding,
  );
  const deckData = projectDecks(
    collection,
    types,
    activeDecks,
    scope,
    options.scope.format,
    clock,
    finding,
  );
  const noteId = allocateAnkiNoteIds(activeNotes.keys());
  const cardId = allocateAnkiCardIds(
    collection.cards.filter(({ trashedAt }) => trashedAt === null).map(({ id }) => id),
  );
  const typeId = ankiIds(typesById.keys(), "Note Type");
  const guid = noteGuids(collection, finding);
  const names = allocateAnkiNames(
    collection.noteTypes
      .filter(({ kind }) => kind !== "programmable")
      .toSorted(
        (a, b) =>
          Number(Boolean(b.builtInKind)) - Number(Boolean(a.builtInKind)) ||
          a.id.localeCompare(b.id),
      ),
    120,
  );
  const renamedNoteTypes = new Set<string>();
  const renamedTemplates = new Set<string>();
  const notetypes = [...types.values()].map((type) => {
    const name = names.get(type.id) ?? type.name;
    if (name !== type.name) {
      renamedNoteTypes.add(ankiNameKey(type.name));
      finding("degradation", "Duplicate Note Type names were renamed for Anki.");
    }
    return projectNoteType(
      type,
      typeId(type.id),
      name,
      renamedTemplates,
      collection.noteTypeBindings?.get(type.id),
      deckData.targetDeck,
      media,
      finding,
    );
  });
  appendFilteredDecks(
    collection,
    deckData,
    options.scope.format,
    renamedNoteTypes,
    renamedTemplates,
    finding,
  );
  const ankiTypes = new Map(notetypes.map((type) => [type.id, type]));
  const notes: AnkiArchiveContent["notes"][number][] = [];
  const cards: AnkiArchiveContent["cards"][number][] = [];
  const exportedCardIds = new Map<string, number>();
  for (const note of selectedNotes.toSorted((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))) {
    const type = types.get(note.noteTypeId);
    const target = ankiTypes.get(typeId(note.noteTypeId));
    if (!type || !target) continue;
    const io = ioByNote.get(note.id);
    const image = io && media.filenames.get(io.payload.imageAssetId);
    if (io && (!image || (options.includeMedia && !media.available.has(io.payload.imageAssetId)))) {
      finding("omission", "Image Occlusion Notes without a base image Media Asset were omitted.");
      continue;
    }
    const fields = target.fields.map(({ name, tag }) => {
      if (io && tag === 0) return io.encoding.field;
      if (io && tag === 1) return `<img src="${escapeHtmlAttribute(image ?? "")}">`;
      return media.rewriteHtml(
        normalizeField(
          note.fields[io && tag !== null ? (ANKI_IO_FIELDS[tag] ?? name) : name] ?? "",
          finding,
        ),
      );
    });
    const specs = listCardsSync(type, note);
    const ordinals = exportCardOrdinals(type, specs, io?.encoding.ordinals);
    if (!ordinals) continue; // Unsupported Notes were reported when selecting export content.
    if (type.kind === "cloze" && specs.some(({ generationKey }) => !ordinals.has(generationKey))) {
      finding(
        "omission",
        "Cloze Notes with ordinals outside Anki's supported c1–c500 range were omitted.",
      );
      continue;
    }
    const generated = new Set(specs.map(({ generationKey }) => generationKey));
    const emitted = new Set<string>();
    for (const card of scopedCards.get(note.id) ?? []) {
      const ordinal = ordinals.get(card.generationKey);
      if (
        ordinal === undefined ||
        !generated.has(card.generationKey) ||
        emitted.has(card.generationKey)
      ) {
        finding("omission", "Cards with unmappable Note generation keys were omitted.");
        continue;
      }
      emitted.add(card.generationKey);
      const home = activeDecks.get(card.deckId);
      const preset = (home && presetsById.get(home.presetId)?.config) ?? deckData.global;
      const encoded =
        clock &&
        encodeAnkiCardSchedule(
          card.scheduling,
          clock,
          preset,
          home?.overrides.desiredRetention ?? preset.desiredRetention,
          finding,
        );
      if (clock && !encoded)
        finding(
          "degradation",
          "Cards with Scheduling State Anki cannot represent were exported as New.",
        );
      const wireCardId = cardId(card.id);
      if (clock) exportedCardIds.set(card.id, wireCardId);
      cards.push({
        id: wireCardId,
        noteId: noteId(note.id),
        deckId: deckData.deckId(card.deckId),
        ordinal,
        modifiedSecs: Math.floor(card.updatedAt / 1000),
        ...(encoded || { due: 0 }),
      });
      if (card.scheduling.filteredDeckId !== null)
        finding(
          "notice",
          "Cards in Filtered Deck sessions were returned to their Home Decks in the archive.",
        );
    }
    if (!emitted.size) continue;
    const missing = specs.length - emitted.size;
    finding(
      "notice",
      "Anki may regenerate missing Sibling Cards from complete Note fields and Card Templates.",
      missing,
    );
    const tags = note.tags.filter((tag) => tag.toLowerCase() !== "marked");
    finding("omission", "Anki's marked tag is not exported.", note.tags.length - tags.length);
    notes.push({
      id: noteId(note.id),
      guid: guid(note.id),
      notetypeId: target.id,
      modifiedSecs: Math.floor(note.updatedAt / 1000),
      tags,
      fields,
      sortField: stripHtmlToPlainText(fields[target.sortFieldIndex] ?? ""),
      checksum: ankiFieldChecksum(stripHtmlToPlainText(fields[0] ?? "")),
    });
  }
  // Preserve source positions; allocate any content-only positions in a stable order.
  cards.sort((a, b) => a.id - b.id);
  let nextPos = 1;
  for (const card of cards) {
    if (!card.schedule) continue;
    const position = card.schedule.cardType === 0 ? card.due : card.schedule.data?.originalPosition;
    if (position !== null && position !== undefined) nextPos = Math.max(nextPos, position + 1);
  }
  const positionedCards = cards.map((card) => (card.schedule ? card : { ...card, due: nextPos++ }));
  const revlogs = clock
    ? encodeAnkiReviews(collection.reviews ?? [], exportedCardIds, clock.now, finding)
    : [];
  const content: AnkiArchiveContent = {
    revlogs,
    timestampMs: collection.timestampMs,
    ...(clock && { creationTimestampSecs: clock.creationTimestampSecs }),
    config: {
      schedVer: 2,
      fsrs: true,
      rollover: collection.rolloverHour ?? 4,
      ...clock?.config,
      nextPos,
      curDeck: deckData.decks.find(({ kind }) => kind === "normal")?.id ?? 1,
      curModel: notetypes[0]?.id ?? 0,
      newCardsIgnoreReviewLimit: deckData.global.newCardsIgnoreReviewLimit,
      collapseTime: deckData.global.learnAheadMinutes * 60,
    },
    decks: deckData.decks,
    deckConfigs: deckData.deckConfigs,
    notetypes,
    notes,
    cards: positionedCards,
    media: media.entries,
  };
  return {
    bytes: writeAnkiArchive(content),
    report: {
      decks: deckData.decks.length,
      notes: notes.length,
      cards: cards.length,
      reviews: revlogs.length,
      mediaAssets: media.entries.length,
      findings: [...findings.values()],
    } satisfies AnkiExportReport,
  };
}

export class InvalidAnkiExportScope extends Error {}
