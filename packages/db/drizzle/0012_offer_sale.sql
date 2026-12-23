CREATE TABLE "offer_sale" (
	"line_item_id" text PRIMARY KEY NOT NULL,
	"order_id" text NOT NULL,
	"offer_sent_id" integer NOT NULL,
	"listing_id" text NOT NULL,
	"quantity" integer NOT NULL,
	"unit_price" numeric(12, 2) NOT NULL,
	"match" text NOT NULL,
	"sold_at" timestamp with time zone NOT NULL
);
--> statement-breakpoint
CREATE INDEX "offer_sale_offer_idx" ON "offer_sale" USING btree ("offer_sent_id");