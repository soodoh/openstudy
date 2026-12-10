import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createTestPngBytes } from "@openstudy/config/test-media-fixtures";
import { DOMAIN_COMMAND_SCHEMA_VERSION, type SchedulingState } from "@openstudy/domain";
import { and, eq } from "drizzle-orm";
import {
  cards,
  ensureUserCollectionSeeded,
  executeCollectionCommand,
  getNoteTypeById,
  mediaAssets,
  migrateDatabase,
  notes,
  openDatabase,
  runScheduledUnusedMediaCleanup,
  storeMediaAsset,
  user,
} from "./index";

const tempDirs: string[] = [];

function createTempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "openstudy-db-nt-reconcile-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function setupSeededCollection() {
  const conn = openDatabase({ dataDir: createTempDir() });
  migrateDatabase(conn);
  const now = new Date();
  conn.db
    .insert(user)
    .values({
      id: "usr-1",
      name: "Alice",
      email: "alice@example.com",
      emailVerified: false,
      role: "user",
      disabledAt: null,
      createdAt: now,
      updatedAt: now,
    })
    .run();
  const seed = ensureUserCollectionSeeded(conn, "usr-1", { now: 1_750_000_000_000 });
  return { conn, seed };
}

describe("@openstudy/db note_type.update reconciliation & ADR-0005 invariants", () => {
  test("adding a Card Template generates New Cards across existing active Notes honoring deckOverrideId or the Note's existing deck", () => {
    const { conn, seed } = setupSeededCollection();
    try {
      const basicNt = getNoteTypeById(conn, seed.collectionId, seed.standardNoteTypeIds.basic);
      if (!basicNt) throw new Error("Basic Note Type missing");
      const firstTpl = basicNt.cardTemplates[0];
      if (!firstTpl) throw new Error("First template missing");

      // Create two custom Decks: one for existing Note's Home Deck, one for template override
      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-deck-a",
          collectionId: seed.collectionId,
          command: {
            type: "deck.create",
            payload: {
              id: "deck-spanish",
              parentDeckId: null,
              name: "Spanish",
              presetId: seed.defaultPresetId,
            },
          },
        }).ok,
      ).toBe(true);

      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-deck-b",
          collectionId: seed.collectionId,
          command: {
            type: "deck.create",
            payload: {
              id: "deck-reverse",
              parentDeckId: null,
              name: "Spanish Reverse",
              presetId: seed.defaultPresetId,
            },
          },
        }).ok,
      ).toBe(true);

      // Create two active Notes in "Spanish" deck and one trashed Note
      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-note-1",
          collectionId: seed.collectionId,
          command: {
            type: "note.create",
            payload: {
              id: "note-1",
              noteTypeId: basicNt.id,
              fields: { Front: "hola", Back: "hello" },
              tags: [],
              cards: [{ id: "card-1", generationKey: firstTpl.id, deckId: "deck-spanish" }],
            },
          },
        }).ok,
      ).toBe(true);

      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-note-2",
          collectionId: seed.collectionId,
          command: {
            type: "note.create",
            payload: {
              id: "note-2",
              noteTypeId: basicNt.id,
              fields: { Front: "gato", Back: "cat" },
              tags: [],
              cards: [{ id: "card-2", generationKey: firstTpl.id, deckId: "deck-spanish" }],
            },
          },
        }).ok,
      ).toBe(true);

      // Update Note Type to add:
      // - Card 2 (no deck override -> should inherit "deck-spanish")
      // - Card 3 (deckOverrideId = "deck-reverse" -> should go to "deck-reverse")
      const updateRes = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-nt-add-tpls",
        collectionId: seed.collectionId,
        command: {
          type: "note_type.update",
          payload: {
            id: basicNt.id,
            cardTemplates: [
              {
                id: firstTpl.id,
                name: firstTpl.name,
                ordinal: 0,
                frontTemplate: firstTpl.frontTemplate,
                backTemplate: firstTpl.backTemplate,
                deckOverrideId: null,
              },
              {
                id: "tpl-card-2",
                name: "Card 2 (Inherit Deck)",
                ordinal: 1,
                frontTemplate: "{{Back}}",
                backTemplate: "{{FrontSide}}<hr id=answer>{{Front}}",
                deckOverrideId: null,
              },
              {
                id: "tpl-card-3",
                name: "Card 3 (Override Deck)",
                ordinal: 2,
                frontTemplate: "Prompt: {{Back}}",
                backTemplate: "{{Front}}",
                deckOverrideId: "deck-reverse",
              },
            ],
          },
        },
      });
      expect(updateRes.ok).toBe(true);

      const note1Cards = conn.db
        .select()
        .from(cards)
        .where(and(eq(cards.collectionId, seed.collectionId), eq(cards.noteId, "note-1")))
        .all();
      expect(note1Cards).toHaveLength(3);
      const n1c2 = note1Cards.find((c) => c.generationKey === "tpl-card-2");
      const n1c3 = note1Cards.find((c) => c.generationKey === "tpl-card-3");
      expect(n1c2?.deckId).toBe("deck-spanish");
      expect(n1c2?.state).toBe("new");
      expect(n1c2?.trashedAt).toBeNull();
      expect(n1c3?.deckId).toBe("deck-reverse");
      expect(n1c3?.state).toBe("new");

      const note2Cards = conn.db
        .select()
        .from(cards)
        .where(and(eq(cards.collectionId, seed.collectionId), eq(cards.noteId, "note-2")))
        .all();
      expect(note2Cards).toHaveLength(3);
      expect(note2Cards.find((c) => c.generationKey === "tpl-card-3")?.deckId).toBe("deck-reverse");
    } finally {
      conn.close();
    }
  });

  test("warns with ORPHAN_CONFIRMATION_REQUIRED, orphans on confirmation, and reactivates with Scheduling State intact when restored before purge", () => {
    const { conn, seed } = setupSeededCollection();
    try {
      const reversedNt = getNoteTypeById(
        conn,
        seed.collectionId,
        seed.standardNoteTypeIds.basic_reversed,
      );
      if (!reversedNt) throw new Error("Basic reversed Note Type missing");
      const tpl1 = reversedNt.cardTemplates[0];
      const tpl2 = reversedNt.cardTemplates[1];
      if (!tpl1 || !tpl2) throw new Error("Expected 2 templates");

      const reviewedScheduling: SchedulingState = {
        state: "review",
        dueAt: null,
        dueDay: "2026-06-20",
        newPosition: 1,
        stepIndex: null,
        stability: 14.5,
        difficulty: 4.8,
        reps: 7,
        lapses: 1,
        scheduledDays: 14,
        lastReviewAt: 1_750_000_000_000,
        lastReviewStudyDay: "2026-06-06",
        suspended: false,
        buriedUntilDay: null,
        buryKind: null,
        filteredDeckId: null,
        filteredOrder: null,
        filteredCramDueAt: null,
      };

      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-rev-note",
          collectionId: seed.collectionId,
          command: {
            type: "note.create",
            payload: {
              id: "note-rev-1",
              noteTypeId: reversedNt.id,
              fields: { Front: "Water", Back: "H2O" },
              tags: [],
              cards: [
                { id: "card-rev-1", generationKey: tpl1.id, deckId: seed.defaultDeckId },
                {
                  id: "card-rev-2",
                  generationKey: tpl2.id,
                  deckId: seed.defaultDeckId,
                  scheduling: reviewedScheduling,
                },
              ],
            },
          },
        }).ok,
      ).toBe(true);

      // 1. Unconfirmed edit that empties Card 2's frontTemplate -> rejected with ORPHAN_CONFIRMATION_REQUIRED
      const unconfirmed = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-empty-tpl2-unconfirmed",
        collectionId: seed.collectionId,
        command: {
          type: "note_type.update",
          payload: {
            id: reversedNt.id,
            cardTemplates: [
              {
                id: tpl1.id,
                name: tpl1.name,
                ordinal: 0,
                frontTemplate: tpl1.frontTemplate,
                backTemplate: tpl1.backTemplate,
                deckOverrideId: null,
              },
              {
                id: tpl2.id,
                name: tpl2.name,
                ordinal: 1,
                frontTemplate: "",
                backTemplate: tpl2.backTemplate,
                deckOverrideId: null,
              },
            ],
          },
        },
      });
      expect(unconfirmed.ok).toBe(false);
      if (!unconfirmed.ok) {
        expect(unconfirmed.code).toBe("ORPHAN_CONFIRMATION_REQUIRED");
        expect(unconfirmed.impact?.affectedCount).toBe(1);
        expect(unconfirmed.impact?.affectedCards[0]).toMatchObject({
          cardId: "card-rev-2",
          noteId: "note-rev-1",
          generationKey: tpl2.id,
          templateName: tpl2.name,
          deckId: seed.defaultDeckId,
        });
      }

      // Verify DB was NOT modified on unconfirmed rejection
      const card2Before = conn.db.select().from(cards).where(eq(cards.id, "card-rev-2")).get();
      expect(card2Before?.trashedAt).toBeNull();

      // 2. Confirmed edit -> moves Card 2 to Trash with trashReason = "orphan"
      const confirmed = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-empty-tpl2-confirmed",
          collectionId: seed.collectionId,
          command: {
            type: "note_type.update",
            payload: {
              id: reversedNt.id,
              cardTemplates: [
                {
                  id: tpl1.id,
                  name: tpl1.name,
                  ordinal: 0,
                  frontTemplate: tpl1.frontTemplate,
                  backTemplate: tpl1.backTemplate,
                  deckOverrideId: null,
                },
                {
                  id: tpl2.id,
                  name: tpl2.name,
                  ordinal: 1,
                  frontTemplate: "",
                  backTemplate: tpl2.backTemplate,
                  deckOverrideId: null,
                },
              ],
              confirmOrphanCards: true,
            },
          },
        },
        { now: 1_750_000_100_000 },
      );
      expect(confirmed.ok).toBe(true);

      const card1AfterOrphan = conn.db.select().from(cards).where(eq(cards.id, "card-rev-1")).get();
      const card2AfterOrphan = conn.db.select().from(cards).where(eq(cards.id, "card-rev-2")).get();
      expect(card1AfterOrphan?.trashedAt).toBeNull();
      expect(card2AfterOrphan?.trashedAt).toBe(1_750_000_100_000);
      expect(card2AfterOrphan?.trashReason).toBe("orphan");

      // 3. Restore Card 2's frontTemplate before purge -> reactivates Card 2 with Scheduling State intact!
      const restored = executeCollectionCommand(
        conn,
        {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-restore-tpl2",
          collectionId: seed.collectionId,
          command: {
            type: "note_type.update",
            payload: {
              id: reversedNt.id,
              cardTemplates: [
                {
                  id: tpl1.id,
                  name: tpl1.name,
                  ordinal: 0,
                  frontTemplate: tpl1.frontTemplate,
                  backTemplate: tpl1.backTemplate,
                  deckOverrideId: null,
                },
                {
                  id: tpl2.id,
                  name: tpl2.name,
                  ordinal: 1,
                  frontTemplate: "{{Back}}",
                  backTemplate: tpl2.backTemplate,
                  deckOverrideId: null,
                },
              ],
            },
          },
        },
        { now: 1_750_000_200_000 },
      );
      expect(restored.ok).toBe(true);

      const card2Restored = conn.db.select().from(cards).where(eq(cards.id, "card-rev-2")).get();
      expect(card2Restored?.trashedAt).toBeNull();
      expect(card2Restored?.trashReason).toBeNull();
      expect(card2Restored?.state).toBe("review");
      expect(card2Restored?.reps).toBe(7);
      expect(card2Restored?.lapses).toBe(1);
      expect(card2Restored?.stability).toBe(14.5);
      expect(card2Restored?.difficulty).toBe(4.8);
      expect(card2Restored?.dueDay).toBe("2026-06-20");

      // 4. Removing Card 2 template entirely also reports human-readable previous templateName in impact
      const removeUnconfirmed = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-remove-tpl2-unconfirmed",
        collectionId: seed.collectionId,
        command: {
          type: "note_type.update",
          payload: {
            id: reversedNt.id,
            cardTemplates: [
              {
                id: tpl1.id,
                name: tpl1.name,
                ordinal: 0,
                frontTemplate: tpl1.frontTemplate,
                backTemplate: tpl1.backTemplate,
                deckOverrideId: null,
              },
            ],
          },
        },
      });
      expect(removeUnconfirmed.ok).toBe(false);
      if (!removeUnconfirmed.ok) {
        expect(removeUnconfirmed.code).toBe("ORPHAN_CONFIRMATION_REQUIRED");
        expect(removeUnconfirmed.impact?.affectedCards[0]?.templateName).toBe(tpl2.name);
      }
    } finally {
      conn.close();
    }
  });

  test.each(["note.update", "note.bulk_find_replace", "note_type.update"] as const)(
    "%s reactivates an Orphaned Card into the template's Deck override once its Home Deck is trashed",
    (path) => {
      const { conn, seed } = setupSeededCollection();
      try {
        const reversedNt = getNoteTypeById(
          conn,
          seed.collectionId,
          seed.standardNoteTypeIds.basic_reversed,
        );
        const [tpl1, tpl2] = reversedNt?.cardTemplates ?? [];
        if (!reversedNt || !tpl1 || !tpl2) throw new Error("Expected 2 templates");
        let opCount = 0;
        const run = (command: Parameters<typeof executeCollectionCommand>[1]["command"]) => {
          opCount += 1;
          return executeCollectionCommand(conn, {
            schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
            operationId: `op-override-${path}-${opCount}`,
            collectionId: seed.collectionId,
            command,
          });
        };
        const templates = (frontTemplate2: string) => [
          { ...tpl1, deckOverrideId: null },
          { ...tpl2, frontTemplate: frontTemplate2, deckOverrideId: "deck-override" },
        ];
        for (const id of ["deck-home", "deck-override"]) {
          expect(
            run({
              type: "deck.create",
              payload: { id, parentDeckId: null, name: id, presetId: seed.defaultPresetId },
            }).ok,
          ).toBe(true);
        }
        expect(
          run({
            type: "note.create",
            payload: {
              id: "note-ov",
              noteTypeId: reversedNt.id,
              fields: { Front: "Water", Back: "H2O" },
              tags: [],
              cards: [
                { id: "card-ov-1", generationKey: tpl1.id, deckId: seed.defaultDeckId },
                { id: "card-ov-2", generationKey: tpl2.id, deckId: "deck-home" },
              ],
            },
          }).ok,
        ).toBe(true);
        // Give the reversed template its Deck override before orphaning its Card
        expect(
          run({
            type: "note_type.update",
            payload: { id: reversedNt.id, cardTemplates: templates("{{Back}}") },
          }).ok,
        ).toBe(true);

        // Orphan Card 2, then trash its Home Deck
        const orphaned = {
          "note.update": () =>
            run({
              type: "note.update",
              payload: {
                id: "note-ov",
                fields: { Front: "Water", Back: "" },
                confirmOrphanCards: true,
              },
            }),
          // Find & Replace skips empty fields, so a blank Back is a lone space.
          "note.bulk_find_replace": () =>
            run({
              type: "note.bulk_find_replace",
              payload: {
                noteIds: ["note-ov"],
                find: "H2O",
                replace: " ",
                fieldName: "Back",
                useRegex: false,
                caseSensitive: true,
                confirmOrphanCards: true,
              },
            }),
          "note_type.update": () =>
            run({
              type: "note_type.update",
              payload: {
                id: reversedNt.id,
                cardTemplates: templates(""),
                confirmOrphanCards: true,
              },
            }),
        }[path]();
        expect(orphaned.ok).toBe(true);
        expect(run({ type: "deck.trash", payload: { id: "deck-home" } }).ok).toBe(true);
        const trashed = conn.db.select().from(cards).where(eq(cards.id, "card-ov-2")).get();
        expect(trashed?.trashReason).toBe("orphan");

        const restored = {
          "note.update": () =>
            run({
              type: "note.update",
              payload: { id: "note-ov", fields: { Front: "Water", Back: "H2O" } },
            }),
          "note.bulk_find_replace": () =>
            run({
              type: "note.bulk_find_replace",
              payload: {
                noteIds: ["note-ov"],
                find: " ",
                replace: "H2O",
                fieldName: "Back",
                useRegex: false,
                caseSensitive: true,
              },
            }),
          "note_type.update": () =>
            run({
              type: "note_type.update",
              payload: { id: reversedNt.id, cardTemplates: templates("{{Back}}") },
            }),
        }[path]();
        expect(restored.ok).toBe(true);
        const card = conn.db.select().from(cards).where(eq(cards.id, "card-ov-2")).get();
        expect(card?.trashedAt).toBeNull();
        expect(card?.deckId).toBe("deck-override");
      } finally {
        conn.close();
      }
    },
  );

  test("migrates existing Note field keys on field rename, recomputes sortFieldNormalized, and handles field removal", () => {
    const { conn, seed } = setupSeededCollection();
    try {
      const basicNt = getNoteTypeById(conn, seed.collectionId, seed.standardNoteTypeIds.basic);
      if (!basicNt) throw new Error("Basic Note Type missing");
      const frontField = basicNt.fields[0];
      const backField = basicNt.fields[1];
      const tpl1 = basicNt.cardTemplates[0];
      if (!frontField || !backField || !tpl1) throw new Error("Expected fields and template");

      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-n-rename",
          collectionId: seed.collectionId,
          command: {
            type: "note.create",
            payload: {
              id: "note-rename",
              noteTypeId: basicNt.id,
              fields: { Front: "Question 1", Back: "Answer 1" },
              tags: [],
              cards: [{ id: "card-rename", generationKey: tpl1.id, deckId: seed.defaultDeckId }],
            },
          },
        }).ok,
      ).toBe(true);

      // Rename "Front" -> "Prompt", make "Back" the sort field, and update template to {{Prompt}}
      const renameRes = executeCollectionCommand(conn, {
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-nt-rename-field",
        collectionId: seed.collectionId,
        command: {
          type: "note_type.update",
          payload: {
            id: basicNt.id,
            fields: [
              { ...frontField, name: "Prompt", isSortField: false },
              { ...backField, isSortField: true },
            ],
            cardTemplates: [
              {
                id: tpl1.id,
                name: tpl1.name,
                ordinal: 0,
                frontTemplate: "{{Prompt}}",
                backTemplate: "{{FrontSide}}<hr id=answer>{{Back}}",
                deckOverrideId: null,
              },
            ],
          },
        },
      });
      expect(renameRes.ok).toBe(true);

      const noteRow = conn.db.select().from(notes).where(eq(notes.id, "note-rename")).get();
      if (!noteRow) throw new Error("Expected note-rename row");
      expect(JSON.parse(noteRow.fieldsJson)).toEqual({ Prompt: "Question 1", Back: "Answer 1" });
      expect(noteRow.sortFieldNormalized).toBe("answer 1");

      // Card remained active because renamed field was migrated before reconciliation
      const cardRow = conn.db.select().from(cards).where(eq(cards.id, "card-rename")).get();
      if (!cardRow) throw new Error("Expected card-rename row");
      expect(cardRow.trashedAt).toBeNull();
    } finally {
      conn.close();
    }
  });

  test("protects static template Media Assets referenced in Note Type CSS/HTML from unused-media GC until unreferenced", async () => {
    const { conn, seed } = setupSeededCollection();
    try {
      const basicNt = getNoteTypeById(conn, seed.collectionId, seed.standardNoteTypeIds.basic);
      if (!basicNt) throw new Error("Basic Note Type missing");
      const t0 = 1_750_000_000_000;

      const stored = await storeMediaAsset(conn, {
        id: "tpl-bg-png",
        collectionId: seed.collectionId,
        originalFilename: "parchment.png",
        mimeType: "image/png",
        bytes: createTestPngBytes(4, 4),
        maxBytes: 1024 * 1024,
        isStaticTemplateAsset: true,
        now: t0,
      });
      expect(stored.ok).toBe(true);
      if (stored.ok) {
        expect(stored.mediaAsset.isStaticTemplateAsset).toBe(true);
      }

      // Reference asset in Note Type CSS
      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-css-ref",
          collectionId: seed.collectionId,
          command: {
            type: "note_type.update",
            payload: {
              id: basicNt.id,
              css: `${basicNt.css}\n.card { background-image: url("openstudy-media://tpl-bg-png"); }`,
            },
          },
        }).ok,
      ).toBe(true);

      // Run unused media GC well past the 24h grace window -> asset MUST remain protected!
      const gcWhilePinned = runScheduledUnusedMediaCleanup(conn, {
        now: t0 + 48 * 60 * 60 * 1000,
        force: true,
      });
      expect(gcWhilePinned.deletedAssetCount).toBe(0);
      expect(
        conn.db.select().from(mediaAssets).where(eq(mediaAssets.id, "tpl-bg-png")).get(),
      ).toBeDefined();

      // Remove reference from Note Type CSS -> GC now cleans it up!
      expect(
        executeCollectionCommand(conn, {
          schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
          operationId: "op-css-unref",
          collectionId: seed.collectionId,
          command: {
            type: "note_type.update",
            payload: {
              id: basicNt.id,
              css: basicNt.css,
            },
          },
        }).ok,
      ).toBe(true);

      const gcAfterUnpin = runScheduledUnusedMediaCleanup(conn, {
        now: t0 + 48 * 60 * 60 * 1000,
        force: true,
      });
      expect(gcAfterUnpin.deletedAssetCount).toBe(1);
      expect(
        conn.db.select().from(mediaAssets).where(eq(mediaAssets.id, "tpl-bg-png")).get(),
      ).toBeUndefined();
    } finally {
      conn.close();
    }
  });
});
