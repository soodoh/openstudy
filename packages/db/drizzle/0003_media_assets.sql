CREATE TABLE `media_assets` (
	`id` text PRIMARY KEY NOT NULL,
	`collection_id` text NOT NULL,
	`original_filename` text NOT NULL,
	`mime_type` text NOT NULL,
	`byte_size` integer NOT NULL,
	`sha256` text NOT NULL,
	`is_static_template_asset` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "media_assets_byte_size_positive" CHECK("media_assets"."byte_size" > 0)
);
--> statement-breakpoint
CREATE INDEX `media_assets_collection_created_idx` ON `media_assets` (`collection_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `media_assets_collection_sha256_idx` ON `media_assets` (`collection_id`,`sha256`);--> statement-breakpoint
CREATE UNIQUE INDEX `media_assets_collection_id_id_uniq` ON `media_assets` (`collection_id`,`id`);