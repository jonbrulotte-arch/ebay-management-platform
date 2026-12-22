CREATE TABLE "listing_refresh" (
	"id" serial PRIMARY KEY NOT NULL,
	"old_item_id" text NOT NULL,
	"new_item_id" text,
	"sku" text,
	"title" text NOT NULL,
	"status" text NOT NULL,
	"error" text,
	"ended_at" timestamp with time zone,
	"relisted_at" timestamp with time zone,
	"salsify_written_at" timestamp with time zone,
	"salsify_error" text,
	"user_id" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "refresh_candidate" (
	"item_id" text PRIMARY KEY NOT NULL,
	"sku" text,
	"title" text NOT NULL,
	"started_at" timestamp with time zone,
	"quantity" integer,
	"status" text NOT NULL,
	"reason" text,
	"scanned_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "listing_refresh_old_idx" ON "listing_refresh" USING btree ("old_item_id");--> statement-breakpoint
CREATE INDEX "listing_refresh_new_idx" ON "listing_refresh" USING btree ("new_item_id");--> statement-breakpoint
CREATE INDEX "listing_refresh_status_idx" ON "listing_refresh" USING btree ("status");