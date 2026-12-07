DROP INDEX `cards_active_collection_deck_idx`;--> statement-breakpoint
CREATE INDEX `cards_active_collection_created_idx` ON `cards` (`collection_id`,`created_at`,`id`) WHERE "cards"."trashed_at" IS NULL;--> statement-breakpoint
CREATE INDEX `cards_active_collection_deck_idx` ON `cards` (`collection_id`,`deck_id`,`created_at`,`id`) WHERE "cards"."trashed_at" IS NULL;