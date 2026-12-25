import type { AnkiSourceReviewEvidence, NativeReviewTransition } from "@openstudy/anki-interop";
import { relations, sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  primaryKey,
  real,
  sqliteTable,
  text,
  unique,
  uniqueIndex,
} from "drizzle-orm/sqlite-core";

export const SUPPORTED_SCHEMA_VERSION = 24;

export type InstanceAuthMode = "local" | "oidc";
export type UserRole = "user" | "admin";

export const instanceMetadata = sqliteTable(
  "instance_metadata",
  {
    id: integer("id").primaryKey(),
    schemaVersion: integer("schema_version").notNull(),
    authMode: text("auth_mode", { enum: ["local", "oidc"] }),
    oidcIssuer: text("oidc_issuer"),
    oidcClientId: text("oidc_client_id"),
    /** Set by host-only restore-prep (ADR-0012); startup refuses traffic until it is lifted. */
    restoreHoldSince: integer("restore_hold_since", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [check("instance_metadata_singleton", sql`${table.id} = 1`)],
);

export const user = sqliteTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: integer("email_verified", { mode: "boolean" }).notNull().default(false),
  image: text("image"),
  role: text("role", { enum: ["user", "admin"] })
    .notNull()
    .default("user"),
  disabledAt: integer("disabled_at", { mode: "timestamp_ms" }),
  /**
   * Set by host-only restore-prep (ADR-0012) when the restored local password can't be trusted;
   * sign-in is refused until the password is reset. Not a Better Auth field, so it never leaves the
   * server through auth responses.
   */
  passwordResetRequiredAt: integer("password_reset_required_at", { mode: "timestamp_ms" }),
  createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
});

export const session = sqliteTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (table) => [index("session_user_id_idx").on(table.userId)],
);

export const account = sqliteTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: integer("access_token_expires_at", { mode: "timestamp_ms" }),
    refreshTokenExpiresAt: integer("refresh_token_expires_at", { mode: "timestamp_ms" }),
    scope: text("scope"),
    password: text("password"),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("account_user_id_idx").on(table.userId),
    uniqueIndex("account_provider_account_uidx").on(table.providerId, table.accountId),
  ],
);

export const verification = sqliteTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    updatedAt: integer("updated_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [index("verification_identifier_idx").on(table.identifier)],
);

export const invitation = sqliteTable(
  "invitation",
  {
    id: text("id").primaryKey(),
    email: text("email").notNull(),
    tokenHash: text("token_hash").notNull().unique(),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    redeemedAt: integer("redeemed_at", { mode: "timestamp_ms" }),
    redeemedByUserId: text("redeemed_by_user_id").references(() => user.id, {
      onDelete: "set null",
    }),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
  },
  (table) => [
    index("invitation_email_idx").on(table.email),
    index("invitation_expires_at_idx").on(table.expiresAt),
  ],
);

// Public API personal access tokens (M8). Only a SHA-256 verifier of the
// high-entropy secret is stored; `scopes` is a canonical JSON array of ApiScope.
export const personalAccessToken = sqliteTable(
  "personal_access_token",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    label: text("label").notNull(),
    scopes: text("scopes").notNull(),
    secretHash: text("secret_hash").notNull().unique(),
    createdAt: integer("created_at", { mode: "timestamp_ms" }).notNull(),
    expiresAt: integer("expires_at", { mode: "timestamp_ms" }).notNull(),
    lastUsedAt: integer("last_used_at", { mode: "timestamp_ms" }),
    revokedAt: integer("revoked_at", { mode: "timestamp_ms" }),
  },
  (table) => [index("personal_access_token_user_id_idx").on(table.userId)],
);

