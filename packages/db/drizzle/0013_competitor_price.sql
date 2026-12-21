CREATE TABLE "competitor_price" (
	"item_id" text PRIMARY KEY NOT NULL,
	"gtin" text NOT NULL,
	"our_price" numeric(12, 2),
	"competitors" integer DEFAULT 0 NOT NULL,
	"lowest_item_id" text,
	"lowest_title" text,
	"lowest_seller" text,
	"lowest_price" numeric(12, 2),
	"lowest_shipping" numeric(12, 2),
	"lowest_total" numeric(12, 2),
	"error" text,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "competitor_price_checked_idx" ON "competitor_price" USING btree ("checked_at");