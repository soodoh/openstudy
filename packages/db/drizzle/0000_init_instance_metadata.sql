CREATE TABLE `instance_metadata` (
	`id` integer PRIMARY KEY NOT NULL,
	`schema_version` integer NOT NULL,
	`auth_mode` text,
	`oidc_issuer` text,
	`oidc_client_id` text,
	`sync_epoch` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	CONSTRAINT "instance_metadata_singleton" CHECK("instance_metadata"."id" = 1)
);
