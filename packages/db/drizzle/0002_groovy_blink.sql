CREATE TABLE `model_stats` (
	`key` text PRIMARY KEY NOT NULL,
	`calls` integer DEFAULT 0 NOT NULL,
	`failures` integer DEFAULT 0 NOT NULL,
	`consecutive_failures` integer DEFAULT 0 NOT NULL,
	`last_error_kind` text,
	`last_error` text,
	`last_failure_at` integer,
	`last_success_at` integer,
	`tokens_per_second` real,
	`ttft_ms` real,
	`load_ms` real,
	`token_ratio` real,
	`memory_mb` real,
	`vram_mb` real,
	`memory_context_tokens` integer,
	`updated_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `settings` (
	`key` text PRIMARY KEY NOT NULL,
	`value` text NOT NULL,
	`updated_at` integer NOT NULL
);
