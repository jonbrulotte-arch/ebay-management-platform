ALTER TABLE "ebay_category" ADD COLUMN "tree_id" text DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "listing_detail" ADD COLUMN "site" text;