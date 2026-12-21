CREATE TABLE "listing_traffic" (
	"item_id" text NOT NULL,
	"period" text NOT NULL,
	"start_date" text NOT NULL,
	"end_date" text NOT NULL,
	"impressions" integer DEFAULT 0 NOT NULL,
	"search_impressions" integer DEFAULT 0 NOT NULL,
	"views" integer DEFAULT 0 NOT NULL,
	"search_views" integer DEFAULT 0 NOT NULL,
	"sold" integer DEFAULT 0 NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX "listing_traffic_item_period_idx" ON "listing_traffic" USING btree ("item_id","period");