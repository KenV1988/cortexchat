CREATE TABLE `entities` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text DEFAULT 'local' NOT NULL,
	`type` text NOT NULL,
	`name` text NOT NULL,
	`normalized_name` text NOT NULL,
	`aliases` text DEFAULT '[]' NOT NULL,
	`project_id` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `entities_owner_type_name_idx` ON `entities` (`owner_id`,`type`,`normalized_name`);--> statement-breakpoint
CREATE TABLE `memory_entities` (
	`memory_id` text NOT NULL,
	`entity_id` text NOT NULL,
	PRIMARY KEY(`memory_id`, `entity_id`),
	FOREIGN KEY (`memory_id`) REFERENCES `memory_items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`entity_id`) REFERENCES `entities`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `memory_entities_entity_idx` ON `memory_entities` (`entity_id`);--> statement-breakpoint
CREATE TABLE `memory_events` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text DEFAULT 'local' NOT NULL,
	`type` text NOT NULL,
	`memory_id` text,
	`related_id` text,
	`detail` text DEFAULT '{}' NOT NULL,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `memory_events_memory_idx` ON `memory_events` (`memory_id`);--> statement-breakpoint
CREATE INDEX `memory_events_time_idx` ON `memory_events` (`created_at`);--> statement-breakpoint
CREATE TABLE `memory_sources` (
	`id` text PRIMARY KEY NOT NULL,
	`memory_id` text NOT NULL,
	`conversation_id` text,
	`message_id` text,
	`quote` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`memory_id`) REFERENCES `memory_items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `memory_sources_memory_idx` ON `memory_sources` (`memory_id`);--> statement-breakpoint
CREATE TABLE `memory_suppressions` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text DEFAULT 'local' NOT NULL,
	`signature` text NOT NULL,
	`conversation_id` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `memory_versions` (
	`id` text PRIMARY KEY NOT NULL,
	`memory_id` text NOT NULL,
	`version` integer NOT NULL,
	`snapshot` text NOT NULL,
	`changed_at` integer NOT NULL,
	`changed_by` text NOT NULL,
	`reason` text,
	FOREIGN KEY (`memory_id`) REFERENCES `memory_items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `memory_versions_memory_idx` ON `memory_versions` (`memory_id`,`version`);--> statement-breakpoint
CREATE TABLE `message_memories` (
	`message_id` text NOT NULL,
	`memory_id` text NOT NULL,
	`rank` integer NOT NULL,
	`reasons` text DEFAULT '[]' NOT NULL,
	PRIMARY KEY(`message_id`, `memory_id`),
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`memory_id`) REFERENCES `memory_items`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `projects` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text DEFAULT 'local' NOT NULL,
	`name` text NOT NULL,
	`normalized_name` text NOT NULL,
	`aliases` text DEFAULT '[]' NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`instructions` text DEFAULT '' NOT NULL,
	`status` text DEFAULT 'active' NOT NULL,
	`repository` text,
	`urls` text DEFAULT '[]' NOT NULL,
	`summary` text DEFAULT '' NOT NULL,
	`summary_updated_at` integer,
	`confirmed` integer DEFAULT true NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX `projects_owner_idx` ON `projects` (`owner_id`,`status`);--> statement-breakpoint
CREATE TABLE `relations` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text DEFAULT 'local' NOT NULL,
	`subject_id` text NOT NULL,
	`predicate` text NOT NULL,
	`object_id` text NOT NULL,
	`memory_id` text,
	`project_id` text,
	`status` text DEFAULT 'current' NOT NULL,
	`valid_from` integer,
	`valid_to` integer,
	`confidence` real DEFAULT 1 NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`subject_id`) REFERENCES `entities`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`object_id`) REFERENCES `entities`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`memory_id`) REFERENCES `memory_items`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `relations_subject_idx` ON `relations` (`subject_id`,`predicate`);--> statement-breakpoint
CREATE INDEX `relations_object_idx` ON `relations` (`object_id`);--> statement-breakpoint
CREATE INDEX `relations_memory_idx` ON `relations` (`memory_id`);--> statement-breakpoint
ALTER TABLE `conversations` ADD `owner_id` text DEFAULT 'local' NOT NULL;--> statement-breakpoint
ALTER TABLE `conversations` ADD `project_id` text REFERENCES projects(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE `conversations` ADD `memory_mode` text;--> statement-breakpoint
ALTER TABLE `conversations` ADD `isolated` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `conversations` ADD `temporary` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `conversations` ADD `no_memory` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `conversations` ADD `extracted_through_at` integer;--> statement-breakpoint
ALTER TABLE `conversations` ADD `extracted_through_id` text;--> statement-breakpoint
ALTER TABLE `memory_items` ADD `owner_id` text DEFAULT 'local' NOT NULL;--> statement-breakpoint
ALTER TABLE `memory_items` ADD `layer` text DEFAULT 'semantic' NOT NULL;--> statement-breakpoint
ALTER TABLE `memory_items` ADD `subject` text;--> statement-breakpoint
ALTER TABLE `memory_items` ADD `attribute` text;--> statement-breakpoint
ALTER TABLE `memory_items` ADD `project_id` text REFERENCES projects(id) ON DELETE SET NULL;--> statement-breakpoint
ALTER TABLE `memory_items` ADD `source_message_id` text;--> statement-breakpoint
ALTER TABLE `memory_items` ADD `provenance` text DEFAULT 'user_explicit' NOT NULL;--> statement-breakpoint
ALTER TABLE `memory_items` ADD `created_by` text DEFAULT 'manual' NOT NULL;--> statement-breakpoint
ALTER TABLE `memory_items` ADD `confidence` real DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `memory_items` ADD `sensitivity` text DEFAULT 'normal' NOT NULL;--> statement-breakpoint
ALTER TABLE `memory_items` ADD `longevity` text DEFAULT 'long' NOT NULL;--> statement-breakpoint
ALTER TABLE `memory_items` ADD `confirmation` text DEFAULT 'confirmed' NOT NULL;--> statement-breakpoint
ALTER TABLE `memory_items` ADD `status` text DEFAULT 'current' NOT NULL;--> statement-breakpoint
ALTER TABLE `memory_items` ADD `replaced_by` text;--> statement-breakpoint
ALTER TABLE `memory_items` ADD `valid_from` integer;--> statement-breakpoint
ALTER TABLE `memory_items` ADD `valid_to` integer;--> statement-breakpoint
ALTER TABLE `memory_items` ADD `pinned` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `memory_items` ADD `allow_in_isolated` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `memory_items` ADD `version` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `memory_items` ADD `updated_at` integer;--> statement-breakpoint
ALTER TABLE `memory_items` ADD `verified_at` integer;--> statement-breakpoint
ALTER TABLE `memory_items` ADD `task_state` text;--> statement-breakpoint
ALTER TABLE `memory_items` ADD `content_hash` text;--> statement-breakpoint
ALTER TABLE `memory_items` ADD `conflict_with` text;--> statement-breakpoint
ALTER TABLE `memory_items` ADD `vector` blob;--> statement-breakpoint
ALTER TABLE `memory_items` ADD `use_count` integer DEFAULT 0 NOT NULL;--> statement-breakpoint
CREATE INDEX `memory_items_owner_status_idx` ON `memory_items` (`owner_id`,`status`);--> statement-breakpoint
CREATE INDEX `memory_items_project_idx` ON `memory_items` (`project_id`);--> statement-breakpoint
CREATE INDEX `memory_items_hash_idx` ON `memory_items` (`content_hash`);--> statement-breakpoint
CREATE INDEX `memory_items_slot_idx` ON `memory_items` (`subject`,`attribute`);--> statement-breakpoint
CREATE INDEX `memory_items_conversation_idx` ON `memory_items` (`conversation_id`);--> statement-breakpoint
UPDATE `memory_items` SET `updated_at` = `created_at` WHERE `updated_at` IS NULL;--> statement-breakpoint
UPDATE `memory_items` SET `layer` = 'episodic', `provenance` = 'system', `created_by` = 'system', `confirmation` = 'unconfirmed' WHERE `kind` = 'summary';--> statement-breakpoint
UPDATE `memory_items` SET `layer` = 'personal' WHERE `kind` IN ('preference', 'goal');--> statement-breakpoint
UPDATE `memory_items` SET `layer` = 'project' WHERE `kind` = 'project';--> statement-breakpoint
CREATE TABLE `memory_fts_map` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`memory_id` text NOT NULL UNIQUE
);
--> statement-breakpoint
CREATE VIRTUAL TABLE `memory_fts` USING fts5(`content`, `subject`, tokenize = 'unicode61 remove_diacritics 2');--> statement-breakpoint
CREATE VIRTUAL TABLE `memory_fts_vocab` USING fts5vocab(`memory_fts`, 'row');--> statement-breakpoint
INSERT INTO `memory_fts_map` (`memory_id`) SELECT `id` FROM `memory_items`;--> statement-breakpoint
INSERT INTO `memory_fts` (`rowid`, `content`, `subject`) SELECT m.`id`, i.`content`, coalesce(i.`subject`, '') || ' ' || coalesce(i.`attribute`, '') FROM `memory_fts_map` m JOIN `memory_items` i ON i.`id` = m.`memory_id`;--> statement-breakpoint
CREATE TRIGGER `memory_items_fts_insert` AFTER INSERT ON `memory_items` BEGIN
	INSERT INTO `memory_fts_map` (`memory_id`) VALUES (new.`id`);
	INSERT INTO `memory_fts` (`rowid`, `content`, `subject`) VALUES ((SELECT `id` FROM `memory_fts_map` WHERE `memory_id` = new.`id`), new.`content`, coalesce(new.`subject`, '') || ' ' || coalesce(new.`attribute`, ''));
END;
--> statement-breakpoint
CREATE TRIGGER `memory_items_fts_delete` AFTER DELETE ON `memory_items` BEGIN
	DELETE FROM `memory_fts` WHERE `rowid` = (SELECT `id` FROM `memory_fts_map` WHERE `memory_id` = old.`id`);
	DELETE FROM `memory_fts_map` WHERE `memory_id` = old.`id`;
END;
--> statement-breakpoint
CREATE TRIGGER `memory_items_fts_update` AFTER UPDATE OF `content`, `subject`, `attribute` ON `memory_items` BEGIN
	DELETE FROM `memory_fts` WHERE `rowid` = (SELECT `id` FROM `memory_fts_map` WHERE `memory_id` = old.`id`);
	INSERT INTO `memory_fts` (`rowid`, `content`, `subject`) VALUES ((SELECT `id` FROM `memory_fts_map` WHERE `memory_id` = new.`id`), new.`content`, coalesce(new.`subject`, '') || ' ' || coalesce(new.`attribute`, ''));
END;
--> statement-breakpoint
CREATE TABLE `message_fts_map` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`message_id` text NOT NULL UNIQUE
);
--> statement-breakpoint
CREATE VIRTUAL TABLE `message_fts` USING fts5(`content`, tokenize = 'unicode61 remove_diacritics 2');--> statement-breakpoint
INSERT INTO `message_fts_map` (`message_id`) SELECT `id` FROM `messages` WHERE `role` IN ('user', 'assistant');--> statement-breakpoint
INSERT INTO `message_fts` (`rowid`, `content`) SELECT m.`id`, i.`content` FROM `message_fts_map` m JOIN `messages` i ON i.`id` = m.`message_id`;--> statement-breakpoint
CREATE TRIGGER `messages_fts_insert` AFTER INSERT ON `messages` WHEN new.`role` IN ('user', 'assistant') BEGIN
	INSERT INTO `message_fts_map` (`message_id`) VALUES (new.`id`);
	INSERT INTO `message_fts` (`rowid`, `content`) VALUES ((SELECT `id` FROM `message_fts_map` WHERE `message_id` = new.`id`), new.`content`);
END;
--> statement-breakpoint
CREATE TRIGGER `messages_fts_delete` AFTER DELETE ON `messages` BEGIN
	DELETE FROM `message_fts` WHERE `rowid` = (SELECT `id` FROM `message_fts_map` WHERE `message_id` = old.`id`);
	DELETE FROM `message_fts_map` WHERE `message_id` = old.`id`;
END;
--> statement-breakpoint
CREATE TRIGGER `messages_fts_update` AFTER UPDATE OF `content` ON `messages` WHEN new.`role` IN ('user', 'assistant') BEGIN
	DELETE FROM `message_fts` WHERE `rowid` = (SELECT `id` FROM `message_fts_map` WHERE `message_id` = old.`id`);
	INSERT INTO `message_fts` (`rowid`, `content`) VALUES ((SELECT `id` FROM `message_fts_map` WHERE `message_id` = new.`id`), new.`content`);
END;
