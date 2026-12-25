import { describe, expect, test } from "bun:test";
import {
  assertedCollectionPreferenceKeys,
  BUILTIN_NOTE_TYPES,
  CLOZE_BUILTIN_NOTE_TYPE,
  createInitialSchedulingState,
  DEFAULT_CLEANUP_PREFERENCES,
  DEFAULT_CLOZE_CARD_CSS,
  DEFAULT_DAY_ROLLOVER_HOUR,
  DEFAULT_DECK_NAME,
  DEFAULT_DECK_PRESET_CONFIG,
  DEFAULT_DECK_PRESET_NAME,
  DEFAULT_STUDY_PREFERENCES,
  DEFAULT_TIMEZONE,
  DEFAULT_TRASH_RETENTION_DAYS,
  DEFAULT_UNUSED_MEDIA_CLEANUP_ENABLED,
  DEFAULT_UNUSED_MEDIA_CLEANUP_HOUR,
  DEFAULT_UNUSED_MEDIA_GRACE_HOURS,
  DOMAIN_COMMAND_SCHEMA_VERSION,
  FSRS_6_DEFAULT_WEIGHTS,
  isValidIanaTimezone,
  isValidStudyDay,
  mergeOfflineCollectionPreferences,
  normalizeCollectionUiPreferences,
  STANDARD_BUILTIN_NOTE_TYPES,
  validateAttemptInput,
  validateCleanupPreferences,
  validateCollectionPreferences,
  validateDeckOverrides,
  validateDeckPresetConfig,
  validateDomainCommandEnvelope,
  validateNoteTypeInput,
  validateReviewInput,
  validateSchedulingState,
} from "./index";

describe("@openstudy/domain defaults & built-in Standard Note Types", () => {
  test("exports canonical Collection, Deck, and Deck Preset defaults", () => {
    expect(DEFAULT_TIMEZONE).toBe("UTC");
    expect(DEFAULT_DAY_ROLLOVER_HOUR).toBe(4);
    expect(DEFAULT_DECK_NAME).toBe("Default");
    expect(DEFAULT_DECK_PRESET_NAME).toBe("Default");

    expect(FSRS_6_DEFAULT_WEIGHTS).toHaveLength(21);
    expect(DEFAULT_DECK_PRESET_CONFIG).toMatchObject({
      desiredRetention: 0.9,
      maximumInterval: 36500,
      enableShortTerm: true,
      newPerDay: 20,
      reviewsPerDay: 200,
      newCardsIgnoreReviewLimit: false,
      learningStepsMinutes: [1, 10],
      relearningStepsMinutes: [10],
      learnAheadMinutes: 20,
      newCardMix: "after_reviews",
      newSortOrder: "sequential",
      reviewSortOrder: "due_then_random",
      buryNewSiblings: true,
      buryReviewSiblings: true,
      buryInterdayLearningSiblings: false,
      leechThreshold: 8,
      leechAction: "suspend",
      maxAnswerSeconds: 60,
      easyDays: { sun: 1, mon: 1, tue: 1, wed: 1, thu: 1, fri: 1, sat: 1 },
    });
    expect(validateDeckPresetConfig(DEFAULT_DECK_PRESET_CONFIG).ok).toBe(true);
  });

  test("defines the 4 M2 Standard built-in Note Types with valid fields and Card Templates", () => {
    expect(STANDARD_BUILTIN_NOTE_TYPES.map((nt) => nt.name)).toEqual([
      "Basic",
      "Basic (and reversed card)",
      "Basic (optional reversed card)",
      "Basic (type in the answer)",
    ]);
    expect(STANDARD_BUILTIN_NOTE_TYPES.map((nt) => nt.builtInKind)).toEqual([
      "basic",
      "basic_reversed",
      "basic_optional_reversed",
      "basic_type_in",
    ]);

    for (const spec of STANDARD_BUILTIN_NOTE_TYPES) {
      expect(spec.kind).toBe("standard");
      const validated = validateNoteTypeInput({
        name: spec.name,
        kind: spec.kind,
        builtInKind: spec.builtInKind,
        css: spec.css,
        fields: spec.fields.map((field, index) => ({
          id: `fld-${index}`,
          ordinal: index,
          ...field,
        })),
        cardTemplates: spec.cardTemplates.map((tpl, index) => ({
          id: `tpl-${index}`,
          ordinal: index,
          deckOverrideId: null,
          ...tpl,
        })),
      });
      expect(validated.ok).toBe(true);
    }

    const typeIn = STANDARD_BUILTIN_NOTE_TYPES.find((nt) => nt.builtInKind === "basic_type_in");
    expect(typeIn?.cardTemplates[0]?.frontTemplate).toContain("{{type:Back}}");
    expect(typeIn?.cardTemplates[0]?.backTemplate).toContain("{{type:Back}}");
  });

  test("defines the canonical Cloze built-in Note Type and includes it in BUILTIN_NOTE_TYPES", () => {
    expect(CLOZE_BUILTIN_NOTE_TYPE.name).toBe("Cloze");
    expect(CLOZE_BUILTIN_NOTE_TYPE.kind).toBe("cloze");
    expect(CLOZE_BUILTIN_NOTE_TYPE.builtInKind).toBe("cloze");
    expect(CLOZE_BUILTIN_NOTE_TYPE.css).toBe(DEFAULT_CLOZE_CARD_CSS);
    expect(CLOZE_BUILTIN_NOTE_TYPE.css).toContain(".cloze");
    expect(CLOZE_BUILTIN_NOTE_TYPE.fields).toEqual([
      { name: "Text", kind: "cloze_text", sticky: false, rtl: false, isSortField: true },
      { name: "Back Extra", kind: "rich_text", sticky: false, rtl: false },
    ]);
    expect(CLOZE_BUILTIN_NOTE_TYPE.cardTemplates).toHaveLength(1);
    expect(CLOZE_BUILTIN_NOTE_TYPE.cardTemplates[0]?.frontTemplate).toContain("{{cloze:Text}}");
    expect(CLOZE_BUILTIN_NOTE_TYPE.cardTemplates[0]?.backTemplate).toContain("{{cloze:Text}}");
    expect(CLOZE_BUILTIN_NOTE_TYPE.cardTemplates[0]?.backTemplate).toContain("{{Back Extra}}");

    const validated = validateNoteTypeInput({
      name: CLOZE_BUILTIN_NOTE_TYPE.name,
      kind: CLOZE_BUILTIN_NOTE_TYPE.kind,
      builtInKind: CLOZE_BUILTIN_NOTE_TYPE.builtInKind,
      css: CLOZE_BUILTIN_NOTE_TYPE.css,
      fields: CLOZE_BUILTIN_NOTE_TYPE.fields.map((field, index) => ({
        id: `fld-${index}`,
        ordinal: index,
        ...field,
      })),
      cardTemplates: CLOZE_BUILTIN_NOTE_TYPE.cardTemplates.map((tpl, index) => ({
        id: `tpl-${index}`,
        ordinal: index,
        deckOverrideId: null,
        ...tpl,
      })),
    });
    expect(validated.ok).toBe(true);

    expect(BUILTIN_NOTE_TYPES.map((nt) => nt.builtInKind)).toEqual([
      "basic",
      "basic_reversed",
      "basic_optional_reversed",
      "basic_type_in",
      "cloze",
      "image_occlusion",
    ]);
  });
});

