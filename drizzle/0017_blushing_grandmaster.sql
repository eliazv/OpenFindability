CREATE TABLE `finance_records` (
	`key` text PRIMARY KEY NOT NULL,
	`kind` text NOT NULL,
	`project_slug` text,
	`month` text,
	`payload` text NOT NULL,
	`raw_json` text NOT NULL,
	`fetched_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `finance_project_month` ON `finance_records` (`project_slug`,`month`);