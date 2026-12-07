CREATE TABLE `api_idempotency_keys` (
	`token_id` text NOT NULL,
	`operation` text NOT NULL,
	`key_hash` text NOT NULL,
	`request_hash` text NOT NULL,
	`state` text NOT NULL,
	`operation_id` text NOT NULL,
	`reserved_ids_json` text NOT NULL,
	`lease_expires_at` integer,
	`response_status` integer,
	`response_headers_json` text,
	`response_body` text,
	`created_at` integer NOT NULL,
	`expires_at` integer NOT NULL,
	PRIMARY KEY(`token_id`, `operation`, `key_hash`),
	FOREIGN KEY (`token_id`) REFERENCES `personal_access_token`(`id`) ON UPDATE no action ON DELETE cascade,
	CONSTRAINT "api_idempotency_keys_state" CHECK("api_idempotency_keys"."state" IN ('pending', 'completed'))
);
--> statement-breakpoint
CREATE INDEX `api_idempotency_keys_expires_at_idx` ON `api_idempotency_keys` (`expires_at`);