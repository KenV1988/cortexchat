CREATE TABLE `access_audit` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text DEFAULT 'local' NOT NULL,
	`at` integer NOT NULL,
	`actor` text NOT NULL,
	`event` text NOT NULL,
	`project_id` text,
	`allowed` integer,
	`reason` text,
	`detail` text DEFAULT '{}' NOT NULL
);
--> statement-breakpoint
CREATE INDEX `access_audit_time_idx` ON `access_audit` (`owner_id`,`at`);--> statement-breakpoint
CREATE TABLE `device_grants` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text DEFAULT 'local' NOT NULL,
	`device_id` text NOT NULL,
	`project_id` text,
	`can_read` integer DEFAULT false NOT NULL,
	`can_write` integer DEFAULT false NOT NULL,
	`memory` integer DEFAULT false NOT NULL,
	`documents` integer DEFAULT false NOT NULL,
	`uploads` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`device_id`) REFERENCES `devices`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `device_grants_device_idx` ON `device_grants` (`device_id`);--> statement-breakpoint
CREATE TABLE `devices` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text DEFAULT 'local' NOT NULL,
	`name` text NOT NULL,
	`signing_key` text,
	`agreement_key` text,
	`credential_id` text,
	`created_at` integer NOT NULL,
	`last_seen_at` integer,
	`expires_at` integer,
	`revoked_at` integer,
	`revoked_reason` text,
	`agent` text DEFAULT '{}' NOT NULL
);
--> statement-breakpoint
CREATE INDEX `devices_owner_idx` ON `devices` (`owner_id`);--> statement-breakpoint
ALTER TABLE `projects` ADD `confidential` integer DEFAULT false NOT NULL;