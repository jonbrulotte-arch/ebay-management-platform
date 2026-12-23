CREATE TABLE "offer_eligible" (
	"listing_id" text PRIMARY KEY NOT NULL,
	"found_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "offer_sent" (
	"id" serial PRIMARY KEY NOT NULL,
	"listing_id" text NOT NULL,
	"sku" text,
	"title" text,
	"price" numeric(12, 2),
	"discount_percent" numeric(5, 2) NOT NULL,
	"message" text NOT NULL,
	"status" text NOT NULL,
	"buyers" integer DEFAULT 0 NOT NULL,
	"offer_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"error" text,
	"auto" boolean DEFAULT false NOT NULL,
	"user_id" integer,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "offer_sent_listing_idx" ON "offer_sent" USING btree ("listing_id","sent_at");--> statement-breakpoint
CREATE INDEX "offer_sent_at_idx" ON "offer_sent" USING btree ("sent_at");