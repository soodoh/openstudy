ALTER TABLE `cards` ADD `trash_reason` text;--> statement-breakpoint
CREATE INDEX `cards_trashed_collection_idx` ON `cards` (`collection_id`,`trashed_at`) WHERE "cards"."trashed_at" IS NOT NULL;--> statement-breakpoint
ALTER TABLE `collections` ADD `trash_retention_days` integer DEFAULT 30 NOT NULL;--> statement-breakpoint
ALTER TABLE `collections` ADD `unused_media_cleanup_enabled` integer DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE `collections` ADD `unused_media_cleanup_hour` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `collections` ADD `unused_media_grace_hours` integer DEFAULT 24 NOT NULL;