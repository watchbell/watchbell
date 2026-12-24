CREATE TABLE "ops"."status_pictures" (
	"monitor_id" uuid PRIMARY KEY NOT NULL,
	"image" "bytea",
	"taken_at" timestamp with time zone,
	"requested_at" timestamp with time zone,
	"claimed_at" timestamp with time zone,
	"error" text,
	"error_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "ops"."runners" ADD COLUMN "pictures_seen_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "ops"."status_pictures" ADD CONSTRAINT "status_pictures_monitor_id_monitors_id_fk" FOREIGN KEY ("monitor_id") REFERENCES "ops"."monitors"("id") ON DELETE cascade ON UPDATE no action;