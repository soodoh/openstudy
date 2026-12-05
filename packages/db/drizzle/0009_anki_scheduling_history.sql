-- Preserve provenance while rebuilding its parent table inside Drizzle's transaction.
CREATE TEMP TABLE anki_review_provenance_before AS SELECT collection_id, source_key, review_id FROM anki_review_provenance;--> statement-breakpoint
DELETE FROM anki_review_provenance;--> statement-breakpoint
CREATE TABLE `__new_reviews` (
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
	`state_before_json` text,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`collection_id`,`card_id`) REFERENCES `cards`(`collection_id`,`id`) ON UPDATE no action ON DELETE restrict,
	FOREIGN KEY (`collection_id`,`attempt_id`) REFERENCES `attempts`(`collection_id`,`id`) ON UPDATE no action ON DELETE restrict,
	CONSTRAINT "reviews_rating_range" CHECK("rating" IS NULL OR "rating" IN (1, 2, 3, 4)),
	CONSTRAINT "reviews_duration_non_negative" CHECK("duration_ms" >= 0)
);
--> statement-breakpoint
INSERT INTO `__new_reviews`("id", "collection_id", "card_id", "attempt_id", "reviewed_at", "study_day", "kind", "rating", "duration_ms", "card_state_before", "scheduled_days_before", "elapsed_days", "undone_at", "state_before_json") SELECT "id", "collection_id", "card_id", "attempt_id", "reviewed_at", "study_day", "kind", "rating", "duration_ms", "card_state_before", "scheduled_days_before", "elapsed_days", "undone_at", "state_before_json" FROM `reviews`;--> statement-breakpoint
DROP TABLE `reviews`;--> statement-breakpoint
ALTER TABLE `__new_reviews` RENAME TO `reviews`;--> statement-breakpoint
CREATE INDEX `reviews_active_collection_study_day_idx` ON `reviews` (`collection_id`,`study_day`) WHERE "reviews"."undone_at" IS NULL;--> statement-breakpoint
CREATE INDEX `reviews_active_collection_card_study_day_idx` ON `reviews` (`collection_id`,`card_id`,`study_day`) WHERE "reviews"."undone_at" IS NULL AND "reviews"."card_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `reviews_collection_id_id_uniq` ON `reviews` (`collection_id`,`id`);--> statement-breakpoint
ALTER TABLE `anki_review_provenance` ADD `event_hash` text;--> statement-breakpoint
INSERT INTO anki_review_provenance (collection_id, source_key, review_id) SELECT collection_id, source_key, review_id FROM anki_review_provenance_before;--> statement-breakpoint
DROP TABLE anki_review_provenance_before;--> statement-breakpoint
-- Older imports assigned fresh Scheduling State, not a verified source baseline.
DELETE FROM anki_import_baselines;