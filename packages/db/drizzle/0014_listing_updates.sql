CREATE TABLE "content_baseline" (
	"item_id" text NOT NULL,
	"field" text NOT NULL,
	"hash" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "content_change" (
	"id" serial PRIMARY KEY NOT NULL,
	"item_id" text NOT NULL,
	"field" text NOT NULL,
	"sku" text,
	"listing_title" text NOT NULL,
	"current" jsonb,
	"proposed" jsonb NOT NULL,
	"proposed_hash" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"error" text,
	"detected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"queued_by" integer,
	"queued_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "content_update_log" (
	"id" serial PRIMARY KEY NOT NULL,
	"item_id" text NOT NULL,
	"sku" text,
	"listing_title" text,
	"field" text NOT NULL,
	"before" jsonb,
	"after" jsonb,
	"ok" boolean NOT NULL,
	"error" text,
	"user_id" integer,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "content_baseline_item_field_idx" ON "content_baseline" USING btree ("item_id","field");--> statement-breakpoint
CREATE UNIQUE INDEX "content_change_item_field_idx" ON "content_change" USING btree ("item_id","field");--> statement-breakpoint
CREATE INDEX "content_change_status_idx" ON "content_change" USING btree ("status");--> statement-breakpoint
CREATE INDEX "content_update_log_sent_idx" ON "content_update_log" USING btree ("sent_at");