// Public API `Idempotency-Key` records (M8): one per (PAT, operation, key) for 24 hours.
// A `pending` row reserves the operation ID and entity IDs a create will use, so a retry
// after a crash replays through command receipts; a `completed` row holds the recorded
// response. Only a SHA-256 of the client's key and of its request is stored.
export const apiIdempotencyKeys = sqliteTable(
  "api_idempotency_keys",
  {
    tokenId: text("token_id")
      .notNull()
      .references(() => personalAccessToken.id, { onDelete: "cascade" }),
    operation: text("operation").notNull(),
    keyHash: text("key_hash").notNull(),
    requestHash: text("request_hash").notNull(),
    state: text("state").notNull(),
    operationId: text("operation_id").notNull(),
    reservedIdsJson: text("reserved_ids_json").notNull(),
    leaseExpiresAt: integer("lease_expires_at"),
    responseStatus: integer("response_status"),
    responseHeadersJson: text("response_headers_json"),
    responseBody: text("response_body"),
    createdAt: integer("created_at").notNull(),
    expiresAt: integer("expires_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.tokenId, table.operation, table.keyHash] }),
    index("api_idempotency_keys_expires_at_idx").on(table.expiresAt),
    check("api_idempotency_keys_state", sql`${table.state} IN ('pending', 'completed')`),
  ],
);

// ============================================================================
// Core Collection-scoped Domain Tables (M2, ADR-0003..0006, ADR-0009, ADR-0014)
// ============================================================================

export const collections = sqliteTable(
  "collections",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .unique()
      .references(() => user.id, { onDelete: "cascade" }),
    timezone: text("timezone").notNull().default("UTC"),
    /** Follow the device's time zone on app open or return, outside study sessions (ADR-0015). */
    timezoneAutomatic: integer("timezone_automatic", { mode: "boolean" }).notNull().default(true),
    /** Seeded on the default time zone. Until the User saves one, no Review can be recorded. */
    timezoneAwaitingChoice: integer("timezone_awaiting_choice", { mode: "boolean" })
      .notNull()
      .default(false),
    dayRolloverHour: integer("day_rollover_hour").notNull().default(4),
    trashRetentionDays: integer("trash_retention_days").notNull().default(30),
    unusedMediaCleanupEnabled: integer("unused_media_cleanup_enabled", { mode: "boolean" })
      .notNull()
      .default(true),
    unusedMediaCleanupHour: integer("unused_media_cleanup_hour").notNull().default(0),
    unusedMediaGraceHours: integer("unused_media_grace_hours").notNull().default(24),
    deletedBuiltinKindsJson: text("deleted_builtin_kinds_json").notNull().default("[]"),
    uiPreferencesJson: text("ui_preferences_json").notNull().default("{}"),
    revision: integer("revision").notNull().default(0),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    check(
      "collections_day_rollover_hour_range",
      sql`${table.dayRolloverHour} >= 0 AND ${table.dayRolloverHour} <= 23`,
    ),
    check("collections_revision_non_negative", sql`${table.revision} >= 0`),
  ],
);

export const instanceSyncHistory = sqliteTable(
  "instance_sync_history",
  {
    id: integer("id").primaryKey(),
    marker: text("marker").notNull(),
  },
  (table) => [check("instance_sync_history_singleton", sql`${table.id} = 1`)],
);

// Only Collections that have been replaced need a non-default generation.
export const collectionSyncGenerations = sqliteTable("collection_sync_generations", {
  collectionId: text("collection_id")
    .primaryKey()
    .references(() => collections.id, { onDelete: "cascade" }),
  generation: text("generation").notNull(),
});

