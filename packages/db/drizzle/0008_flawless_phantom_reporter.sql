ALTER TABLE `devices` ADD `client_kind` text DEFAULT 'pwa' NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX `devices_agreement_key_idx` ON `devices` (`owner_id`,`agreement_key`);