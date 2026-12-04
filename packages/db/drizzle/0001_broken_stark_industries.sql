CREATE TABLE `conversation_summaries` (
	`id` text PRIMARY KEY NOT NULL,
	`conversation_id` text NOT NULL,
	`level` integer NOT NULL,
	`seq` integer NOT NULL,
	`content` text NOT NULL,
	`first_message_id` text NOT NULL,
	`last_message_id` text NOT NULL,
	`last_message_created_at` integer NOT NULL,
	`message_count` integer NOT NULL,
	`part_index` integer,
	`part_count` integer,
	`parent_id` text,
	`model` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `conversation_summaries_conversation_idx` ON `conversation_summaries` (`conversation_id`,`level`,`seq`);--> statement-breakpoint
CREATE TABLE `jobs` (
	`id` text PRIMARY KEY NOT NULL,
	`type` text NOT NULL,
	`dedupe_key` text,
	`payload` text DEFAULT '{}' NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`attempts` integer DEFAULT 0 NOT NULL,
	`max_attempts` integer DEFAULT 6 NOT NULL,
	`run_after` integer NOT NULL,
	`last_error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `jobs_status_run_after_idx` ON `jobs` (`status`,`run_after`);--> statement-breakpoint
ALTER TABLE `memory_items` ADD `embedding_model` text;--> statement-breakpoint
ALTER TABLE `memory_items` ADD `embedding_attempts` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `messages` ADD `status` text;