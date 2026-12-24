ALTER TYPE "ops"."provider" ADD VALUE IF NOT EXISTS 'manual';--> statement-breakpoint
DROP INDEX "ops"."dependency_vulns_open";--> statement-breakpoint
ALTER TABLE "ops"."dependency_vulns" ADD COLUMN "ecosystem" text DEFAULT 'npm' NOT NULL;--> statement-breakpoint
ALTER TABLE "ops"."dependency_vulns" ADD COLUMN "file" text;--> statement-breakpoint
CREATE UNIQUE INDEX "dependency_vulns_open" ON "ops"."dependency_vulns" USING btree ("repo_id","ecosystem","package","installed_version","vuln_id") WHERE resolved_at is null;