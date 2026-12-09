import { afterEach, expect, test } from "bun:test";
import { createTestPngBytes } from "@openstudy/config/test-media-fixtures";
import {
  COLLECTION_PULL_VERSION,
  COMMAND_CATALOG,
  type CollectionSnapshot,
  type CommandType,
  type DomainCommand,
} from "@openstudy/domain";
import {
  commandsAs,
  createIsolationWorlds,
  type IsolationWorld,
} from "./collection-isolation/fixture";
import {
  authoring,
  deck,
  find,
  type OfflineCommand,
  pendingChange,
  presetSettings,
  rating,
  settings,
  snapshotOf,
  syncCursorOf,
  trash,
} from "./collection-isolation/offline-commands";

const worlds = createIsolationWorlds();

afterEach(() => worlds.cleanup());

type Observed = "recorded" | "not-recorded";

/** Alice's Collection, driven through the same entry points a client uses. */
class ProbeContext {
  /** Command types run since the last `measure` began. */
  private ran: string[] = [];

  constructor(private readonly world: IsolationWorld) {}

  get ids() {
    return this.world.alice.ids;
  }

  snapshot(): CollectionSnapshot {
    return snapshotOf(this.world, this.world.alice.userId);
  }

  basicTemplateId(): string {
    const template = find(this.snapshot().noteTypes, this.ids.basicNoteTypeId).cardTemplates[0];
    if (!template) throw new Error("No Card Template");
    return template.id;
  }

  /** Runs a command through a Collection context, the path every service takes. */
  command(command: DomainCommand): void {
    const result = commandsAs(this.world, this.world.alice)(command);
    expect({ type: command.type, result }).toMatchObject({
      type: command.type,
      result: { ok: true },
    });
    this.ran.push(command.type);
  }

  /** Uploads one Pending Change saved against the current checkpoint; returns its operation ID. */
  offline(change: OfflineCommand): string {
    const operationId = crypto.randomUUID();
    const result = this.world.alice.handle.collection.applyOfflineChange(
      pendingChange(syncCursorOf(this.snapshot()), change, operationId),
    );
    expect({ type: change.command.type, result }).toMatchObject({
      type: change.command.type,
      result: { ok: true },
    });
    this.ran.push(change.command.type);
    return operationId;
  }

  /** Rates a Card the way the study screen does (`review.rate`); returns the Review ID. */
  async rate(cardId: string): Promise<string> {
    const result = await this.world.alice.handle.collection.rateStudyCard({
      deckId: find(this.snapshot().cards, cardId).deckId,
      cardId,
      rating: 3,
      durationMs: 1_000,
    });
    if (!result.ok) throw new Error(`rate: ${result.error}`);
    this.ran.push("review.rate");
    return result.data.reviewId;
  }

  /** Uploads a Media Asset the way the editor does (`media_asset.create`). */
  async upload(id: string = crypto.randomUUID()): Promise<string> {
    const result = await this.world.alice.handle.collection.uploadMediaAsset({
      id,
      originalFilename: "probe.png",
      mimeType: "image/png",
      bytes: new Uint8Array(createTestPngBytes()),
    });
    if (!result.ok) throw new Error(`upload: ${result.error}`);
    this.ran.push("media_asset.create");
    return id;
  }

  /** A new Basic Note with one Card in `deckId`. */
  newNote(deckId: string = this.ids.deckId): { readonly noteId: string; readonly cardId: string } {
    const noteId = crypto.randomUUID();
    const cardId = crypto.randomUUID();
    this.command({
      type: "note.create",
      payload: {
        id: noteId,
        noteTypeId: this.ids.basicNoteTypeId,
        fields: { Front: "probe front", Back: "probe back" },
        tags: [],
        cards: [{ id: cardId, generationKey: this.basicTemplateId(), deckId }],
      },
    });
    return { noteId, cardId };
  }

  newDeck(): string {
    const id = crypto.randomUUID();
    this.command({
      type: "deck.create",
      payload: { id, parentDeckId: null, name: `probe ${id}`, presetId: this.ids.presetId },
    });
    return id;
  }

