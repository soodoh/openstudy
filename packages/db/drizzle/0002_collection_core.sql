CREATE TABLE `attempts` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`card_id` text,
	`seed` text NOT NULL,
	`submitted_answer` text NOT NULL,
	`grading_result_json` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`collection_id`,`card_id`) REFERENCES `cards`(`collection_id`,`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX `attempts_collection_card_idx` ON `attempts` (`collection_id`,`card_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `attempts_collection_id_id_uniq` ON `attempts` (`collection_id`,`id`);--> statement-breakpoint
CREATE TABLE `card_templates` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`note_type_id` text NOT NULL,
	`name` text NOT NULL,
	`ordinal` integer NOT NULL,
	`front_template` text NOT NULL,
	`back_template` text NOT NULL,
	`deck_override_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`collection_id`,`note_type_id`) REFERENCES `note_types`(`collection_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`collection_id`,`deck_override_id`) REFERENCES `decks`(`collection_id`,`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE UNIQUE INDEX `card_templates_note_type_ordinal_uidx` ON `card_templates` (`note_type_id`,`ordinal`);--> statement-breakpoint
CREATE INDEX `card_templates_collection_note_type_idx` ON `card_templates` (`collection_id`,`note_type_id`);--> statement-breakpoint
CREATE TABLE `cards` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`note_id` text NOT NULL,
	`generation_key` text NOT NULL,
	`deck_id` text NOT NULL,
	`state` text DEFAULT 'new' NOT NULL,
	`due_at` integer,
	`due_day` text,
	`new_position` integer DEFAULT 0 NOT NULL,
	`step_index` integer,
	`stability` real,
	`difficulty` real,
	`reps` integer DEFAULT 0 NOT NULL,
	`lapses` integer DEFAULT 0 NOT NULL,
	`scheduled_days` real,
	`last_review_at` integer,
	`last_review_study_day` text,
	`suspended` integer DEFAULT false NOT NULL,
	`buried_until_day` text,
	`bury_kind` text,
	`filtered_deck_id` text,
	`filtered_order` integer,
	`filtered_cram_due_at` integer,
	`trashed_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`collection_id`,`note_id`) REFERENCES `notes`(`collection_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`collection_id`,`deck_id`) REFERENCES `decks`(`collection_id`,`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "cards_reps_non_negative" CHECK("cards"."reps" >= 0),
	CONSTRAINT "cards_lapses_non_negative" CHECK("cards"."lapses" >= 0),
	CONSTRAINT "cards_bury_consistency" CHECK(("cards"."buried_until_day" IS NULL AND "cards"."bury_kind" IS NULL) OR ("cards"."buried_until_day" IS NOT NULL AND "cards"."bury_kind" IS NOT NULL))
);
--> statement-breakpoint
CREATE UNIQUE INDEX `cards_note_generation_key_uidx` ON `cards` (`note_id`,`generation_key`);--> statement-breakpoint
CREATE INDEX `cards_collection_note_idx` ON `cards` (`collection_id`,`note_id`);--> statement-breakpoint
CREATE INDEX `cards_active_collection_deck_idx` ON `cards` (`collection_id`,`deck_id`) WHERE "cards"."trashed_at" IS NULL;--> statement-breakpoint
CREATE INDEX `cards_active_collection_due_day_idx` ON `cards` (`collection_id`,`due_day`) WHERE "cards"."trashed_at" IS NULL AND "cards"."suspended" = 0;--> statement-breakpoint
CREATE UNIQUE INDEX `cards_collection_id_id_uniq` ON `cards` (`collection_id`,`id`);--> statement-breakpoint
CREATE TABLE `collections` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`timezone` text DEFAULT 'UTC' NOT NULL,
	`day_rollover_hour` integer DEFAULT 4 NOT NULL,
	`revision` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "collections_day_rollover_hour_range" CHECK("collections"."day_rollover_hour" >= 0 AND "collections"."day_rollover_hour" <= 23),
	CONSTRAINT "collections_revision_non_negative" CHECK("collections"."revision" >= 0)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `collections_user_id_unique` ON `collections` (`user_id`);--> statement-breakpoint