export const deckPresets = sqliteTable(
  "deck_presets",
  {
    id: text("id").primaryKey(),
    collectionId: text("collection_id")
      .notNull()
      .references(() => collections.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    isDefault: integer("is_default", { mode: "boolean" }).notNull().default(false),
    configJson: text("config_json").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    unique("deck_presets_collection_id_id_uniq").on(table.collectionId, table.id),
    index("deck_presets_collection_idx").on(table.collectionId),
    uniqueIndex("deck_presets_one_default_per_collection_uidx")
      .on(table.collectionId)
      .where(sql`${table.isDefault} = 1`),
  ],
);

export const decks = sqliteTable(
  "decks",
  {
    id: text("id").primaryKey(),
    collectionId: text("collection_id")
      .notNull()
      .references(() => collections.id, { onDelete: "cascade" }),
    parentDeckId: text("parent_deck_id"),
    name: text("name").notNull(),
    presetId: text("preset_id").notNull(),
    isDefault: integer("is_default", { mode: "boolean" }).notNull().default(false),
    overridesJson: text("overrides_json").notNull().default("{}"),
    trashedAt: integer("trashed_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    unique("decks_collection_id_id_uniq").on(table.collectionId, table.id),
    foreignKey({
      name: "decks_same_collection_preset_fk",
      columns: [table.collectionId, table.presetId],
      foreignColumns: [deckPresets.collectionId, deckPresets.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "decks_same_collection_parent_fk",
      columns: [table.collectionId, table.parentDeckId],
      foreignColumns: [table.collectionId, table.id],
    }).onDelete("restrict"),
    check(
      "decks_no_self_parent",
      sql`${table.parentDeckId} IS NULL OR ${table.parentDeckId} <> ${table.id}`,
    ),
    index("decks_collection_parent_idx").on(table.collectionId, table.parentDeckId),
    uniqueIndex("decks_one_default_per_collection_uidx")
      .on(table.collectionId)
      .where(sql`${table.isDefault} = 1`),
  ],
);

export const filteredDecks = sqliteTable(
  "filtered_decks",
  {
    id: text("id").primaryKey(),
    collectionId: text("collection_id")
      .notNull()
      .references(() => collections.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    filtersJson: text("filters_json").notNull(),
    reschedule: integer("reschedule", { mode: "boolean" }).notNull().default(true),
    cramDelaysJson: text("cram_delays_json").notNull(),
    lastBuiltAt: integer("last_built_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    unique("filtered_decks_collection_id_id_uniq").on(table.collectionId, table.id),
    index("filtered_decks_collection_idx").on(table.collectionId),
  ],
);

export const noteTypes = sqliteTable(
  "note_types",
  {
    id: text("id").primaryKey(),
    collectionId: text("collection_id")
      .notNull()
      .references(() => collections.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: text("kind", {
      enum: ["standard", "cloze", "image_occlusion", "programmable"],
    }).notNull(),
    builtInKind: text("built_in_kind", {
      enum: [
        "basic",
        "basic_reversed",
        "basic_optional_reversed",
        "basic_type_in",
        "cloze",
        "image_occlusion",
      ],
    }),
    css: text("css").notNull().default(""),
    fieldsJson: text("fields_json").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    unique("note_types_collection_id_id_uniq").on(table.collectionId, table.id),
    index("note_types_collection_idx").on(table.collectionId),
    uniqueIndex("note_types_builtin_per_collection_uidx")
      .on(table.collectionId, table.builtInKind)
      .where(sql`${table.builtInKind} IS NOT NULL`),
  ],
);

export const cardTemplates = sqliteTable(
  "card_templates",
  {
    id: text("id").primaryKey(),
    collectionId: text("collection_id")
      .notNull()
      .references(() => collections.id, { onDelete: "cascade" }),
    noteTypeId: text("note_type_id").notNull(),
    name: text("name").notNull(),
    ordinal: integer("ordinal").notNull(),
    frontTemplate: text("front_template").notNull(),
    backTemplate: text("back_template").notNull(),
    deckOverrideId: text("deck_override_id"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    foreignKey({
      name: "card_templates_same_collection_note_type_fk",
      columns: [table.collectionId, table.noteTypeId],
      foreignColumns: [noteTypes.collectionId, noteTypes.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "card_templates_same_collection_deck_override_fk",
      columns: [table.collectionId, table.deckOverrideId],
      foreignColumns: [decks.collectionId, decks.id],
    }).onDelete("restrict"),
    uniqueIndex("card_templates_note_type_ordinal_uidx").on(table.noteTypeId, table.ordinal),
    index("card_templates_collection_note_type_idx").on(table.collectionId, table.noteTypeId),
  ],
);

export const notes = sqliteTable(
  "notes",
  {
    id: text("id").primaryKey(),
    collectionId: text("collection_id")
      .notNull()
      .references(() => collections.id, { onDelete: "cascade" }),
    noteTypeId: text("note_type_id").notNull(),
    fieldsJson: text("fields_json").notNull(),
    sortFieldNormalized: text("sort_field_normalized").notNull().default(""),
    trashedAt: integer("trashed_at"),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    unique("notes_collection_id_id_uniq").on(table.collectionId, table.id),
    foreignKey({
      name: "notes_same_collection_note_type_fk",
      columns: [table.collectionId, table.noteTypeId],
      foreignColumns: [noteTypes.collectionId, noteTypes.id],
    }).onDelete("restrict"),
    index("notes_duplicate_lookup_idx").on(
      table.collectionId,
      table.noteTypeId,
      table.sortFieldNormalized,
    ),
    index("notes_collection_trashed_idx").on(table.collectionId, table.trashedAt),
    // Public API Note list order: `(createdAt, id)` keyset pages over active Notes.
    index("notes_active_collection_created_idx")
      .on(table.collectionId, table.createdAt, table.id)
      .where(sql`${table.trashedAt} IS NULL`),
  ],
);

export const tags = sqliteTable(
  "tags",
  {
    id: text("id").primaryKey(),
    collectionId: text("collection_id")
      .notNull()
      .references(() => collections.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    nameNormalized: text("name_normalized").notNull(),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    unique("tags_collection_id_id_uniq").on(table.collectionId, table.id),
    uniqueIndex("tags_collection_name_normalized_uidx").on(
      table.collectionId,
      table.nameNormalized,
    ),
  ],
);

export const noteTags = sqliteTable(
  "note_tags",
  {
    collectionId: text("collection_id")
      .notNull()
      .references(() => collections.id, { onDelete: "cascade" }),
    noteId: text("note_id").notNull(),
    tagId: text("tag_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.noteId, table.tagId] }),
    foreignKey({
      name: "note_tags_same_collection_note_fk",
      columns: [table.collectionId, table.noteId],
      foreignColumns: [notes.collectionId, notes.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "note_tags_same_collection_tag_fk",
      columns: [table.collectionId, table.tagId],
      foreignColumns: [tags.collectionId, tags.id],
    }).onDelete("cascade"),
    index("note_tags_collection_tag_idx").on(table.collectionId, table.tagId),
  ],
);

export const cards = sqliteTable(
  "cards",
  {
    id: text("id").primaryKey(),
    collectionId: text("collection_id")
      .notNull()
      .references(() => collections.id, { onDelete: "cascade" }),
    noteId: text("note_id").notNull(),
    generationKey: text("generation_key").notNull(),
    deckId: text("deck_id").notNull(),
    state: text("state", { enum: ["new", "learning", "review", "relearning"] })
      .notNull()
      .default("new"),
    dueAt: integer("due_at"),
    dueDay: text("due_day"),
    newPosition: integer("new_position").notNull().default(0),
    stepIndex: integer("step_index"),
    stability: real("stability"),
    difficulty: real("difficulty"),
    reps: integer("reps").notNull().default(0),
    lapses: integer("lapses").notNull().default(0),
    scheduledDays: real("scheduled_days"),
    lastReviewAt: integer("last_review_at"),
    lastReviewStudyDay: text("last_review_study_day"),
    suspended: integer("suspended", { mode: "boolean" }).notNull().default(false),
    buriedUntilDay: text("buried_until_day"),
    buryKind: text("bury_kind", { enum: ["manual", "sibling"] }),
    filteredDeckId: text("filtered_deck_id"),
    filteredOrder: integer("filtered_order"),
    filteredCramDueAt: integer("filtered_cram_due_at"),
    trashedAt: integer("trashed_at"),
    trashReason: text("trash_reason", { enum: ["manual", "note", "deck", "orphan"] }),
    createdAt: integer("created_at").notNull(),
    updatedAt: integer("updated_at").notNull(),
  },
  (table) => [
    unique("cards_collection_id_id_uniq").on(table.collectionId, table.id),
    uniqueIndex("cards_note_generation_key_uidx").on(table.noteId, table.generationKey),
    foreignKey({
      name: "cards_same_collection_note_fk",
      columns: [table.collectionId, table.noteId],
      foreignColumns: [notes.collectionId, notes.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "cards_same_collection_deck_fk",
      columns: [table.collectionId, table.deckId],
      foreignColumns: [decks.collectionId, decks.id],
    }).onDelete("restrict"),
    check("cards_reps_non_negative", sql`${table.reps} >= 0`),
    check("cards_lapses_non_negative", sql`${table.lapses} >= 0`),
    check(
      "cards_bury_consistency",
      sql`(${table.buriedUntilDay} IS NULL AND ${table.buryKind} IS NULL) OR (${table.buriedUntilDay} IS NOT NULL AND ${table.buryKind} IS NOT NULL)`,
    ),
    index("cards_collection_note_idx").on(table.collectionId, table.noteId),
    // ADR-0014 partial indexes
    // `(created_at, id)` also serves `/api/v1/cards?homeDeck=` keyset pages without a sort.
    index("cards_active_collection_deck_idx")
      .on(table.collectionId, table.deckId, table.createdAt, table.id)
      .where(sql`${table.trashedAt} IS NULL`),
    index("cards_active_collection_due_day_idx")
      .on(table.collectionId, table.dueDay)
      .where(sql`${table.trashedAt} IS NULL AND ${table.suspended} = 0`),
    index("cards_trashed_collection_idx")
      .on(table.collectionId, table.trashedAt)
      .where(sql`${table.trashedAt} IS NOT NULL`),
    index("cards_active_collection_filtered_deck_idx")
      .on(table.collectionId, table.filteredDeckId, table.filteredOrder)
      .where(sql`${table.filteredDeckId} IS NOT NULL AND ${table.trashedAt} IS NULL`),
    // `/api/v1/cards` keyset pages: `(created_at, id)` order without sorting every Card.
    index("cards_active_collection_created_idx")
      .on(table.collectionId, table.createdAt, table.id)
      .where(sql`${table.trashedAt} IS NULL`),
  ],
);

export const attempts = sqliteTable(
  "attempts",
  {
    id: text("id").primaryKey(),
    collectionId: text("collection_id")
      .notNull()
      .references(() => collections.id, { onDelete: "cascade" }),
    cardId: text("card_id"),
    seed: text("seed").notNull(),
    submittedAnswer: text("submitted_answer").notNull(),
    gradingResultJson: text("grading_result_json").notNull(),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    unique("attempts_collection_id_id_uniq").on(table.collectionId, table.id),
    foreignKey({
      name: "attempts_same_collection_card_fk",
      columns: [table.collectionId, table.cardId],
      foreignColumns: [cards.collectionId, cards.id],
    }).onDelete("restrict"),
    index("attempts_collection_card_idx").on(table.collectionId, table.cardId),
  ],
);

export const reviews = sqliteTable(
  "reviews",
  {
    id: text("id").primaryKey(),
    collectionId: text("collection_id")
      .notNull()
      .references(() => collections.id, { onDelete: "cascade" }),
    cardId: text("card_id"),
    attemptId: text("attempt_id"),
    detachedCardId: text("detached_card_id"),
    detachedNoteId: text("detached_note_id"),
    detachedImportCardKey: text("detached_import_card_key"),
    reviewedAt: integer("reviewed_at").notNull(),
    studyDay: text("study_day").notNull(),
    kind: text("kind", {
      enum: ["learn", "review", "relearn", "cram", "manual", "rescheduled"],
    }).notNull(),
    rating: integer("rating"),
    durationMs: integer("duration_ms").notNull(),
    cardStateBefore: text("card_state_before", {
      enum: ["new", "learning", "review", "relearning"],
    }),
    scheduledDaysBefore: real("scheduled_days_before"),
    elapsedDays: real("elapsed_days"),
    undoneAt: integer("undone_at"),
    stateBeforeJson: text("state_before_json"),
    nativeTransition: text("native_transition_json", {
      mode: "json",
    }).$type<NativeReviewTransition>(),
  },
  (table) => [
    unique("reviews_collection_id_id_uniq").on(table.collectionId, table.id),
    foreignKey({
      name: "reviews_same_collection_card_fk",
      columns: [table.collectionId, table.cardId],
      foreignColumns: [cards.collectionId, cards.id],
    }).onDelete("restrict"),
    foreignKey({
      name: "reviews_same_collection_attempt_fk",
      columns: [table.collectionId, table.attemptId],
      foreignColumns: [attempts.collectionId, attempts.id],
    }).onDelete("restrict"),
    check("reviews_rating_range", sql`${table.rating} IS NULL OR ${table.rating} IN (1, 2, 3, 4)`),
    check("reviews_duration_non_negative", sql`${table.durationMs} >= 0`),
    // ADR-0014 partial indexes
    index("reviews_active_collection_study_day_idx")
      .on(table.collectionId, table.studyDay)
      .where(sql`${table.undoneAt} IS NULL`),
    index("reviews_active_collection_card_study_day_idx")
      .on(table.collectionId, table.cardId, table.studyDay)
      .where(sql`${table.undoneAt} IS NULL AND ${table.cardId} IS NOT NULL`),
  ],
);

export const commandReceipts = sqliteTable(
  "command_receipts",
  {
    collectionId: text("collection_id")
      .notNull()
      .references(() => collections.id, { onDelete: "cascade" }),
    operationId: text("operation_id").notNull(),
    commandType: text("command_type").notNull(),
    commandSchemaVersion: integer("command_schema_version").notNull().default(1),
    baseRevision: integer("base_revision"),
    resultingRevision: integer("resulting_revision").notNull(),
    payloadHash: text("payload_hash").notNull(),
    resultJson: text("result_json").notNull(),
    replicaChangesJson: text("replica_changes_json"),
    appliedAt: integer("applied_at").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.collectionId, table.operationId] }),
    uniqueIndex("command_receipts_collection_revision_uidx").on(
      table.collectionId,
      table.resultingRevision,
    ),
    check("command_receipts_resulting_revision_positive", sql`${table.resultingRevision} >= 1`),
  ],
);

export const mediaAssets = sqliteTable(
  "media_assets",
  {
    id: text("id").primaryKey(),
    collectionId: text("collection_id")
      .notNull()
      .references(() => collections.id, { onDelete: "cascade" }),
    originalFilename: text("original_filename").notNull(),
    mimeType: text("mime_type").notNull(),
    byteSize: integer("byte_size").notNull(),
    sha256: text("sha256").notNull(),
    isStaticTemplateAsset: integer("is_static_template_asset", { mode: "boolean" })
      .notNull()
      .default(false),
    createdAt: integer("created_at").notNull(),
  },
  (table) => [
    unique("media_assets_collection_id_id_uniq").on(table.collectionId, table.id),
    check("media_assets_byte_size_positive", sql`${table.byteSize} > 0`),
    index("media_assets_collection_created_idx").on(table.collectionId, table.createdAt),
    index("media_assets_collection_sha256_idx").on(table.collectionId, table.sha256),
  ],
);

export const userRelations = relations(user, ({ many, one }) => ({
  sessions: many(session),
  accounts: many(account),
  collection: one(collections, {
    fields: [user.id],
    references: [collections.userId],
  }),
}));

export const sessionRelations = relations(session, ({ one }) => ({
  user: one(user, {
    fields: [session.userId],
    references: [user.id],
  }),
}));

export const accountRelations = relations(account, ({ one }) => ({
  user: one(user, {
    fields: [account.userId],
    references: [user.id],
  }),
}));

export const ankiImportSessions = sqliteTable(
  "anki_import_sessions",
  {
    collectionId: text("collection_id")
      .notNull()
      .references(() => collections.id, { onDelete: "cascade" }),
    id: text("id").notNull(),
    revision: integer("revision").notNull(),
    studyDay: text("study_day").notNull(),
    expiresAt: integer("expires_at").notNull(),
    planJson: text("plan_json").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.collectionId, table.id] }),
    index("anki_import_sessions_expiry_idx").on(table.expiresAt),
  ],
);

export const ankiNoteProvenance = sqliteTable(
  "anki_note_provenance",
  {
    collectionId: text("collection_id").notNull(),
    guid: text("guid").notNull(),
    noteId: text("note_id").notNull(),
    fieldHashesJson: text("field_hashes_json").notNull(),
    observedCardGenerationKeysJson: text("observed_card_generation_keys_json")
      .notNull()
      .default("[]"),
    cardGenerationObservationsComplete: integer("card_generation_observations_complete", {
      mode: "boolean",
    })
      .notNull()
      .default(false),
  },
  (table) => [
    primaryKey({ columns: [table.collectionId, table.guid] }),
    unique("anki_note_provenance_target_uniq").on(table.collectionId, table.noteId),
    foreignKey({
      columns: [table.collectionId, table.noteId],
      foreignColumns: [notes.collectionId, notes.id],
    }).onDelete("cascade"),
  ],
);

export const ankiCardProvenance = sqliteTable(
  "anki_card_provenance",
  {
    collectionId: text("collection_id").notNull(),
    guid: text("guid").notNull(),
    generationKey: text("generation_key").notNull(),
    cardId: text("card_id").notNull(),
    sourceCardId: text("source_card_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.collectionId, table.guid, table.generationKey] }),
    unique("anki_card_provenance_target_uniq").on(table.collectionId, table.cardId),
    foreignKey({
      columns: [table.collectionId, table.guid],
      foreignColumns: [ankiNoteProvenance.collectionId, ankiNoteProvenance.guid],
    }).onDelete("cascade"),
    foreignKey({
      columns: [table.collectionId, table.cardId],
      foreignColumns: [cards.collectionId, cards.id],
    }).onDelete("cascade"),
  ],
);

export const ankiImportBaselines = sqliteTable(
  "anki_import_baselines",
  {
    collectionId: text("collection_id").notNull(),
    cardId: text("card_id").notNull(),
    schedulingHash: text("scheduling_hash").notNull(),
    reviewHistoryHash: text("review_history_hash").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.collectionId, table.cardId] }),
    foreignKey({
      columns: [table.collectionId, table.cardId],
      foreignColumns: [ankiCardProvenance.collectionId, ankiCardProvenance.cardId],
    }).onDelete("cascade"),
  ],
);

export const ankiNoteTypeProvenance = sqliteTable(
  "anki_note_type_provenance",
  {
    collectionId: text("collection_id").notNull(),
    noteTypeId: text("note_type_id").notNull(),
    sourceKey: text("source_key").notNull(),
    schemaJson: text("schema_json").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.collectionId, table.noteTypeId] }),
    index("anki_note_type_provenance_source_idx").on(table.collectionId, table.sourceKey),
    foreignKey({
      columns: [table.collectionId, table.noteTypeId],
      foreignColumns: [noteTypes.collectionId, noteTypes.id],
    }).onDelete("cascade"),
  ],
);

export const ankiDeckProvenance = sqliteTable(
  "anki_deck_provenance",
  {
    collectionId: text("collection_id").notNull(),
    sourceKey: text("source_key").notNull(),
    deckId: text("deck_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.collectionId, table.sourceKey] }),
    index("anki_deck_provenance_target_idx").on(table.collectionId, table.deckId),
    foreignKey({
      columns: [table.collectionId, table.deckId],
      foreignColumns: [decks.collectionId, decks.id],
    }).onDelete("cascade"),
  ],
);

export const ankiPresetProvenance = sqliteTable(
  "anki_preset_provenance",
  {
    collectionId: text("collection_id").notNull(),
    sourceKey: text("source_key").notNull(),
    presetId: text("preset_id").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.collectionId, table.sourceKey] }),
    index("anki_preset_provenance_target_idx").on(table.collectionId, table.presetId),
    foreignKey({
      columns: [table.collectionId, table.presetId],
      foreignColumns: [deckPresets.collectionId, deckPresets.id],
    }).onDelete("cascade"),
  ],
);

