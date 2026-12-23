CREATE TABLE "specific_fix" (
	"id" serial PRIMARY KEY NOT NULL,
	"item_id" text NOT NULL,
	"name" text NOT NULL,
	"values" jsonb NOT NULL,
	"status" text NOT NULL,
	"error" text,
	"queued_by" integer,
	"queued_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "specific_fix_item_name_idx" ON "specific_fix" USING btree ("item_id","name");--> statement-breakpoint
CREATE INDEX "specific_fix_status_idx" ON "specific_fix" USING btree ("status");