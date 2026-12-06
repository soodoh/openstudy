CREATE TABLE `collection_sync_generations` (
	`collection_id` text PRIMARY KEY NOT NULL,
	`generation` text NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `collections`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `instance_sync_history` (
	`id` integer PRIMARY KEY NOT NULL,
	`marker` text NOT NULL,
	CONSTRAINT "instance_sync_history_singleton" CHECK("instance_sync_history"."id" = 1)
);
--> statement-breakpoint
INSERT INTO `instance_sync_history` (`id`, `marker`) VALUES (1, lower(hex(randomblob(16))));
