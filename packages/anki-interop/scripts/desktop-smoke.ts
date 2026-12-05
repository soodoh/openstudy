import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  createInitialSchedulingState,
  DEFAULT_DECK_PRESET_CONFIG,
  STANDARD_BUILTIN_NOTE_TYPES,
} from "@openstudy/domain";
import { type AnkiExportCollection, createAnkiExport, readAnkiArchive } from "../src";
import type { AnkiExportScope } from "../src/export-report";

const front = "OpenStudy Desktop smoke";
const back = "Synthetic test data";
const scopes: readonly AnkiExportScope[] = [
  { format: "apkg", deckIds: ["default"] },
  { format: "colpkg" },
];

function smokeCollection(): AnkiExportCollection {
  const basic = STANDARD_BUILTIN_NOTE_TYPES.find(({ builtInKind }) => builtInKind === "basic");
  const template = basic?.cardTemplates[0];
  if (!basic || !template) throw new Error("Expected the Basic Note Type");
  const timestampMs = Date.now();
  const entity = { collectionId: "smoke", createdAt: timestampMs, updatedAt: timestampMs };
  return {
    timestampMs,
    decks: [
      {
        ...entity,
        id: "default",
        name: "Default",
        presetId: "preset",
        parentDeckId: null,
        isDefault: true,
        overrides: {},
        trashedAt: null,
      },
    ],
    presets: [
      {
        ...entity,
        id: "preset",
        name: "Default",
        isDefault: true,
        config: DEFAULT_DECK_PRESET_CONFIG,
      },
    ],
    filteredDecks: [],
    noteTypes: [
      {
        ...entity,
        ...basic,
        id: "basic",
        fields: basic.fields.map((field, ordinal) => ({ ...field, ordinal, id: field.name })),
        cardTemplates: [
          { ...template, id: "basic-card", noteTypeId: "basic", ordinal: 0, deckOverrideId: null },
        ],
      },
    ],
    notes: [
      {
        ...entity,
        id: "note",
        noteTypeId: "basic",
        fields: { Front: front, Back: back },
        tags: [],
        sortFieldNormalized: front,
        trashedAt: null,
      },
    ],
    cards: [
      {
        ...entity,
        id: "card",
        noteId: "note",
        deckId: "default",
        generationKey: "basic-card",
        scheduling: createInitialSchedulingState(),
        trashedAt: null,
        trashReason: null,
      },
    ],
    originalNoteGuids: new Map(),
    mediaAssets: [],
  };
}

function desktopSmoke(app: string): void {
  const contents = resolve(app, "Contents");
  const python = join(contents, "Frameworks/Python.framework/Versions/Current/bin/python3");
  const packages = join(contents, "Resources/app_packages");
  if (process.platform !== "darwin" || !existsSync(python) || !existsSync(join(packages, "anki"))) {
    throw new Error(`Expected an installed Anki Desktop macOS bundle with bundled Python: ${app}`);
  }

  const scratch = mkdtempSync(join(tmpdir(), "openstudy-desktop-smoke-"));
  try {
    const collection = smokeCollection();
    for (const scope of scopes) {
      const { bytes } = createAnkiExport(
        collection,
        { scope, includeScheduling: false, includeMedia: false },
        () => null,
      );
      writeFileSync(join(scratch, `openstudy.${scope.format}`), bytes);
    }

    const desktop = Bun.spawnSync(
      [python, "-s", join(import.meta.dir, "desktop-smoke.py"), scratch],
      {
        env: { PYTHONPATH: packages, PATH: Bun.env.PATH ?? "/usr/bin:/bin" },
        stdout: "inherit",
        stderr: "inherit",
      },
    );
    if (desktop.exitCode !== 0) throw new Error("Anki Desktop round-trip failed");

    for (const { format } of scopes) {
      using archive = readAnkiArchive(readFileSync(join(scratch, `desktop.${format}`)));
      const { packageVersion, notes, cards, diagnostics } = archive.decoded;
      if (
        packageVersion !== 3 ||
        notes.length !== 1 ||
        notes[0]?.fields.length !== 2 ||
        notes[0].fields[0] !== front ||
        notes[0].fields[1] !== back ||
        cards.length !== 1 ||
        cards[0]?.queue !== 0 ||
        diagnostics.length > 0
      ) {
        throw new Error(
          `Unexpected OpenStudy preflight decode of Anki’s .${format} return: ${JSON.stringify(diagnostics)}`,
        );
      }
      console.log(`OpenStudy decoded Anki's V3 .${format} return.`);
    }
  } finally {
    rmSync(scratch, { recursive: true, force: true });
  }
}

try {
  desktopSmoke(process.argv[2] ?? "/Applications/Anki.app");
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
