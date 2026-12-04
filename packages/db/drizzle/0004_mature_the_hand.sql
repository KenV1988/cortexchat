CREATE TABLE `agent_approvals` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text DEFAULT 'local' NOT NULL,
	`task_id` text NOT NULL,
	`step_id` text,
	`tool_id` text NOT NULL,
	`args` text NOT NULL,
	`args_hash` text NOT NULL,
	`category` text NOT NULL,
	`preview` text NOT NULL,
	`status` text DEFAULT 'pending' NOT NULL,
	`scope` text,
	`created_at` integer NOT NULL,
	`decided_at` integer,
	FOREIGN KEY (`task_id`) REFERENCES `agent_tasks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `agent_approvals_task_idx` ON `agent_approvals` (`task_id`,`status`);--> statement-breakpoint
CREATE TABLE `agent_steps` (
	`id` text PRIMARY KEY NOT NULL,
	`task_id` text NOT NULL,
	`seq` integer NOT NULL,
	`kind` text NOT NULL,
	`role` text,
	`tool_id` text,
	`args` text,
	`args_hash` text,
	`status` text DEFAULT 'ok' NOT NULL,
	`side_effect` text,
	`summary` text DEFAULT '' NOT NULL,
	`result` text,
	`duration_ms` integer,
	`created_at` integer NOT NULL,
	`finished_at` integer,
	FOREIGN KEY (`task_id`) REFERENCES `agent_tasks`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_steps_task_seq_idx` ON `agent_steps` (`task_id`,`seq`);--> statement-breakpoint
CREATE TABLE `agent_tasks` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text DEFAULT 'local' NOT NULL,
	`conversation_id` text,
	`project_id` text,
	`workspace_id` text,
	`profile` text DEFAULT 'auto' NOT NULL,
	`objective` text NOT NULL,
	`state` text DEFAULT 'CREATED' NOT NULL,
	`resume_state` text,
	`priority` integer DEFAULT 0 NOT NULL,
	`plan` text DEFAULT '[]' NOT NULL,
	`budget` text DEFAULT '{}' NOT NULL,
	`usage` text DEFAULT '{}' NOT NULL,
	`checkpoint` text DEFAULT '[]' NOT NULL,
	`verification` text DEFAULT '[]' NOT NULL,
	`outcome` text,
	`error` text,
	`temporary` integer DEFAULT false NOT NULL,
	`allow_cloud` integer DEFAULT false NOT NULL,
	`model` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	`started_at` integer,
	`finished_at` integer,
	FOREIGN KEY (`conversation_id`) REFERENCES `conversations`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `agent_tasks_state_idx` ON `agent_tasks` (`owner_id`,`state`,`updated_at`);--> statement-breakpoint
CREATE INDEX `agent_tasks_conversation_idx` ON `agent_tasks` (`conversation_id`);--> statement-breakpoint
CREATE INDEX `agent_tasks_project_idx` ON `agent_tasks` (`project_id`);--> statement-breakpoint
CREATE TABLE `mcp_servers` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text DEFAULT 'local' NOT NULL,
	`name` text NOT NULL,
	`transport` text DEFAULT 'stdio' NOT NULL,
	`command` text NOT NULL,
	`args` text DEFAULT '[]' NOT NULL,
	`approved` integer DEFAULT false NOT NULL,
	`enabled` integer DEFAULT true NOT NULL,
	`discovered` text,
	`last_error` text,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `permission_grants` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text DEFAULT 'local' NOT NULL,
	`scope` text NOT NULL,
	`task_id` text,
	`workspace_id` text,
	`tool_id` text NOT NULL,
	`command` text,
	`category` text NOT NULL,
	`created_at` integer NOT NULL,
	`revoked_at` integer,
	FOREIGN KEY (`task_id`) REFERENCES `agent_tasks`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspaces`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `permission_grants_scope_idx` ON `permission_grants` (`owner_id`,`scope`,`task_id`,`workspace_id`);--> statement-breakpoint
CREATE TABLE `workspaces` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text DEFAULT 'local' NOT NULL,
	`project_id` text,
	`name` text NOT NULL,
	`root_path` text NOT NULL,
	`allowed_commands` text DEFAULT '[]' NOT NULL,
	`read_only` integer DEFAULT false NOT NULL,
	`created_at` integer NOT NULL,
	`updated_at` integer NOT NULL,
	FOREIGN KEY (`project_id`) REFERENCES `projects`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `workspaces_owner_idx` ON `workspaces` (`owner_id`);--> statement-breakpoint
CREATE INDEX `workspaces_project_idx` ON `workspaces` (`project_id`);--> statement-breakpoint
ALTER TABLE `memory_suppressions` ADD `vector` blob;--> statement-breakpoint
ALTER TABLE `memory_suppressions` ADD `vector_model` text;