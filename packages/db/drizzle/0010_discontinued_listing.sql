CREATE TABLE "discontinued_listing" (
	"item_id" text PRIMARY KEY NOT NULL,
	"sku" text,
	"title" text NOT NULL,
	"part_numbers" text[] DEFAULT '{}' NOT NULL,
	"ebay_quantity" integer,
	"free_stock" integer,
	"status" text NOT NULL,
	"note" text,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"ended_at" timestamp with time zone,
	"ended_by" integer
);
--> statement-breakpoint
CREATE INDEX "discontinued_listing_status_idx" ON "discontinued_listing" USING btree ("status");