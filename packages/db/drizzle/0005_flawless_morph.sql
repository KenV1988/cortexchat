CREATE TABLE `artifacts` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text DEFAULT 'local' NOT NULL,
	`conversation_id` text,
	`project_id` text,
	`task_id` text,
	`temporary` integer DEFAULT false NOT NULL,
	`filename` text NOT NULL,
	`kind` text NOT NULL,
	`mime` text NOT NULL,
	`size_bytes` integer DEFAULT 0 NOT NULL,
	`sha256` text,
	`storage_path` text,
	`spec` text NOT NULL,
	`status` text DEFAULT 'generating' NOT NULL,
	`validation` text,
	`error` text,
	`version` integer DEFAULT 1 NOT NULL,
	`lineage_id` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`task_id`) REFERENCES `agent_tasks`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `artifacts_conversation_idx` ON `artifacts` (`conversation_id`);--> statement-breakpoint
CREATE INDEX `artifacts_owner_idx` ON `artifacts` (`owner_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `artifacts_lineage_idx` ON `artifacts` (`lineage_id`,`version`);--> statement-breakpoint
CREATE TABLE `collection_folders` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text DEFAULT 'local' NOT NULL,
	`collection_id` text NOT NULL,
	`root_path` text NOT NULL,
	`sync` integer DEFAULT false NOT NULL,
	`last_synced_at` integer,
	`last_result` text,
	`last_error` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`collection_id`) REFERENCES `knowledge_collections`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `collection_folders_collection_idx` ON `collection_folders` (`collection_id`);--> statement-breakpoint
CREATE TABLE `document_assets` (
	`id` text PRIMARY KEY NOT NULL,
	`document_id` text NOT NULL,
	`kind` text NOT NULL,
	`storage_path` text NOT NULL,
	`mime` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `document_assets_doc_idx` ON `document_assets` (`document_id`,`kind`);--> statement-breakpoint
CREATE TABLE `document_chunks` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`owner_id` text DEFAULT 'local' NOT NULL,
	`document_id` text NOT NULL,
	`seq` integer NOT NULL,
	`parent_seq` integer,
	`kind` text DEFAULT 'text' NOT NULL,
	`heading` text DEFAULT '' NOT NULL,
	`text` text NOT NULL,
	`tokens` integer NOT NULL,
	`locator` text DEFAULT '{}' NOT NULL,
	`embedding` blob,
	`embedding_model` text,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `document_chunks_doc_seq_idx` ON `document_chunks` (`document_id`,`seq`);--> statement-breakpoint
CREATE INDEX `document_chunks_embedding_idx` ON `document_chunks` (`embedding_model`);--> statement-breakpoint
CREATE TABLE `document_tables` (
	`id` text PRIMARY KEY NOT NULL,
	`document_id` text NOT NULL,
	`seq` integer NOT NULL,
	`name` text NOT NULL,
	`data` text NOT NULL,
	`row_count` integer NOT NULL,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `document_tables_doc_idx` ON `document_tables` (`document_id`,`seq`);--> statement-breakpoint
CREATE TABLE `documents` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text DEFAULT 'local' NOT NULL,
	`collection_id` text,
	`project_id` text,
	`conversation_id` text,
	`temporary` integer DEFAULT false NOT NULL,
	`source` text DEFAULT 'upload' NOT NULL,
	`folder_id` text,
	`source_path` text,
	`source_url` text,
	`filename` text NOT NULL,
	`kind` text NOT NULL,
	`mime` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`sha256` text NOT NULL,
	`storage_path` text NOT NULL,
	`title` text,
	`author` text,
	`meta` text DEFAULT '{}' NOT NULL,
	`status` text DEFAULT 'queued' NOT NULL,
	`extraction_status` text DEFAULT 'pending' NOT NULL,
	`index_status` text DEFAULT 'none' NOT NULL,
	`parser_version` text,
	`ocr_used` integer DEFAULT false NOT NULL,
	`error` text,
	`version` integer DEFAULT 1 NOT NULL,
	`lineage_id` text,
	`superseded` integer DEFAULT false NOT NULL,
	`chunk_count` integer DEFAULT 0 NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`processed_at` integer,
	FOREIGN KEY (`collection_id`) REFERENCES `knowledge_collections`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`folder_id`) REFERENCES `collection_folders`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `documents_collection_idx` ON `documents` (`owner_id`,`collection_id`,`superseded`);--> statement-breakpoint
CREATE INDEX `documents_conversation_idx` ON `documents` (`conversation_id`);--> statement-breakpoint
CREATE INDEX `documents_hash_idx` ON `documents` (`owner_id`,`sha256`);--> statement-breakpoint
CREATE INDEX `documents_lineage_idx` ON `documents` (`lineage_id`,`version`);--> statement-breakpoint
CREATE INDEX `documents_status_idx` ON `documents` (`status`);--> statement-breakpoint
CREATE TABLE `knowledge_collections` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text DEFAULT 'local' NOT NULL,
	`project_id` text,
	`name` text NOT NULL,
	`description` text DEFAULT '' NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `knowledge_collections_owner_idx` ON `knowledge_collections` (`owner_id`,`project_id`);--> statement-breakpoint
CREATE TABLE `message_documents` (
	`message_id` text NOT NULL,
	`document_id` text NOT NULL,
	PRIMARY KEY(`message_id`, `document_id`),
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `message_sources` (
	`id` text PRIMARY KEY NOT NULL,
	`message_id` text NOT NULL,
	`n` integer NOT NULL,
	`kind` text NOT NULL,
	`ref_id` text NOT NULL,
	`document_id` text,
	`title` text NOT NULL,
	`locator` text DEFAULT '{}' NOT NULL,
	`snippet` text NOT NULL,
	`url` text,
	`published_at` text,
	`retrieved_at` text,
	`cited` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`message_id`) REFERENCES `messages`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`document_id`) REFERENCES `documents`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `message_sources_message_n_idx` ON `message_sources` (`message_id`,`n`);--> statement-breakpoint
CREATE TABLE `research_sources` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text DEFAULT 'local' NOT NULL,
	`task_id` text NOT NULL,
	`n` integer NOT NULL,
	`url` text NOT NULL,
	`final_url` text NOT NULL,
	`canonical_url` text,
	`title` text DEFAULT '' NOT NULL,
	`author` text,
	`published_at` text,
	`modified_at` text,
	`retrieved_at` text NOT NULL,
	`content_hash` text NOT NULL,
	`text` text DEFAULT '' NOT NULL,
	`reliability` text DEFAULT '{}' NOT NULL,
	`flags` text DEFAULT '[]' NOT NULL,
	`query` text,
	FOREIGN KEY (`task_id`) REFERENCES `agent_tasks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `research_sources_task_n_idx` ON `research_sources` (`task_id`,`n`);--> statement-breakpoint
ALTER TABLE `agent_tasks` ADD `kind` text DEFAULT 'agent' NOT NULL;--> statement-breakpoint
ALTER TABLE `agent_tasks` ADD `options` text DEFAULT '{}' NOT NULL;--> statement-breakpoint
CREATE VIRTUAL TABLE `document_fts` USING fts5(`text`, `heading`, `title`, tokenize = 'unicode61 remove_diacritics 2');--> statement-breakpoint
CREATE TRIGGER `document_chunks_fts_delete` AFTER DELETE ON `document_chunks` BEGIN DELETE FROM `document_fts` WHERE rowid = old.id; END;