export const ankiReviewProvenance = sqliteTable(
  "anki_review_provenance",
  {
    collectionId: text("collection_id").notNull(),
    sourceKey: text("source_key").notNull(),
    reviewId: text("review_id").notNull(),
    eventHash: text("event_hash"),
    eventEvidence: text("event_evidence_json", { mode: "json" }).$type<AnkiSourceReviewEvidence>(),
  },
  (table) => [
    primaryKey({ columns: [table.collectionId, table.sourceKey] }),
    index("anki_review_provenance_target_idx").on(table.collectionId, table.reviewId),
    foreignKey({
      columns: [table.collectionId, table.reviewId],
      foreignColumns: [reviews.collectionId, reviews.id],
    }).onDelete("cascade"),
  ],
);

export const schema = {
  instanceMetadata,
  instanceSyncHistory,
  collectionSyncGenerations,
  user,
  session,
  account,
  verification,
  invitation,
  personalAccessToken,
  apiIdempotencyKeys,
  collections,
  deckPresets,
  decks,
  filteredDecks,
  noteTypes,
  cardTemplates,
  notes,
  tags,
  noteTags,
  cards,
  attempts,
  reviews,
  commandReceipts,
  mediaAssets,
  ankiImportSessions,
  ankiNoteProvenance,
  ankiCardProvenance,
  ankiImportBaselines,
  ankiNoteTypeProvenance,
  ankiDeckProvenance,
  ankiPresetProvenance,
  ankiReviewProvenance,
  userRelations,
  sessionRelations,
  accountRelations,
};

export type OpenStudySchema = typeof schema;