  newNoteType(): string {
    const id = crypto.randomUUID();
    this.command({
      type: "note_type.create",
      payload: {
        id,
        name: `probe ${id}`,
        kind: "standard",
        css: "",
        fields: [
          {
            id: crypto.randomUUID(),
            name: "Front",
            kind: "rich_text",
            ordinal: 0,
            sticky: false,
            rtl: false,
            isSortField: true,
          },
        ],
        cardTemplates: [
          {
            id: crypto.randomUUID(),
            name: "Card 1",
            ordinal: 0,
            frontTemplate: "{{Front}}",
            backTemplate: "{{Front}}",
            deckOverrideId: null,
          },
        ],
      },
    });
    return id;
  }

  /** Restores every Deck in Trash, so the next purge touches only Notes and Cards. */
  restoreTrashedDecks(): void {
    const decks = this.snapshot().decks;
    const trashed = new Set(decks.filter((row) => row.trashedAt !== null).map((row) => row.id));
    for (const id of trashed) {
      const parent = find(decks, id).parentDeckId;
      if (parent === null || !trashed.has(parent)) {
        this.command({ type: "deck.restore", payload: { id } });
      }
    }
  }

  /**
   * Runs `act`, which must run exactly `type` once, and reports whether a replica at the
   * previous checkpoint can pull the change instead of reseeding.
   */
  async measure(type: CommandType, act: () => unknown): Promise<Observed> {
    const before = this.snapshot().cursor;
    this.ran = [];
    await act();
    expect(this.ran).toEqual([type]);
    expect(this.snapshot().cursor.revision).toBe(before.revision + 1);
    const pull = this.world.alice.handle.collection.getCollectionChanges(
      before,
      COLLECTION_PULL_VERSION,
    );
    if (!pull.ok) throw new Error(`pull: ${pull.error}`);
    return pull.data.kind === "reseed-required" ? "not-recorded" : "recorded";
  }
}

type ProbeRun = (ctx: ProbeContext, measure: (act: () => unknown) => Promise<Observed>) => unknown;

/** `partial` commands record on some paths only, so each probe states which path it takes. */
type Probe<T extends CommandType> = (typeof COMMAND_CATALOG)[T]["replica"] extends "partial"
  ? { readonly label: string; readonly expect: Observed; readonly run: ProbeRun }
  : { readonly label?: string; readonly expect?: never; readonly run: ProbeRun };

/**
 * One or more probes per command type. Each sets up what it needs, then runs exactly one
 * command inside `measure`. A new command type fails typechecking here until it has a probe.
 */