CREATE TABLE `command_receipts` (
	`collection_id` text NOT NULL,
	`operation_id` text NOT NULL,
	`command_type` text NOT NULL,
	`command_schema_version` integer DEFAULT 1 NOT NULL,
	`base_revision` integer,
	`resulting_revision` integer NOT NULL,
	`payload_hash` text NOT NULL,
	`result_json` text NOT NULL,
	`applied_at` integer NOT NULL,
	PRIMARY KEY(`collection_id`, `operation_id`),
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "command_receipts_resulting_revision_positive" CHECK("command_receipts"."resulting_revision" >= 1)
);
--> statement-breakpoint
CREATE UNIQUE INDEX `command_receipts_collection_revision_uidx` ON `command_receipts` (`collection_id`,`resulting_revision`);--> statement-breakpoint
CREATE TABLE `deck_presets` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`name` text NOT NULL,
	`is_default` integer DEFAULT false NOT NULL,
	`config_json` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `deck_presets_collection_idx` ON `deck_presets` (`collection_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `deck_presets_one_default_per_collection_uidx` ON `deck_presets` (`collection_id`) WHERE "deck_presets"."is_default" = 1;--> statement-breakpoint
CREATE UNIQUE INDEX `deck_presets_collection_id_id_uniq` ON `deck_presets` (`collection_id`,`id`);--> statement-breakpoint
CREATE TABLE `decks` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`parent_deck_id` text,
	`name` text NOT NULL,
	`preset_id` text NOT NULL,
	`is_default` integer DEFAULT false NOT NULL,
	`overrides_json` text DEFAULT '{}' NOT NULL,
	`trashed_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`collection_id`,`preset_id`) REFERENCES `deck_presets`(`collection_id`,`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`collection_id`,`parent_deck_id`) REFERENCES `decks`(`collection_id`,`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "decks_no_self_parent" CHECK("decks"."parent_deck_id" IS NULL OR "decks"."parent_deck_id" <> "decks"."id")
);
--> statement-breakpoint
CREATE INDEX `decks_collection_parent_idx` ON `decks` (`collection_id`,`parent_deck_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `decks_one_default_per_collection_uidx` ON `decks` (`collection_id`) WHERE "decks"."is_default" = 1;--> statement-breakpoint
CREATE UNIQUE INDEX `decks_collection_id_id_uniq` ON `decks` (`collection_id`,`id`);--> statement-breakpoint
CREATE TABLE `note_tags` (
	`collection_id` text NOT NULL,
	`note_id` text NOT NULL,
	`tag_id` text NOT NULL,
	PRIMARY KEY(`note_id`, `tag_id`),
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`collection_id`,`note_id`) REFERENCES `notes`(`collection_id`,`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`collection_id`,`tag_id`) REFERENCES `tags`(`collection_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `note_tags_collection_tag_idx` ON `note_tags` (`collection_id`,`tag_id`);--> statement-breakpoint
CREATE TABLE `note_types` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`name` text NOT NULL,
	`kind` text NOT NULL,
	`built_in_kind` text,
	`css` text DEFAULT '' NOT NULL,
	`fields_json` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `note_types_collection_idx` ON `note_types` (`collection_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `note_types_builtin_per_collection_uidx` ON `note_types` (`collection_id`,`built_in_kind`) WHERE "note_types"."built_in_kind" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `note_types_collection_id_id_uniq` ON `note_types` (`collection_id`,`id`);--> statement-breakpoint
CREATE TABLE `notes` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`note_type_id` text NOT NULL,
	`fields_json` text NOT NULL,
	`sort_field_normalized` text DEFAULT '' NOT NULL,
	`trashed_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`collection_id`,`note_type_id`) REFERENCES `note_types`(`collection_id`,`id`) ON UPDATE no action ON DELETE restrict
);
--> statement-breakpoint
CREATE INDEX `notes_duplicate_lookup_idx` ON `notes` (`collection_id`,`note_type_id`,`sort_field_normalized`);--> statement-breakpoint
CREATE INDEX `notes_collection_trashed_idx` ON `notes` (`collection_id`,`trashed_at`);--> statement-breakpoint
CREATE UNIQUE INDEX `notes_collection_id_id_uniq` ON `notes` (`collection_id`,`id`);--> statement-breakpoint
CREATE TABLE `reviews` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`card_id` text,
	`attempt_id` text,
	`reviewed_at` integer NOT NULL,
	`study_day` text NOT NULL,
	`kind` text NOT NULL,
	`rating` integer,
	`duration_ms` integer NOT NULL,
	`card_state_before` text,
	`scheduled_days_before` real,
	`elapsed_days` real,
	`undone_at` integer,
	`state_before_json` text NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`collection_id`,`card_id`) REFERENCES `cards`(`collection_id`,`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`collection_id`,`attempt_id`) REFERENCES `attempts`(`collection_id`,`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "reviews_rating_range" CHECK("reviews"."rating" IS NULL OR "reviews"."rating" IN (1, 2, 3, 4)),
	CONSTRAINT "reviews_duration_non_negative" CHECK("reviews"."duration_ms" >= 0)
);
--> statement-breakpoint
CREATE INDEX `reviews_active_collection_study_day_idx` ON `reviews` (`collection_id`,`study_day`) WHERE "reviews"."undone_at" IS NULL;--> statement-breakpoint
CREATE INDEX `reviews_active_collection_card_study_day_idx` ON `reviews` (`collection_id`,`card_id`,`study_day`) WHERE "reviews"."undone_at" IS NULL AND "reviews"."card_id" IS NOT NULL;--> statement-breakpoint
CREATE TABLE `tags` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`name` text NOT NULL,
	`name_normalized` text NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `tags_collection_name_normalized_uidx` ON `tags` (`collection_id`,`name_normalized`);--> statement-breakpoint
CREATE UNIQUE INDEX `tags_collection_id_id_uniq` ON `tags` (`collection_id`,`id`);