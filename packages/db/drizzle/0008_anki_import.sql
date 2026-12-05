CREATE TABLE `anki_card_provenance` (
	`collection_id` text NOT NULL,
	`guid` text NOT NULL,
	`generation_key` text NOT NULL,
	`card_id` text NOT NULL,
	`source_card_id` text NOT NULL,
	PRIMARY KEY(`collection_id`, `guid`, `generation_key`),
	FOREIGN KEY (`collection_id`,`guid`) REFERENCES `anki_note_provenance`(`collection_id`,`guid`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`collection_id`,`card_id`) REFERENCES `cards`(`collection_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `anki_card_provenance_target_uniq` ON `anki_card_provenance` (`collection_id`,`card_id`);--> statement-breakpoint
CREATE TABLE `anki_deck_provenance` (
	`collection_id` text NOT NULL,
	`source_key` text NOT NULL,
	`deck_id` text NOT NULL,
	PRIMARY KEY(`collection_id`, `source_key`),
	FOREIGN KEY (`collection_id`,`deck_id`) REFERENCES `decks`(`collection_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `anki_deck_provenance_target_idx` ON `anki_deck_provenance` (`collection_id`,`deck_id`);--> statement-breakpoint
CREATE TABLE `anki_import_baselines` (
	`collection_id` text NOT NULL,
	`card_id` text NOT NULL,
	`scheduling_hash` text NOT NULL,
	`review_history_hash` text NOT NULL,
	PRIMARY KEY(`collection_id`, `card_id`),
	FOREIGN KEY (`collection_id`,`card_id`) REFERENCES `anki_card_provenance`(`collection_id`,`card_id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `anki_import_sessions` (
	`collection_id` text NOT NULL,
	`id` text NOT NULL,
	`revision` integer NOT NULL,
	`study_day` text NOT NULL,
	`expires_at` integer NOT NULL,
	`plan_json` text NOT NULL,
	PRIMARY KEY(`collection_id`, `id`),
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `anki_import_sessions_expiry_idx` ON `anki_import_sessions` (`expires_at`);--> statement-breakpoint
CREATE TABLE `anki_note_provenance` (
	`collection_id` text NOT NULL,
	`guid` text NOT NULL,
	`note_id` text NOT NULL,
	`field_hashes_json` text NOT NULL,
	PRIMARY KEY(`collection_id`, `guid`),
	FOREIGN KEY (`collection_id`,`note_id`) REFERENCES `notes`(`collection_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `anki_note_provenance_target_uniq` ON `anki_note_provenance` (`collection_id`,`note_id`);--> statement-breakpoint
CREATE TABLE `anki_note_type_provenance` (
	`collection_id` text NOT NULL,
	`note_type_id` text NOT NULL,
	`source_key` text NOT NULL,
	`schema_json` text NOT NULL,
	PRIMARY KEY(`collection_id`, `note_type_id`),
	FOREIGN KEY (`collection_id`,`note_type_id`) REFERENCES `note_types`(`collection_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `anki_note_type_provenance_source_idx` ON `anki_note_type_provenance` (`collection_id`,`source_key`);--> statement-breakpoint
CREATE TABLE `anki_preset_provenance` (
	`collection_id` text NOT NULL,
	`source_key` text NOT NULL,
	`preset_id` text NOT NULL,
	PRIMARY KEY(`collection_id`, `source_key`),
	FOREIGN KEY (`collection_id`,`preset_id`) REFERENCES `deck_presets`(`collection_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `anki_preset_provenance_target_idx` ON `anki_preset_provenance` (`collection_id`,`preset_id`);--> statement-breakpoint
CREATE TABLE `anki_review_provenance` (
	`collection_id` text NOT NULL,
	`source_key` text NOT NULL,
	`review_id` text NOT NULL,
	PRIMARY KEY(`collection_id`, `source_key`),
	FOREIGN KEY (`collection_id`,`review_id`) REFERENCES `reviews`(`collection_id`,`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `anki_review_provenance_target_idx` ON `anki_review_provenance` (`collection_id`,`review_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `reviews_collection_id_id_uniq` ON `reviews` (`collection_id`,`id`);