const PROBES: { readonly [T in CommandType]: readonly Probe<T>[] } = {
  "collection.update_preferences": [
    {
      run: (ctx, measure) =>
        measure(() =>
          ctx.command({ type: "collection.update_preferences", payload: { dayRolloverHour: 5 } }),
        ),
    },
  ],
  "deck_preset.create": [
    {
      run: (ctx, measure) => {
        const { config } = find(ctx.snapshot().deckPresets, ctx.ids.presetId);
        return measure(() =>
          ctx.command({
            type: "deck_preset.create",
            payload: { id: crypto.randomUUID(), name: "probe preset", config },
          }),
        );
      },
    },
  ],
  "deck_preset.update": [
    {
      run: (ctx, measure) =>
        measure(() =>
          ctx.command({
            type: "deck_preset.update",
            payload: { id: ctx.ids.presetId, name: "probe renamed preset" },
          }),
        ),
    },
  ],
  "deck_preset.delete": [
    {
      run: (ctx, measure) => {
        const { config } = find(ctx.snapshot().deckPresets, ctx.ids.presetId);
        const id = crypto.randomUUID();
        ctx.command({ type: "deck_preset.create", payload: { id, name: "doomed", config } });
        return measure(() => ctx.command({ type: "deck_preset.delete", payload: { id } }));
      },
    },
  ],
  "deck_preset.reschedule_cards": [
    {
      run: (ctx, measure) =>
        measure(() =>
          ctx.command({
            type: "deck_preset.reschedule_cards",
            payload: { presetId: ctx.ids.presetId, mode: "memory_state" },
          }),
        ),
    },
  ],
  "study_settings.offline_change": [
    {
      run: (ctx, measure) => {
        const before = presetSettings(ctx.snapshot(), ctx.ids.presetId);
        return measure(() =>
          ctx.offline(
            settings({
              kind: "deck_preset_update",
              presetId: ctx.ids.presetId,
              before,
              after: { ...before, name: "probe offline preset" },
            }),
          ),
        );
      },
    },
  ],
  "deck.create": [{ run: (ctx, measure) => measure(() => ctx.newDeck()) }],
  "deck.rename": [
    {
      run: (ctx, measure) =>
        measure(() =>
          ctx.command({
            type: "deck.rename",
            payload: { id: ctx.ids.childDeckId, name: "probe renamed" },
          }),
        ),
    },
  ],
  "deck.move": [
    {
      run: (ctx, measure) => {
        const id = ctx.newDeck();
        return measure(() =>
          ctx.command({ type: "deck.move", payload: { id, parentDeckId: ctx.ids.deckId } }),
        );
      },
    },
  ],
  "deck.offline_change": [
    {
      run: (ctx, measure) =>
        measure(() =>
          ctx.offline(
            deck(crypto.randomUUID(), {
              kind: "create",
              parentDeckId: null,
              name: "probe offline deck",
              presetId: ctx.ids.presetId,
            }),
          ),
        ),
    },
  ],
  "deck.update": [
    {
      run: (ctx, measure) => {
        const id = ctx.newDeck();
        return measure(() =>
          ctx.command({
            type: "deck.update",
            payload: { id, presetId: ctx.ids.defaultPresetId },
          }),
        );
      },
    },
  ],
  "deck.apply_preset_to_subdecks": [
    {
      run: (ctx, measure) =>
        measure(() =>
          ctx.command({
            type: "deck.apply_preset_to_subdecks",
            payload: { id: ctx.ids.deckId, presetId: ctx.ids.presetId },
          }),
        ),
    },
  ],
  "deck.unbury": [
    {
      run: (ctx, measure) =>
        measure(() => ctx.command({ type: "deck.unbury", payload: { id: ctx.ids.deckId } })),
    },
  ],
  "deck.trash": [
    {
      run: (ctx, measure) => {
        const id = ctx.newDeck();
        return measure(() => ctx.command({ type: "deck.trash", payload: { id } }));
      },
    },
  ],
  "deck.restore": [
    {
      run: (ctx, measure) => {
        const id = ctx.newDeck();
        ctx.command({ type: "deck.trash", payload: { id } });
        return measure(() => ctx.command({ type: "deck.restore", payload: { id } }));
      },
    },
  ],
  "filtered_deck.create": [
    {
      run: (ctx, measure) =>
        measure(() =>
          ctx.command({
            type: "filtered_deck.create",
            payload: {
              id: crypto.randomUUID(),
              name: "probe cram",
              filters: [{ search: "tag:probe-none", limit: 10, order: "order_added" }],
              reschedule: false,
            },
          }),
        ),
    },
  ],
  "filtered_deck.update": [
    {
      run: (ctx, measure) =>
        measure(() =>
          ctx.command({
            type: "filtered_deck.update",
            payload: { id: ctx.ids.filteredDeckId, name: "probe renamed cram" },
          }),
        ),
    },
  ],
  "filtered_deck.build": [
    {
      run: (ctx, measure) =>
        measure(() =>
          ctx.command({ type: "filtered_deck.build", payload: { id: ctx.ids.filteredDeckId } }),
        ),
    },
  ],
  "filtered_deck.empty": [
    {
      run: (ctx, measure) =>
        measure(() =>
          ctx.command({ type: "filtered_deck.empty", payload: { id: ctx.ids.filteredDeckId } }),
        ),
    },
  ],
  "filtered_deck.delete": [
    {
      run: (ctx, measure) =>
        measure(() =>
          ctx.command({ type: "filtered_deck.delete", payload: { id: ctx.ids.filteredDeckId } }),
        ),
    },
  ],
  "note_type.create": [{ run: (ctx, measure) => measure(() => ctx.newNoteType()) }],
  "note_type.update": [
    {
      run: (ctx, measure) =>
        measure(() =>
          ctx.command({
            type: "note_type.update",
            payload: { id: ctx.ids.customNoteTypeId, name: "probe renamed type" },
          }),
        ),
    },
  ],
  "note_type.delete": [
    {
      run: (ctx, measure) => {
        const id = ctx.newNoteType();
        return measure(() => ctx.command({ type: "note_type.delete", payload: { id } }));
      },
    },
  ],
  "note.create": [{ run: (ctx, measure) => measure(() => ctx.newNote()) }],
  "note.update": [
    {
      run: (ctx, measure) => {
        const { noteId } = ctx.newNote();
        return measure(() =>
          ctx.command({
            type: "note.update",
            payload: { id: noteId, fields: { Front: "probe updated", Back: "probe back" } },
          }),
        );
      },
    },
  ],
  "note.trash": [
    {
      run: (ctx, measure) => {
        const { noteId } = ctx.newNote();
        return measure(() => ctx.command({ type: "note.trash", payload: { id: noteId } }));
      },
    },
  ],
  "note.restore": [
    {
      run: (ctx, measure) => {
        const { noteId } = ctx.newNote();
        ctx.command({ type: "note.trash", payload: { id: noteId } });
        return measure(() => ctx.command({ type: "note.restore", payload: { id: noteId } }));
      },
    },
  ],
  "note.bulk_update_tags": [
    {
      run: (ctx, measure) => {
        const { noteId } = ctx.newNote();
        return measure(() =>
          ctx.command({
            type: "note.bulk_update_tags",
            payload: { noteIds: [noteId], addTags: ["probe"] },
          }),
        );
      },
    },
  ],
  "note.bulk_trash": [
    {
      run: (ctx, measure) => {
        const { noteId } = ctx.newNote();
        return measure(() =>
          ctx.command({ type: "note.bulk_trash", payload: { noteIds: [noteId] } }),
        );
      },
    },
  ],
  "note.bulk_change_note_type": [
    {
      run: (ctx, measure) => {
        const { noteId } = ctx.newNote();
        return measure(() =>
          ctx.command({
            type: "note.bulk_change_note_type",
            payload: {
              noteIds: [noteId],
              targetNoteTypeId: ctx.ids.customNoteTypeId,
              fieldMapping: { Term: "Front", Definition: "Back" },
              templateMapping: {},
              confirmOrphanCards: true,
            },
          }),
        );
      },
    },
  ],
  "note.bulk_find_replace": [
    {
      run: (ctx, measure) => {
        const { noteId } = ctx.newNote();
        return measure(() =>
          ctx.command({
            type: "note.bulk_find_replace",
            payload: {
              noteIds: [noteId],
              find: "probe",
              replace: "found",
              fieldName: null,
              useRegex: false,
              caseSensitive: false,
              confirmOrphanCards: true,
            },
          }),
        );
      },
    },
  ],
  "note.edit_field": [
    {
      run: (ctx, measure) => {
        const { noteId } = ctx.newNote();
        return measure(() =>
          ctx.offline({
            version: 1,
            command: {
              type: "note.edit_field",
              payload: { id: noteId, fieldName: "Back", value: "probe offline edit" },
            },
          }),
        );
      },
    },
  ],
  "note.offline_author": [
    {
      run: (ctx, measure) => {
        const snapshot = ctx.snapshot();
        return measure(() =>
          ctx.offline({
            version: 3,
            command: {
              type: "note.offline_author",
              payload: authoring(snapshot, ctx.ids.basicNoteTypeId, {
                id: crypto.randomUUID(),
                noteTypeId: ctx.ids.basicNoteTypeId,
                fields: { Front: "probe authored", Back: "probe back" },
                cards: [
                  {
                    id: crypto.randomUUID(),
                    generationKey: ctx.basicTemplateId(),
                    deckId: ctx.ids.deckId,
                  },
                ],
                intent: { kind: "create", deckId: ctx.ids.deckId },
              }),
            },
          }),
        );
      },
    },
  ],
  "note.offline_change": [
    {
      run: (ctx, measure) => {
        const { noteId } = ctx.newNote();
        return measure(() =>
          ctx.offline({
            version: 2,
            command: {
              type: "note.offline_change",
              payload: {
                id: noteId,
                change: { kind: "tags", add: ["probe-offline"], remove: [] },
                dependsOn: [],
                resolution: false,
              },
            },
          }),
        );
      },
    },
  ],
  "card.trash": [
    {
      run: (ctx, measure) => {
        const { cardId } = ctx.newNote();
        return measure(() => ctx.command({ type: "card.trash", payload: { id: cardId } }));
      },
    },
  ],
  "card.restore": [
    {
      run: (ctx, measure) => {
        const { cardId } = ctx.newNote();
        ctx.command({ type: "card.trash", payload: { id: cardId } });
        return measure(() => ctx.command({ type: "card.restore", payload: { id: cardId } }));
      },
    },
  ],
  "trash.offline_change": [
    {
      run: (ctx, measure) => {
        const { cardId } = ctx.newNote();
        return measure(() => ctx.offline(trash({ kind: "trash_card", id: cardId })));
      },
    },
  ],
  "trash.purge_items": [
    {
      label: "Note only",
      expect: "recorded",
      run: (ctx, measure) => {
        const { noteId } = ctx.newNote();
        ctx.command({ type: "note.trash", payload: { id: noteId } });
        return measure(() =>
          ctx.command({ type: "trash.purge_items", payload: { noteIds: [noteId] } }),
        );
      },
    },
    {
      label: "Deck",
      expect: "not-recorded",
      run: (ctx, measure) => {
        const id = ctx.newDeck();
        ctx.command({ type: "deck.trash", payload: { id } });
        return measure(() =>
          ctx.command({ type: "trash.purge_items", payload: { deckIds: [id] } }),
        );
      },
    },
  ],
  "trash.empty": [
    {
      label: "Notes and Cards only",
      expect: "recorded",
      run: (ctx, measure) => {
        ctx.restoreTrashedDecks();
        const { noteId } = ctx.newNote();
        ctx.command({ type: "note.trash", payload: { id: noteId } });
        return measure(() => ctx.command({ type: "trash.empty", payload: {} }));
      },
    },
    {
      label: "with a Deck",
      expect: "not-recorded",
      run: (ctx, measure) => {
        const id = ctx.newDeck();
        ctx.command({ type: "deck.trash", payload: { id } });
        return measure(() => ctx.command({ type: "trash.empty", payload: {} }));
      },
    },
  ],
  "card.update_scheduling": [
    {
      run: (ctx, measure) => {
        const { cardId } = ctx.newNote();
        const { scheduling } = find(ctx.snapshot().cards, cardId);
        return measure(() =>
          ctx.command({ type: "card.update_scheduling", payload: { id: cardId, scheduling } }),
        );
      },
    },
  ],
  "card.batch_update_scheduling": [
    {
      run: (ctx, measure) => {
        const { cardId } = ctx.newNote();
        const { scheduling } = find(ctx.snapshot().cards, cardId);
        return measure(() =>
          ctx.command({
            type: "card.batch_update_scheduling",
            payload: { updates: [{ id: cardId, scheduling }] },
          }),
        );
      },
    },
  ],
  "card.set_due_date": [
    {
      run: (ctx, measure) => {
        const { cardId } = ctx.newNote();
        return measure(() =>
          ctx.command({
            type: "card.set_due_date",
            payload: {
              cardIds: [cardId],
              minOffsetDays: 1,
              maxOffsetDays: 1,
              updateInterval: false,
            },
          }),
        );
      },
    },
  ],
  "card.reset": [
    {
      run: (ctx, measure) => {
        const { cardId } = ctx.newNote();
        return measure(() =>
          ctx.command({
            type: "card.reset",
            payload: { cardIds: [cardId], restoreNewPosition: false, resetCounts: true },
          }),
        );
      },
    },
  ],
  "card.bulk_change_home_deck": [
    {
      run: (ctx, measure) => {
        const { cardId } = ctx.newNote();
        return measure(() =>
          ctx.command({
            type: "card.bulk_change_home_deck",
            payload: { cardIds: [cardId], targetDeckId: ctx.ids.childDeckId },
          }),
        );
      },
    },
  ],
  "card.bulk_set_state": [
    {
      run: (ctx, measure) => {
        const { cardId } = ctx.newNote();
        return measure(() =>
          ctx.command({
            type: "card.bulk_set_state",
            payload: { cardIds: [cardId], action: "suspend" },
          }),
        );
      },
    },
  ],
  "card.bury": [
    {
      run: (ctx, measure) => {
        const { cardId } = ctx.newNote();
        return measure(() =>
          ctx.command({ type: "card.bury", payload: { cardId, scope: "note" } }),
        );
      },
    },
  ],
  "card.suspend": [
    {
      run: (ctx, measure) => {
        const { cardId } = ctx.newNote();
        return measure(() =>
          ctx.command({ type: "card.suspend", payload: { cardId, scope: "note" } }),
        );
      },
    },
  ],
  "card.unbury": [
    {
      run: (ctx, measure) => {
        const { cardId } = ctx.newNote();
        ctx.command({ type: "card.bury", payload: { cardId, scope: "card" } });
        return measure(() => ctx.command({ type: "card.unbury", payload: { cardIds: [cardId] } }));
      },
    },
  ],
  "card.unsuspend": [
    {
      run: (ctx, measure) => {
        const { cardId } = ctx.newNote();
        ctx.command({ type: "card.suspend", payload: { cardId, scope: "card" } });
        return measure(() =>
          ctx.command({ type: "card.unsuspend", payload: { cardIds: [cardId] } }),
        );
      },
    },
  ],
  "attempt.create": [
    {
      run: (ctx, measure) => {
        const { cardId } = ctx.newNote();
        return measure(() =>
          ctx.command({
            type: "attempt.create",
            payload: {
              id: crypto.randomUUID(),
              cardId,
              seed: "seed",
              submittedAnswer: "x",
              gradingResult: { passed: true, expected: "x", submitted: "x" },
            },
          }),
        );
      },
    },
  ],
  // Server-internal: only the rating core builds one; a manual Review stands in for it here.
  "review.record": [
    {
      run: (ctx, measure) => {
        const { cardId } = ctx.newNote();
        const { scheduling } = find(ctx.snapshot().cards, cardId);
        return measure(() =>
          ctx.command({
            type: "review.record",
            payload: {
              id: crypto.randomUUID(),
              cardId,
              attemptId: null,
              reviewedAt: Date.now(),
              studyDay: scheduling.lastReviewStudyDay ?? "2026-01-01",
              kind: "manual",
              rating: null,
              durationMs: 0,
              cardStateBefore: scheduling.state,
              scheduledDaysBefore: null,
              elapsedDays: null,
              stateBefore: { scheduling, buriedSiblingIds: [], addedLeechTag: false },
              nextScheduling: scheduling,
            },
          }),
        );
      },
    },
  ],
  "review.rate": [
    {
      run: (ctx, measure) => {
        const { cardId } = ctx.newNote();
        return measure(() => ctx.rate(cardId));
      },
    },
  ],
  "review.undo": [
    {
      run: async (ctx, measure) => {
        const { cardId } = ctx.newNote();
        const reviewId = await ctx.rate(cardId);
        return measure(() => ctx.command({ type: "review.undo", payload: { reviewId } }));
      },
    },
  ],
  "review.offline_rate": [
    {
      run: (ctx, measure) => {
        const { cardId } = ctx.newNote();
        return measure(() =>
          ctx.offline({
            version: 4,
            command: rating(ctx.snapshot(), cardId, crypto.randomUUID()),
          }),
        );
      },
    },
  ],
  "review.offline_undo": [
    {
      run: (ctx, measure) => {
        const { cardId } = ctx.newNote();
        const reviewId = crypto.randomUUID();
        const ratingOperationId = ctx.offline({
          version: 4,
          command: rating(ctx.snapshot(), cardId, reviewId),
        });
        return measure(() =>
          ctx.offline({
            version: 5,
            command: { type: "review.offline_undo", payload: { reviewId, ratingOperationId } },
          }),
        );
      },
    },
  ],
  "media_asset.create": [{ run: (ctx, measure) => measure(() => ctx.upload()) }],
  "media_asset.delete": [
    {
      run: async (ctx, measure) => {
        const id = await ctx.upload();
        return measure(() => ctx.command({ type: "media_asset.delete", payload: { id } }));
      },
    },
  ],
};