describe("@openstudy/domain validators", () => {
  test("validates StudyDay calendar strings strictly including leap years", () => {
    expect(isValidStudyDay("2024-02-29")).toBe(true);
    expect(isValidStudyDay("2025-02-28")).toBe(true);
    expect(isValidStudyDay("2025-02-29")).toBe(false);
    expect(isValidStudyDay("2025-13-01")).toBe(false);
    expect(isValidStudyDay("2025-00-10")).toBe(false);
    expect(isValidStudyDay("2025-1-5")).toBe(false);
    expect(isValidStudyDay("not-a-date")).toBe(false);
  });

  test("validates Collection preferences (IANA timezone and dayRolloverHour 0..23)", () => {
    expect(isValidIanaTimezone("UTC")).toBe(true);
    expect(isValidIanaTimezone("America/New_York")).toBe(true);
    expect(isValidIanaTimezone("Asia/Tokyo")).toBe(true);
    expect(isValidIanaTimezone("Mars/Olympus_Mons")).toBe(false);

    expect(
      validateCollectionPreferences({
        timezone: "America/Los_Angeles",
        timezoneAutomatic: true,
        dayRolloverHour: 4,
      }),
    ).toEqual({
      ok: true,
      value: { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
    });

    expect(
      validateCollectionPreferences({
        timezone: "Invalid/Zone",
        timezoneAutomatic: true,
        dayRolloverHour: 4,
      }).ok,
    ).toBe(false);
    expect(
      validateCollectionPreferences({
        timezone: "UTC",
        timezoneAutomatic: "yes" as unknown as boolean,
        dayRolloverHour: 4,
      }).ok,
    ).toBe(false);
    expect(
      validateCollectionPreferences({
        timezone: "UTC",
        timezoneAutomatic: false,
        dayRolloverHour: 24,
      }).ok,
    ).toBe(false);
    expect(
      validateCollectionPreferences({
        timezone: "UTC",
        timezoneAutomatic: false,
        dayRolloverHour: -1,
      }).ok,
    ).toBe(false);
    expect(
      validateCollectionPreferences({
        timezone: "UTC",
        timezoneAutomatic: false,
        dayRolloverHour: 4.5,
      }).ok,
    ).toBe(false);
  });

  test("validates DeckPresetConfig FSRS-6 weights (17/19/21), bounds, and steps", () => {
    // 17-weight and 19-weight legacy FSRS arrays are allowed alongside 21-weight FSRS-6
    expect(
      validateDeckPresetConfig({
        ...DEFAULT_DECK_PRESET_CONFIG,
        fsrsWeights: FSRS_6_DEFAULT_WEIGHTS.slice(0, 17),
      }).ok,
    ).toBe(true);
    expect(
      validateDeckPresetConfig({
        ...DEFAULT_DECK_PRESET_CONFIG,
        fsrsWeights: FSRS_6_DEFAULT_WEIGHTS.slice(0, 19),
      }).ok,
    ).toBe(true);
    // 18 weights is invalid
    expect(
      validateDeckPresetConfig({
        ...DEFAULT_DECK_PRESET_CONFIG,
        fsrsWeights: FSRS_6_DEFAULT_WEIGHTS.slice(0, 18),
      }).ok,
    ).toBe(false);

    // Empty learning/relearning steps are valid (delegates short-term to FSRS-6)
    expect(
      validateDeckPresetConfig({
        ...DEFAULT_DECK_PRESET_CONFIG,
        learningStepsMinutes: [],
        relearningStepsMinutes: [],
      }).ok,
    ).toBe(true);

    // Non-positive steps, bad retention, or negative limits fail
    expect(
      validateDeckPresetConfig({
        ...DEFAULT_DECK_PRESET_CONFIG,
        learningStepsMinutes: [0],
      }).ok,
    ).toBe(false);
    expect(
      validateDeckPresetConfig({
        ...DEFAULT_DECK_PRESET_CONFIG,
        desiredRetention: 1.05,
      }).ok,
    ).toBe(false);
    expect(
      validateDeckPresetConfig({
        ...DEFAULT_DECK_PRESET_CONFIG,
        maxAnswerSeconds: 0,
      }).ok,
    ).toBe(false);
  });

  test("validates DeckOverrides including ExamDeadline and daily limit overrides", () => {
    expect(
      validateDeckOverrides({
        desiredRetention: 0.92,
        dailyLimits: { newPerDay: 10, reviewsPerDay: 100, studyDay: "2026-04-20" },
        examDeadline: { targetDate: "2026-06-15", leadTimeDays: 3 },
      }).ok,
    ).toBe(true);

    expect(
      validateDeckOverrides({
        examDeadline: { targetDate: "2026-02-30", leadTimeDays: 3 },
      }).ok,
    ).toBe(false);
  });

  test("validates orthogonal SchedulingState and rejects inconsistent burial or invalid StudyDay", () => {
    const initial = createInitialSchedulingState(42);
    expect(initial.state).toBe("new");
    expect(initial.newPosition).toBe(42);
    expect(initial.suspended).toBe(false);
    expect(validateSchedulingState(initial).ok).toBe(true);

    expect(
      validateSchedulingState({
        ...initial,
        dueDay: "2026-04-20",
        scheduledDays: 7,
        lastReviewStudyDay: "2026-04-13",
        buriedUntilDay: "2026-04-20",
        buryKind: "sibling",
      }).ok,
    ).toBe(true);

    // Bury kind without buriedUntilDay is inconsistent
    expect(
      validateSchedulingState({
        ...initial,
        buriedUntilDay: null,
        buryKind: "sibling",
      }).ok,
    ).toBe(false);

    // Invalid StudyDay fails
    expect(
      validateSchedulingState({
        ...initial,
        dueDay: "2026-99-99",
      }).ok,
    ).toBe(false);
  });

  test("validates Review and Attempt records with ADR-0004 & ADR-0014 scalar fields", () => {
    const validAttempt = validateAttemptInput({
      id: "att-1",
      cardId: "card-1",
      seed: "card-1:0",
      submittedAnswer: "Tokyo",
      gradingResult: {
        passed: true,
        expected: "Tokyo",
        submitted: "Tokyo",
        segments: [{ kind: "good", text: "Tokyo" }],
      },
      createdAt: 1_750_000_000_000,
    });
    expect(validAttempt.ok).toBe(true);

    const validReview = validateReviewInput({
      id: "rev-1",
      cardId: "card-1",
      attemptId: "att-1",
      reviewedAt: 1_750_000_005_000,
      studyDay: "2026-04-20",
      kind: "review",
      rating: 3,
      durationMs: 4200,
      cardStateBefore: "review",
      scheduledDaysBefore: 14,
      elapsedDays: 14,
      undoneAt: null,
      stateBefore: {
        scheduling: createInitialSchedulingState(0),
        buriedSiblingIds: ["card-2"],
        addedLeechTag: false,
      },
    });
    expect(validReview.ok).toBe(true);

    // Negative duration or out-of-range rating fails
    expect(
      validateReviewInput({
        id: "rev-2",
        cardId: "card-1",
        attemptId: null,
        reviewedAt: 1_750_000_005_000,
        studyDay: "2026-04-20",
        kind: "review",
        rating: 5 as unknown as 1,
        durationMs: -10,
        cardStateBefore: "review",
        scheduledDaysBefore: 14,
        elapsedDays: 14,
        undoneAt: null,
        stateBefore: {
          scheduling: createInitialSchedulingState(0),
          buriedSiblingIds: [],
          addedLeechTag: false,
        },
      }).ok,
    ).toBe(false);
  });

  test("every offline-only command requires the checkpoint revision it was saved against", () => {
    const deckChange = {
      type: "deck.offline_change",
      payload: {
        id: "deck-1",
        change: { kind: "rename", before: "Old", name: "New" },
        dependsOn: [],
      },
    } as const;
    const envelope = { schemaVersion: 1, operationId: "op-1", collectionId: "col-1" } as const;
    expect(validateDomainCommandEnvelope({ ...envelope, command: deckChange })).toMatchObject({
      ok: false,
      issues: [{ path: "baseRevision" }],
    });
    expect(
      validateDomainCommandEnvelope({ ...envelope, baseRevision: 3, command: deckChange }).ok,
    ).toBe(true);
  });

  test("validates Collection-scoped DomainCommandEnvelope", () => {
    expect(DOMAIN_COMMAND_SCHEMA_VERSION).toBe(1);

    const valid = validateDomainCommandEnvelope({
      schemaVersion: 1,
      operationId: "op-123",
      collectionId: "col-1",
      baseRevision: 0,
      command: {
        type: "deck.create",
        payload: {
          id: "deck-1",
          parentDeckId: null,
          name: "Japanese",
          presetId: "preset-1",
        },
      },
    });
    expect(valid.ok).toBe(true);

    const invalid = validateDomainCommandEnvelope({
      schemaVersion: 1,
      operationId: "   ",
      collectionId: "col-1",
      baseRevision: -2,
      command: {
        type: "deck.create",
        payload: {
          id: "deck-1",
          parentDeckId: null,
          name: "Bad::Name",
          presetId: "preset-1",
        },
      },
    });
    expect(invalid.ok).toBe(false);

    const validBatch = validateDomainCommandEnvelope({
      schemaVersion: 1,
      operationId: "op-batch-1",
      collectionId: "col-1",
      command: {
        type: "card.batch_update_scheduling",
        payload: {
          updates: [
            {
              id: "card-1",
              scheduling: {
                ...createInitialSchedulingState(0),
                buriedUntilDay: "2026-06-15",
                buryKind: "manual",
              },
            },
          ],
        },
      },
    });
    expect(validBatch.ok).toBe(true);

    const emptyBatch = validateDomainCommandEnvelope({
      schemaVersion: 1,
      operationId: "op-batch-empty",
      collectionId: "col-1",
      command: {
        type: "card.batch_update_scheduling",
        payload: { updates: [] },
      },
    });
    expect(emptyBatch.ok).toBe(false);
  });

  test("validates aggregate command envelopes and preserves nested issue paths across all command families", () => {
    const emptyPrefs = validateDomainCommandEnvelope({
      schemaVersion: 1,
      operationId: "op-prefs",
      collectionId: "col-1",
      command: { type: "collection.update_preferences", payload: {} },
    });
    expect(emptyPrefs.ok).toBe(false);
    if (!emptyPrefs.ok) {
      expect(emptyPrefs.issues.map((issue) => issue.path)).toContain("command.payload");
    }

    const badPreset = validateDomainCommandEnvelope({
      schemaVersion: 1,
      operationId: "op-preset",
      collectionId: "col-1",
      command: {
        type: "deck_preset.create",
        payload: {
          id: "preset-2",
          name: "Custom",
          config: { ...DEFAULT_DECK_PRESET_CONFIG, desiredRetention: 0.5 },
        },
      },
    });
    expect(badPreset.ok).toBe(false);
    if (!badPreset.ok) {
      expect(badPreset.issues.map((issue) => issue.path)).toContain(
        "command.payload.config.desiredRetention",
      );
    }

    const badNoteType = validateDomainCommandEnvelope({
      schemaVersion: 1,
      operationId: "op-nt",
      collectionId: "col-1",
      command: {
        type: "note_type.create",
        payload: {
          id: "nt-1",
          name: "Bad",
          kind: "standard",
          css: "",
          fields: [],
          cardTemplates: [],
        },
      },
    });
    expect(badNoteType.ok).toBe(false);
    if (!badNoteType.ok) {
      expect(badNoteType.issues.map((issue) => issue.path)).toEqual([
        "command.payload.fields",
        "command.payload.cardTemplates",
      ]);
    }

    const badNote = validateDomainCommandEnvelope({
      schemaVersion: 1,
      operationId: "op-note",
      collectionId: "col-1",
      command: {
        type: "note.create",
        payload: {
          id: "note-1",
          noteTypeId: "nt-1",
          fields: { Front: "Q" },
          tags: ["bad tag"],
          cards: [
            {
              id: "card-1",
              deckId: "deck-1",
              generationKey: "tpl-1",
              scheduling: {
                ...createInitialSchedulingState(0),
                buriedUntilDay: null,
                buryKind: "manual",
              },
            },
          ],
        },
      },
    });
    expect(badNote.ok).toBe(false);
    if (!badNote.ok) {
      expect(badNote.issues.map((issue) => issue.path)).toEqual([
        "command.payload.tags[0]",
        "command.payload.cards[0].scheduling.buryKind",
      ]);
    }

    const badReview = validateDomainCommandEnvelope({
      schemaVersion: 1,
      operationId: "op-review",
      collectionId: "col-1",
      command: {
        type: "review.record",
        payload: {
          id: "rev-1",
          cardId: "card-1",
          attemptId: null,
          reviewedAt: 1_750_000_000_000,
          studyDay: "2026-06-15",
          kind: "review",
          rating: 3,
          durationMs: 1200,
          cardStateBefore: "review",
          scheduledDaysBefore: 5,
          elapsedDays: 5,
          stateBefore: {
            scheduling: createInitialSchedulingState(0),
            buriedSiblingIds: [],
            addedLeechTag: false,
          },
          nextScheduling: { ...createInitialSchedulingState(0), dueDay: "2026-99-99" },
          burySiblings: { cardIds: [" "], untilDay: "bad-day" },
        },
      },
    });
    expect(badReview.ok).toBe(false);
    if (!badReview.ok) {
      expect(badReview.issues.map((issue) => issue.path)).toEqual([
        "command.payload.nextScheduling.dueDay",
        "command.payload.burySiblings.untilDay",
        "command.payload.burySiblings.cardIds",
      ]);
    }

    const unknownCmd = validateDomainCommandEnvelope({
      schemaVersion: 1,
      operationId: "op-unknown",
      collectionId: "col-1",
      command: { type: "unknown.op", payload: {} } as unknown as Parameters<
        typeof validateDomainCommandEnvelope
      >[0]["command"],
    });
    expect(unknownCmd.ok).toBe(false);
    if (!unknownCmd.ok) {
      expect(unknownCmd.issues).toEqual([
        { path: "command.type", message: "Unknown domain command type." },
      ]);
    }
  });

  test("review.rate accepts a rating and refuses any outcome or answer time a client names", () => {
    const rate = (payload: Record<string, unknown>) =>
      validateDomainCommandEnvelope({
        schemaVersion: 1,
        operationId: "op-rate",
        collectionId: "col-1",
        command: { type: "review.rate", payload } as unknown as Parameters<
          typeof validateDomainCommandEnvelope
        >[0]["command"],
      });
    const valid = {
      cardId: "card-1",
      rating: 3,
      durationMs: 1234.5,
      attemptId: null,
      filteredDeckId: null,
      targetDeckId: "deck-1",
      studyEarly: false,
    };
    const paths = (payload: Record<string, unknown>) => {
      const result = rate(payload);
      return result.ok ? [] : result.issues.map((issue) => issue.path);
    };

    expect(rate(valid).ok).toBe(true);
    expect(
      rate({ ...valid, attemptId: "attempt-1", filteredDeckId: "fd-1", targetDeckId: null }).ok,
    ).toBe(true);
    expect(rate({ ...valid, studyEarly: true }).ok).toBe(true);
    expect(
      paths({
        ...valid,
        nextScheduling: createInitialSchedulingState(0),
        reviewedAt: 1_750_000_000_000,
      }),
    ).toEqual(["command.payload.nextScheduling", "command.payload.reviewedAt"]);
    expect(
      paths({
        cardId: " ",
        rating: 5,
        durationMs: Number.NaN,
        attemptId: "",
        filteredDeckId: 7,
        targetDeckId: "deck-1",
        studyEarly: false,
      }),
    ).toEqual([
      "command.payload.cardId",
      "command.payload.rating",
      "command.payload.durationMs",
      "command.payload.attemptId",
      "command.payload.filteredDeckId",
    ]);
    // A Home Deck rating needs its target Deck; a Filtered Deck rating must not name one.
    expect(paths({ ...valid, targetDeckId: null })).toEqual(["command.payload.targetDeckId"]);
    expect(paths({ ...valid, targetDeckId: " " })).toEqual(["command.payload.targetDeckId"]);
    expect(paths({ ...valid, filteredDeckId: "fd-1" })).toEqual(["command.payload.targetDeckId"]);
    expect(paths({ ...valid, studyEarly: "yes" })).toEqual(["command.payload.studyEarly"]);
    expect(paths({ ...valid, studyEarly: undefined })).toEqual(["command.payload.studyEarly"]);
    expect(paths({ ...valid, rating: 2.5 })).toEqual(["command.payload.rating"]);
    expect(paths({ cardId: "card-1", rating: 1, durationMs: 0 })).toEqual([
      "command.payload.attemptId",
      "command.payload.filteredDeckId",
      "command.payload.studyEarly",
    ]);
  });

  test("validates cleanup preferences defaults and Trash/Orphan/NoteTypeDelete commands", () => {
    expect(DEFAULT_TRASH_RETENTION_DAYS).toBe(30);
    expect(DEFAULT_UNUSED_MEDIA_CLEANUP_ENABLED).toBe(true);
    expect(DEFAULT_UNUSED_MEDIA_CLEANUP_HOUR).toBe(0);
    expect(DEFAULT_UNUSED_MEDIA_GRACE_HOURS).toBe(24);
    expect(DEFAULT_CLEANUP_PREFERENCES).toEqual({
      trashRetentionDays: 30,
      unusedMediaCleanupEnabled: true,
      unusedMediaCleanupHour: 0,
      unusedMediaGraceHours: 24,
    });

    expect(validateCleanupPreferences(DEFAULT_CLEANUP_PREFERENCES).ok).toBe(true);
    expect(
      validateCleanupPreferences({
        ...DEFAULT_CLEANUP_PREFERENCES,
        trashRetentionDays: 0,
      }).ok,
    ).toBe(false);
    expect(
      validateCleanupPreferences({
        ...DEFAULT_CLEANUP_PREFERENCES,
        unusedMediaCleanupHour: 24,
      }).ok,
    ).toBe(false);
    expect(
      validateCleanupPreferences({
        ...DEFAULT_CLEANUP_PREFERENCES,
        unusedMediaGraceHours: 0,
      }).ok,
    ).toBe(false);

    expect(
      validateDomainCommandEnvelope({
        schemaVersion: 1,
        operationId: "op-clean-prefs",
        collectionId: "col-1",
        command: {
          type: "collection.update_preferences",
          payload: {
            trashRetentionDays: 14,
            unusedMediaCleanupEnabled: false,
            unusedMediaCleanupHour: 3,
            unusedMediaGraceHours: 48,
          },
        },
      }).ok,
    ).toBe(true);

    expect(
      validateDomainCommandEnvelope({
        schemaVersion: 1,
        operationId: "op-note-update-confirm",
        collectionId: "col-1",
        command: {
          type: "note.update",
          payload: {
            id: "note-1",
            fields: { Front: "Q" },
            confirmOrphanCards: true,
            defaultDeckId: "deck-1",
          },
        },
      }).ok,
    ).toBe(true);

    expect(
      validateDomainCommandEnvelope({
        schemaVersion: 1,
        operationId: "op-card-trash",
        collectionId: "col-1",
        command: { type: "card.trash", payload: { id: "card-1" } },
      }).ok,
    ).toBe(true);

    expect(
      validateDomainCommandEnvelope({
        schemaVersion: 1,
        operationId: "op-card-restore",
        collectionId: "col-1",
        command: {
          type: "card.restore",
          payload: { id: "card-1", targetDeckId: "deck-2" },
        },
      }).ok,
    ).toBe(true);

    expect(
      validateDomainCommandEnvelope({
        schemaVersion: 1,
        operationId: "op-note-restore-target",
        collectionId: "col-1",
        command: {
          type: "note.restore",
          payload: { id: "note-1", targetDeckId: "deck-2" },
        },
      }).ok,
    ).toBe(true);

    expect(
      validateDomainCommandEnvelope({
        schemaVersion: 1,
        operationId: "op-nt-delete",
        collectionId: "col-1",
        command: { type: "note_type.delete", payload: { id: "nt-1" } },
      }).ok,
    ).toBe(true);

    expect(
      validateDomainCommandEnvelope({
        schemaVersion: 1,
        operationId: "op-purge-empty",
        collectionId: "col-1",
        command: { type: "trash.purge_items", payload: {} },
      }).ok,
    ).toBe(false);

    expect(
      validateDomainCommandEnvelope({
        schemaVersion: 1,
        operationId: "op-purge-valid",
        collectionId: "col-1",
        command: {
          type: "trash.purge_items",
          payload: { noteIds: ["note-1"], cardIds: ["card-1"], deckIds: ["deck-1"] },
        },
      }).ok,
    ).toBe(true);

    expect(
      validateDomainCommandEnvelope({
        schemaVersion: 1,
        operationId: "op-empty-trash",
        collectionId: "col-1",
        command: {
          type: "trash.empty",
          payload: { olderThanOrEqualTo: 1_750_000_000_000 },
        },
      }).ok,
    ).toBe(true);
  });

  test("validates note_type.update fields, cardTemplates, css, and confirmOrphanCards", () => {
    expect(
      validateDomainCommandEnvelope({
        schemaVersion: 1,
        operationId: "op-nt-update-valid",
        collectionId: "col-1",
        command: {
          type: "note_type.update",
          payload: {
            id: "nt-1",
            name: "Updated Basic",
            css: ".card { color: red; }",
            fields: [
              {
                id: "f-1",
                name: "Front",
                kind: "rich_text",
                ordinal: 0,
                sticky: false,
                rtl: false,
                isSortField: true,
              },
              { id: "f-2", name: "Back", kind: "rich_text", ordinal: 1, sticky: false, rtl: false },
            ],
            cardTemplates: [
              {
                id: "tpl-1",
                name: "Card 1",
                ordinal: 0,
                frontTemplate: "{{Front}}",
                backTemplate: "{{FrontSide}}<hr id=answer>{{Back}}",
                deckOverrideId: null,
              },
            ],
            confirmOrphanCards: true,
          },
        },
      }).ok,
    ).toBe(true);

    // Rejects empty fields array
    expect(
      validateDomainCommandEnvelope({
        schemaVersion: 1,
        operationId: "op-nt-update-empty-fields",
        collectionId: "col-1",
        command: {
          type: "note_type.update",
          payload: { id: "nt-1", fields: [] },
        },
      }).ok,
    ).toBe(false);

    // Rejects duplicate field names (case-insensitive)
    expect(
      validateDomainCommandEnvelope({
        schemaVersion: 1,
        operationId: "op-nt-update-dup-fields",
        collectionId: "col-1",
        command: {
          type: "note_type.update",
          payload: {
            id: "nt-1",
            fields: [
              {
                id: "f-1",
                name: "Front",
                kind: "rich_text",
                ordinal: 0,
                sticky: false,
                rtl: false,
              },
              {
                id: "f-2",
                name: "front",
                kind: "plain_text",
                ordinal: 1,
                sticky: false,
                rtl: false,
              },
            ],
          },
        },
      }).ok,
    ).toBe(false);

    // Rejects empty cardTemplates array
    expect(
      validateDomainCommandEnvelope({
        schemaVersion: 1,
        operationId: "op-nt-update-empty-tpls",
        collectionId: "col-1",
        command: {
          type: "note_type.update",
          payload: { id: "nt-1", cardTemplates: [] },
        },
      }).ok,
    ).toBe(false);

    // Rejects non-boolean confirmOrphanCards
    expect(
      validateDomainCommandEnvelope({
        schemaVersion: 1,
        operationId: "op-nt-update-bad-confirm",
        collectionId: "col-1",
        command: {
          type: "note_type.update",
          payload: {
            id: "nt-1",
            confirmOrphanCards: "yes" as unknown as boolean,
          },
        },
      }).ok,
    ).toBe(false);
  });

  test("validates uiPreferences browser column visibility and sort order in collection.update_preferences", () => {
    const valid = validateDomainCommandEnvelope({
      schemaVersion: 1,
      operationId: "op-ui-prefs-ok",
      collectionId: "col-1",
      command: {
        type: "collection.update_preferences",
        payload: {
          uiPreferences: {
            browser: {
              cardsVisibleColumns: ["sortField", "homeDeck", "difficulty", "retrievability"],
              cardsSortBy: "difficulty",
              cardsSortDirection: "desc",
              notesVisibleColumns: ["sortField", "noteType", "homeDecks"],
              notesSortBy: "createdAt",
              notesSortDirection: "asc",
              inspectorPosition: "bottom",
            },
          },
        },
      },
    });
    expect(valid.ok).toBe(true);

    // Rejects empty column list, unknown column key, or duplicate column key
    expect(
      validateDomainCommandEnvelope({
        schemaVersion: 1,
        operationId: "op-ui-prefs-empty-cols",
        collectionId: "col-1",
        command: {
          type: "collection.update_preferences",
          payload: {
            uiPreferences: {
              browser: {
                cardsVisibleColumns: [],
              },
            },
          },
        },
      }).ok,
    ).toBe(false);

    expect(
      validateDomainCommandEnvelope({
        schemaVersion: 1,
        operationId: "op-ui-prefs-bad-col",
        collectionId: "col-1",
        command: {
          type: "collection.update_preferences",
          payload: {
            uiPreferences: {
              browser: {
                cardsSortBy: "unknownCol" as unknown as "due",
              },
            },
          },
        },
      }).ok,
    ).toBe(false);
  });

  test("hydrates and validates uiPreferences.study defaults and patches safely", () => {
    expect(DEFAULT_STUDY_PREFERENCES).toEqual({
      showRemainingCounts: true,
      showNextIntervals: true,
      showReviewTimer: false,
      swipeGesturesEnabled: false,
      wakeLockEnabled: true,
    });

    // Legacy persisted rows lacking `study` hydrate cleanly with defaults
    const hydratedLegacy = normalizeCollectionUiPreferences({
      browser: { cardsSortBy: "lapses" },
    });
    expect(hydratedLegacy.study).toEqual(DEFAULT_STUDY_PREFERENCES);
    expect(hydratedLegacy.browser.cardsSortBy).toBe("lapses");

    // Partial/malformed values fall back cleanly per field
    const hydratedPartial = normalizeCollectionUiPreferences({
      study: {
        showRemainingCounts: false,
        showNextIntervals: "yes",
        showReviewTimer: true,
        swipeGesturesEnabled: true,
        wakeLockEnabled: false,
      },
    });
    expect(hydratedPartial.study).toEqual({
      showRemainingCounts: false,
      showNextIntervals: true,
      showReviewTimer: true,
      swipeGesturesEnabled: true,
      wakeLockEnabled: false,
    });

    // Valid study-only patch
    expect(
      validateDomainCommandEnvelope({
        schemaVersion: 1,
        operationId: "op-study-prefs-ok",
        collectionId: "col-1",
        command: {
          type: "collection.update_preferences",
          payload: {
            uiPreferences: {
              study: {
                showRemainingCounts: false,
                showNextIntervals: false,
                showReviewTimer: true,
                swipeGesturesEnabled: true,
                wakeLockEnabled: false,
              },
            },
          },
        },
      }).ok,
    ).toBe(true);

    // Rejects non-boolean study preference values and empty study patches
    expect(
      validateDomainCommandEnvelope({
        schemaVersion: 1,
        operationId: "op-study-prefs-bad-type",
        collectionId: "col-1",
        command: {
          type: "collection.update_preferences",
          payload: {
            uiPreferences: {
              study: {
                swipeGesturesEnabled: "true" as unknown as boolean,
              },
            },
          },
        },
      }).ok,
    ).toBe(false);

    expect(
      validateDomainCommandEnvelope({
        schemaVersion: 1,
        operationId: "op-study-prefs-empty",
        collectionId: "col-1",
        command: {
          type: "collection.update_preferences",
          payload: {
            uiPreferences: {
              study: {},
            },
          },
        },
      }).ok,
    ).toBe(false);
  });

  test("accepts ascending_intervals and descending_intervals reviewSortOrder values", () => {
    expect(
      validateDeckPresetConfig({
        ...DEFAULT_DECK_PRESET_CONFIG,
        reviewSortOrder: "ascending_intervals",
      }).ok,
    ).toBe(true);
    expect(
      validateDeckPresetConfig({
        ...DEFAULT_DECK_PRESET_CONFIG,
        reviewSortOrder: "descending_intervals",
      }).ok,
    ).toBe(true);
  });

  test("validates deck.apply_preset_to_subdecks and deck_preset.reschedule_cards commands", () => {
    expect(
      validateDomainCommandEnvelope({
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-apply-subdecks",
        collectionId: "col-1",
        command: {
          type: "deck.apply_preset_to_subdecks",
          payload: { id: "deck-root", presetId: "preset-custom" },
        },
      }).ok,
    ).toBe(true);

    expect(
      validateDomainCommandEnvelope({
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-apply-subdecks-invalid",
        collectionId: "col-1",
        command: {
          type: "deck.apply_preset_to_subdecks",
          payload: { id: "", presetId: "preset-custom" },
        },
      }).ok,
    ).toBe(false);

    expect(
      validateDomainCommandEnvelope({
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-reschedule-mem",
        collectionId: "col-1",
        command: {
          type: "deck_preset.reschedule_cards",
          payload: { presetId: "preset-1", mode: "memory_state" },
        },
      }).ok,
    ).toBe(true);

    expect(
      validateDomainCommandEnvelope({
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-reschedule-replay",
        collectionId: "col-1",
        command: {
          type: "deck_preset.reschedule_cards",
          payload: { presetId: "preset-1", mode: "replay_history" },
        },
      }).ok,
    ).toBe(true);

    expect(
      validateDomainCommandEnvelope({
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-reschedule-bad-mode",
        collectionId: "col-1",
        command: {
          type: "deck_preset.reschedule_cards",
          payload: {
            presetId: "preset-1",
            mode: "invalid_mode" as unknown as "memory_state",
          },
        },
      }).ok,
    ).toBe(false);

    // #55 Manual scheduling & bulk action commands
    expect(
      validateDomainCommandEnvelope({
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-set-due-1",
        collectionId: "col-1",
        command: {
          type: "card.set_due_date",
          payload: {
            cardIds: ["card-1", "card-2"],
            minOffsetDays: 2,
            maxOffsetDays: 5,
            updateInterval: true,
          },
        },
      }).ok,
    ).toBe(true);

    expect(
      validateDomainCommandEnvelope({
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-set-due-invalid-range",
        collectionId: "col-1",
        command: {
          type: "card.set_due_date",
          payload: {
            cardIds: ["card-1"],
            minOffsetDays: 5,
            maxOffsetDays: 2,
            updateInterval: false,
          },
        },
      }).ok,
    ).toBe(false);

    expect(
      validateDomainCommandEnvelope({
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-reset-1",
        collectionId: "col-1",
        command: {
          type: "card.reset",
          payload: {
            cardIds: ["card-1"],
            restoreNewPosition: true,
            resetCounts: false,
            reviewIds: ["rev-manual-1"],
          },
        },
      }).ok,
    ).toBe(true);

    expect(
      validateDomainCommandEnvelope({
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-bulk-deck-1",
        collectionId: "col-1",
        command: {
          type: "card.bulk_change_home_deck",
          payload: {
            cardIds: ["card-1", "card-2"],
            targetDeckId: "deck-2",
          },
        },
      }).ok,
    ).toBe(true);

    expect(
      validateDomainCommandEnvelope({
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-bulk-state-1",
        collectionId: "col-1",
        command: {
          type: "card.bulk_set_state",
          payload: {
            cardIds: ["card-1"],
            action: "suspend",
          },
        },
      }).ok,
    ).toBe(true);

    expect(
      validateDomainCommandEnvelope({
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-bulk-state-bad",
        collectionId: "col-1",
        command: {
          type: "card.bulk_set_state",
          payload: {
            cardIds: ["card-1"],
            action: "freeze" as unknown as "suspend",
          },
        },
      }).ok,
    ).toBe(false);

    expect(
      validateDomainCommandEnvelope({
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-bulk-tags-1",
        collectionId: "col-1",
        command: {
          type: "note.bulk_update_tags",
          payload: {
            noteIds: ["note-1"],
            addTags: ["biology::cells"],
            removeTags: ["draft"],
          },
        },
      }).ok,
    ).toBe(true);

    expect(
      validateDomainCommandEnvelope({
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-bulk-tags-empty",
        collectionId: "col-1",
        command: {
          type: "note.bulk_update_tags",
          payload: {
            noteIds: ["note-1"],
          },
        },
      }).ok,
    ).toBe(false);

    expect(
      validateDomainCommandEnvelope({
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-bulk-trash-1",
        collectionId: "col-1",
        command: {
          type: "note.bulk_trash",
          payload: {
            noteIds: ["note-1", "note-2"],
          },
        },
      }).ok,
    ).toBe(true);

    expect(
      validateDomainCommandEnvelope({
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-change-nt-1",
        collectionId: "col-1",
        command: {
          type: "note.bulk_change_note_type",
          payload: {
            noteIds: ["note-1"],
            targetNoteTypeId: "nt-2",
            fieldMapping: { Front: "Front", Back: null },
            templateMapping: { "tpl-1": "tpl-target-1" },
            confirmOrphanCards: false,
          },
        },
      }).ok,
    ).toBe(true);

    expect(
      validateDomainCommandEnvelope({
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-find-replace-1",
        collectionId: "col-1",
        command: {
          type: "note.bulk_find_replace",
          payload: {
            noteIds: ["note-1"],
            find: "old",
            replace: "new",
            fieldName: null,
            useRegex: false,
            caseSensitive: false,
          },
        },
      }).ok,
    ).toBe(true);

    expect(
      validateDomainCommandEnvelope({
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-find-replace-bad-regex",
        collectionId: "col-1",
        command: {
          type: "note.bulk_find_replace",
          payload: {
            noteIds: ["note-1"],
            find: "(unclosed",
            replace: "new",
            fieldName: null,
            useRegex: true,
            caseSensitive: false,
          },
        },
      }).ok,
    ).toBe(false);
  });

  test("validates deck.unbury command envelopes", () => {
    expect(
      validateDomainCommandEnvelope({
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-unbury-ok",
        collectionId: "col-1",
        command: {
          type: "deck.unbury",
          payload: { id: "deck-root" },
        },
      }).ok,
    ).toBe(true);

    expect(
      validateDomainCommandEnvelope({
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-unbury-bad",
        collectionId: "col-1",
        command: {
          type: "deck.unbury",
          payload: { id: "  " },
        },
      }).ok,
    ).toBe(false);
  });

  test("validates collection.update_preferences timezoneAutomatic and automaticUpdate payloads", () => {
    const env = (payload: Record<string, unknown>) =>
      validateDomainCommandEnvelope({
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-pref",
        collectionId: "col-1",
        command: {
          type: "collection.update_preferences",
          payload: payload as never,
        },
      });

    expect(env({ timezoneAutomatic: false }).ok).toBe(true);
    expect(env({ timezone: "Asia/Tokyo", timezoneAutomatic: true }).ok).toBe(true);
    expect(env({ timezoneAutomatic: "auto" }).ok).toBe(false);
    expect(env({ timezone: "Asia/Tokyo", automaticUpdate: true }).ok).toBe(true);
    expect(env({ automaticUpdate: true }).ok).toBe(false);
    expect(env({ timezone: "Asia/Tokyo", automaticUpdate: false }).ok).toBe(false);
    expect(env({ timezone: "Asia/Tokyo", dayRolloverHour: 5, automaticUpdate: true }).ok).toBe(
      false,
    );
    expect(
      env({ timezone: "Asia/Tokyo", timezoneAutomatic: false, automaticUpdate: true }).ok,
    ).toBe(false);
  });

  test("validates study_settings.offline_change collection_preferences with legacy, mode, and automatic payloads", () => {
    const env = (change: Record<string, unknown>) =>
      validateDomainCommandEnvelope({
        schemaVersion: DOMAIN_COMMAND_SCHEMA_VERSION,
        operationId: "op-offline-pref",
        collectionId: "col-1",
        baseRevision: 1,
        command: {
          type: "study_settings.offline_change",
          payload: { change: change as never, dependsOn: [] },
        },
      });

    // Legacy 2-key preferences remain accepted
    expect(
      env({
        kind: "collection_preferences",
        before: { timezone: "UTC", dayRolloverHour: 4 },
        after: { timezone: "Asia/Tokyo", dayRolloverHour: 4 },
      }).ok,
    ).toBe(true);

    // 3-key preferences with timezoneAutomatic
    expect(
      env({
        kind: "collection_preferences",
        before: { timezone: "UTC", timezoneAutomatic: true, dayRolloverHour: 4 },
        after: { timezone: "Asia/Tokyo", timezoneAutomatic: false, dayRolloverHour: 5 },
      }).ok,
    ).toBe(true);

    // Automatic update: valid when only timezone changed and both sides are automatic
    expect(
      env({
        kind: "collection_preferences",
        before: { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
        after: { timezone: "Asia/Tokyo", timezoneAutomatic: true, dayRolloverHour: 4 },
        automatic: true,
      }).ok,
    ).toBe(true);

    // Automatic update cannot smuggle rollover or mode changes, or be false/unchanged
    expect(
      env({
        kind: "collection_preferences",
        before: { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
        after: { timezone: "Asia/Tokyo", timezoneAutomatic: true, dayRolloverHour: 5 },
        automatic: true,
      }).ok,
    ).toBe(false);
    expect(
      env({
        kind: "collection_preferences",
        before: { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
        after: { timezone: "Asia/Tokyo", timezoneAutomatic: false, dayRolloverHour: 4 },
        automatic: true,
      }).ok,
    ).toBe(false);
    expect(
      env({
        kind: "collection_preferences",
        before: { timezone: "Asia/Tokyo", timezoneAutomatic: true, dayRolloverHour: 4 },
        after: { timezone: "Asia/Tokyo", timezoneAutomatic: true, dayRolloverHour: 4 },
        automatic: true,
      }).ok,
    ).toBe(false);
    expect(
      env({
        kind: "collection_preferences",
        before: { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
        after: { timezone: "Asia/Tokyo", timezoneAutomatic: true, dayRolloverHour: 4 },
        automatic: false,
      }).ok,
    ).toBe(false);
  });

  test("assertedCollectionPreferenceKeys returns asserted keys in canonical order with fixed-zone coupling", () => {
    // Automatic -> Fixed asserts both timezone and timezoneAutomatic, even on the displayed zone.
    expect(
      assertedCollectionPreferenceKeys(
        { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
        { timezone: "America/Los_Angeles", timezoneAutomatic: false, dayRolloverHour: 4 },
      ),
    ).toEqual(["timezone", "timezoneAutomatic"]);
    expect(
      assertedCollectionPreferenceKeys(
        { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
        { timezone: "Asia/Tokyo", timezoneAutomatic: false, dayRolloverHour: 4 },
      ),
    ).toEqual(["timezone", "timezoneAutomatic"]);

    // Fixed -> Fixed zone edit asserts both timezone and timezoneAutomatic; rollover-only does not.
    expect(
      assertedCollectionPreferenceKeys(
        { timezone: "Asia/Tokyo", timezoneAutomatic: false, dayRolloverHour: 4 },
        { timezone: "America/Los_Angeles", timezoneAutomatic: false, dayRolloverHour: 4 },
      ),
    ).toEqual(["timezone", "timezoneAutomatic"]);
    expect(
      assertedCollectionPreferenceKeys(
        { timezone: "Asia/Tokyo", timezoneAutomatic: false, dayRolloverHour: 4 },
        { timezone: "Asia/Tokyo", timezoneAutomatic: false, dayRolloverHour: 5 },
      ),
    ).toEqual(["dayRolloverHour"]);

    // Fixed -> Automatic asserts only keys whose values changed (same zone vs changed zone).
    expect(
      assertedCollectionPreferenceKeys(
        { timezone: "UTC", timezoneAutomatic: false, dayRolloverHour: 4 },
        { timezone: "UTC", timezoneAutomatic: true, dayRolloverHour: 4 },
      ),
    ).toEqual(["timezoneAutomatic"]);
    expect(
      assertedCollectionPreferenceKeys(
        { timezone: "Asia/Tokyo", timezoneAutomatic: false, dayRolloverHour: 4 },
        { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
      ),
    ).toEqual(["timezone", "timezoneAutomatic"]);

    // Automatic -> Automatic zone move asserts only timezone.
    expect(
      assertedCollectionPreferenceKeys(
        { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
        { timezone: "Asia/Tokyo", timezoneAutomatic: true, dayRolloverHour: 4 },
      ),
    ).toEqual(["timezone"]);

    // Legacy 2-key edits never return timezoneAutomatic or trigger fixed-zone coupling.
    expect(
      assertedCollectionPreferenceKeys(
        { timezone: "UTC", dayRolloverHour: 4 },
        { timezone: "Asia/Tokyo", dayRolloverHour: 4 },
      ),
    ).toEqual(["timezone"]);
    expect(
      assertedCollectionPreferenceKeys(
        { timezone: "UTC", dayRolloverHour: 4 },
        { timezone: "UTC", dayRolloverHour: 6 },
      ),
    ).toEqual(["dayRolloverHour"]);

    // Combined fixed zone + rollover preserves canonical ordering.
    expect(
      assertedCollectionPreferenceKeys(
        { timezone: "Asia/Tokyo", timezoneAutomatic: false, dayRolloverHour: 4 },
        { timezone: "America/Los_Angeles", timezoneAutomatic: false, dayRolloverHour: 6 },
      ),
    ).toEqual(["timezone", "timezoneAutomatic", "dayRolloverHour"]);
    expect(
      assertedCollectionPreferenceKeys(
        { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
        { timezone: "America/Los_Angeles", timezoneAutomatic: false, dayRolloverHour: 6 },
      ),
    ).toEqual(["timezone", "timezoneAutomatic", "dayRolloverHour"]);

    // No-ops (including omitted timezoneAutomatic matching the default) return [].
    expect(
      assertedCollectionPreferenceKeys(
        { timezone: "UTC", timezoneAutomatic: true, dayRolloverHour: 4 },
        { timezone: "UTC", timezoneAutomatic: true, dayRolloverHour: 4 },
      ),
    ).toEqual([]);
    expect(
      assertedCollectionPreferenceKeys(
        { timezone: "UTC", dayRolloverHour: 4 },
        { timezone: "UTC", dayRolloverHour: 4 },
      ),
    ).toEqual([]);
    expect(
      assertedCollectionPreferenceKeys(
        { timezone: "UTC", dayRolloverHour: 4 },
        { timezone: "UTC", timezoneAutomatic: true, dayRolloverHour: 4 },
      ),
    ).toEqual([]);
  });

  test("mergeOfflineCollectionPreferences enforces fixed-zone coupling and non-User timezone moves", () => {
    // Pinning Automatic -> Fixed on the displayed zone succeeds when Instance matches.
    expect(
      mergeOfflineCollectionPreferences(
        { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
        { timezone: "America/Los_Angeles", timezoneAutomatic: false, dayRolloverHour: 4 },
        { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
      ),
    ).toEqual({ ok: true, changes: { timezoneAutomatic: false } });

    // Pinning Automatic -> Fixed conflicts on timezone when another User moved the zone.
    expect(
      mergeOfflineCollectionPreferences(
        { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
        { timezone: "America/Los_Angeles", timezoneAutomatic: false, dayRolloverHour: 4 },
        { timezone: "Europe/Paris", timezoneAutomatic: false, dayRolloverHour: 4 },
      ),
    ).toEqual({ ok: false, fields: ["timezone"] });

    // Editing timezone while staying Fixed conflicts if another device enabled Automatic.
    expect(
      mergeOfflineCollectionPreferences(
        { timezone: "Asia/Tokyo", timezoneAutomatic: false, dayRolloverHour: 4 },
        { timezone: "America/Los_Angeles", timezoneAutomatic: false, dayRolloverHour: 4 },
        { timezone: "Asia/Tokyo", timezoneAutomatic: true, dayRolloverHour: 4 },
      ),
    ).toEqual({ ok: false, fields: ["timezoneAutomatic"] });
    expect(
      mergeOfflineCollectionPreferences(
        { timezone: "Asia/Tokyo", timezoneAutomatic: false, dayRolloverHour: 4 },
        { timezone: "America/Los_Angeles", timezoneAutomatic: false, dayRolloverHour: 4 },
        { timezone: "Europe/Paris", timezoneAutomatic: true, dayRolloverHour: 4 },
      ),
    ).toEqual({ ok: false, fields: ["timezone", "timezoneAutomatic"] });
    expect(
      mergeOfflineCollectionPreferences(
        { timezone: "Asia/Tokyo", timezoneAutomatic: false, dayRolloverHour: 4 },
        { timezone: "America/Los_Angeles", timezoneAutomatic: false, dayRolloverHour: 4 },
        { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
      ),
    ).toEqual({ ok: false, fields: ["timezoneAutomatic"] });
    // Fixed -> Fixed timezone edit still merges independently with a rollover-hour edit.
    expect(
      mergeOfflineCollectionPreferences(
        { timezone: "Asia/Tokyo", timezoneAutomatic: false, dayRolloverHour: 4 },
        { timezone: "America/Los_Angeles", timezoneAutomatic: false, dayRolloverHour: 4 },
        { timezone: "Asia/Tokyo", timezoneAutomatic: false, dayRolloverHour: 6 },
      ),
    ).toEqual({ ok: true, changes: { timezone: "America/Los_Angeles" } });

    // Rollover-only Fixed edit and pre-upgrade 2-key timezone edit stay uncoupled from timezoneAutomatic.
    expect(
      mergeOfflineCollectionPreferences(
        { timezone: "Asia/Tokyo", timezoneAutomatic: false, dayRolloverHour: 4 },
        { timezone: "Asia/Tokyo", timezoneAutomatic: false, dayRolloverHour: 5 },
        { timezone: "Asia/Tokyo", timezoneAutomatic: true, dayRolloverHour: 4 },
      ),
    ).toEqual({ ok: true, changes: { dayRolloverHour: 5 } });
    expect(
      mergeOfflineCollectionPreferences(
        { timezone: "UTC", dayRolloverHour: 4 },
        { timezone: "Asia/Tokyo", dayRolloverHour: 4 },
        { timezone: "UTC", timezoneAutomatic: true, dayRolloverHour: 4 },
      ),
    ).toEqual({ ok: true, changes: { timezone: "Asia/Tokyo" } });

    // Switching Fixed -> Automatic on the same zone merges independently with a rollover edit.
    expect(
      mergeOfflineCollectionPreferences(
        { timezone: "UTC", timezoneAutomatic: false, dayRolloverHour: 4 },
        { timezone: "UTC", timezoneAutomatic: true, dayRolloverHour: 4 },
        { timezone: "UTC", timezoneAutomatic: false, dayRolloverHour: 6 },
      ),
    ).toEqual({ ok: true, changes: { timezoneAutomatic: true } });

    // timezoneMovedWithoutUser: Automatic -> Fixed pinning after a non-User move emits both fields.
    expect(
      mergeOfflineCollectionPreferences(
        { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
        { timezone: "America/Los_Angeles", timezoneAutomatic: false, dayRolloverHour: 4 },
        { timezone: "Asia/Tokyo", timezoneAutomatic: true, dayRolloverHour: 4 },
        { timezoneMovedWithoutUser: true },
      ),
    ).toEqual({
      ok: true,
      changes: { timezone: "America/Los_Angeles", timezoneAutomatic: false },
    });

    // timezoneMovedWithoutUser: legacy 2-key choice converging on a server-move zone still emits timezone.
    expect(
      mergeOfflineCollectionPreferences(
        { timezone: "UTC", dayRolloverHour: 4 },
        { timezone: "America/Los_Angeles", dayRolloverHour: 4 },
        { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
        { timezoneMovedWithoutUser: true },
      ),
    ).toEqual({ ok: true, changes: { timezone: "America/Los_Angeles" } });

    // timezoneMovedWithoutUser: rollover-only edit omits timezone so the non-User move stands.
    expect(
      mergeOfflineCollectionPreferences(
        { timezone: "UTC", dayRolloverHour: 4 },
        { timezone: "UTC", dayRolloverHour: 6 },
        { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
        { timezoneMovedWithoutUser: true },
      ),
    ).toEqual({ ok: true, changes: { dayRolloverHour: 6 } });

    // timezoneMovedWithoutUser: Fixed -> Automatic converging on an auto-moved zone still emits timezone.
    expect(
      mergeOfflineCollectionPreferences(
        { timezone: "Asia/Tokyo", timezoneAutomatic: false, dayRolloverHour: 4 },
        { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
        { timezone: "America/Los_Angeles", timezoneAutomatic: true, dayRolloverHour: 4 },
        { timezoneMovedWithoutUser: true },
      ),
    ).toEqual({ ok: true, changes: { timezone: "America/Los_Angeles" } });

    // timezoneMovedWithoutUser: Fixed -> Fixed edit still conflicts on timezoneAutomatic when another device enabled Automatic and auto-moved.
    expect(
      mergeOfflineCollectionPreferences(
        { timezone: "Asia/Tokyo", timezoneAutomatic: false, dayRolloverHour: 4 },
        { timezone: "America/Los_Angeles", timezoneAutomatic: false, dayRolloverHour: 4 },
        { timezone: "Europe/Paris", timezoneAutomatic: true, dayRolloverHour: 4 },
        { timezoneMovedWithoutUser: true },
      ),
    ).toEqual({ ok: false, fields: ["timezoneAutomatic"] });
  });
});
