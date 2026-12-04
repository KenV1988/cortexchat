ALTER TABLE `conversations` ADD `archived_at` integer;--> statement-breakpoint
ALTER TABLE `conversations` ADD `deleted_at` integer;--> statement-breakpoint
ALTER TABLE `conversations` ADD `purge_memories` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `conversations` ADD `title_manual` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `conversations` ADD `forked_from_conversation_id` text;--> statement-breakpoint
ALTER TABLE `conversations` ADD `forked_from_message_id` text;--> statement-breakpoint
ALTER TABLE `folders` ADD `owner_id` text DEFAULT 'local' NOT NULL;--> statement-breakpoint
ALTER TABLE `folders` ADD `position` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE `messages` ADD `parent_id` text;--> statement-breakpoint
ALTER TABLE `messages` ADD `active` integer DEFAULT true NOT NULL;--> statement-breakpoint
CREATE INDEX `messages_conversation_idx` ON `messages` (`conversation_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `messages_parent_idx` ON `messages` (`conversation_id`,`parent_id`);--> statement-breakpoint
UPDATE `messages` SET `parent_id` = p.`prev` FROM (SELECT `id`, LAG(`id`) OVER (PARTITION BY `conversation_id` ORDER BY `created_at`, rowid) AS `prev` FROM `messages`) AS p WHERE `messages`.`id` = p.`id` AND `messages`.`parent_id` IS NULL;