const expectedFor = { tracked: "recorded", untracked: "not-recorded" } as const;

test("every command records replica changes exactly as its catalog entry declares", async () => {
  const world = await worlds.start();
  const ctx = new ProbeContext(world);
  const results: { label: string; declared: Observed; observed: Observed }[] = [];

  for (const type of Object.keys(PROBES) as CommandType[]) {
    const { replica } = COMMAND_CATALOG[type];
    const probes = PROBES[type] as readonly {
      readonly label?: string;
      readonly expect?: Observed;
      readonly run: ProbeRun;
    }[];
    expect({ type, probes: probes.length }).not.toEqual({ type, probes: 0 });
    for (const probe of probes) {
      const label = probe.label ? `${type} (${probe.label})` : type;
      let observed: Observed | undefined;
      await probe.run(ctx, async (act) => {
        expect({ label, measured: observed }).toEqual({ label, measured: undefined });
        observed = await ctx.measure(type, act);
        return observed;
      });
      if (!observed) throw new Error(`${label} never measured its command`);
      const declared = replica === "partial" ? probe.expect : expectedFor[replica];
      if (!declared) throw new Error(`${label} must state which partial path it takes`);
      results.push({ label, declared, observed });
    }
  }

  expect(results.filter(({ declared, observed }) => declared !== observed)).toEqual([]);
});
