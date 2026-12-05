CREATE TABLE `filtered_decks` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`name` text NOT NULL,
	`filters_json` text NOT NULL,
	`reschedule` integer DEFAULT true NOT NULL,
	`cram_delays_json` text NOT NULL,
	`last_built_at` integer,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `filtered_decks_collection_idx` ON `filtered_decks` (`collection_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `filtered_decks_collection_id_id_uniq` ON `filtered_decks` (`collection_id`,`id`);--> statement-breakpoint
CREATE INDEX `cards_active_collection_filtered_deck_idx` ON `cards` (`collection_id`,`filtered_deck_id`,`filtered_order`) WHERE "cards"."filtered_deck_id" IS NOT NULL AND "cards"."trashed_at" IS NULL;