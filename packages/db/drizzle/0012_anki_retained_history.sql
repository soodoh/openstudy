-- Surviving legacy bindings cannot prove whether an unobserved Sibling was purged.
ALTER TABLE `anki_note_provenance` ADD `card_generation_observations_complete` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `reviews` ADD `detached_card_id` text;--> statement-breakpoint
ALTER TABLE `reviews` ADD `detached_note_id` text;
