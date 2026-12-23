CREATE TABLE "admin_ended_listing" (
	"item_id" text PRIMARY KEY NOT NULL,
	"sku" text,
	"title" text NOT NULL,
	"end_time" timestamp with time zone,
	"policy_id" text,
	"policy_text" text,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "listing_check" (
	"item_id" text NOT NULL,
	"check" text NOT NULL,
	"severity" text NOT NULL,
	"detail" text NOT NULL,
	"found_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "listing_detail" (
	"item_id" text PRIMARY KEY NOT NULL,
	"sku" text,
	"title" text,
	"category_id" text,
	"condition_id" text,
	"listing_status" text,
	"specifics" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"picture_count" integer DEFAULT 0 NOT NULL,
	"watch_count" integer DEFAULT 0 NOT NULL,
	"upc" text,
	"ean" text,
	"mpn" text,
	"brand" text,
	"error" text,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "standing_snapshot" (
	"id" serial PRIMARY KEY NOT NULL,
	"taken_at" timestamp with time zone DEFAULT now() NOT NULL,
	"profiles" jsonb NOT NULL,
	"not_as_described" jsonb,
	"not_received" jsonb
);
--> statement-breakpoint
ALTER TABLE "alert" ADD COLUMN "suppressed" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "listing_check_item_check_idx" ON "listing_check" USING btree ("item_id","check");--> statement-breakpoint
CREATE INDEX "listing_check_check_idx" ON "listing_check" USING btree ("check");--> statement-breakpoint
CREATE INDEX "standing_snapshot_taken_idx" ON "standing_snapshot" USING btree ("taken_at");