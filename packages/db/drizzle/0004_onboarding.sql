CREATE TABLE "ebay_category_aspects" (
	"category_id" text PRIMARY KEY NOT NULL,
	"aspects" jsonb NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "onboarding_listing" (
	"id" serial PRIMARY KEY NOT NULL,
	"kind" text NOT NULL,
	"state" text DEFAULT 'error' NOT NULL,
	"title" text DEFAULT '' NOT NULL,
	"uuid" text NOT NULL,
	"overrides" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"draft" jsonb,
	"problems" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"category_source" text,
	"mapped_at" timestamp with time zone,
	"verified_at" timestamp with time zone,
	"verify_result" jsonb,
	"ebay_item_id" text,
	"published_at" timestamp with time zone,
	"published_by_user_id" integer,
	"written_back_at" timestamp with time zone,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "onboarding_product" (
	"salsify_id" text PRIMARY KEY NOT NULL,
	"part_number" text,
	"parent_id" text,
	"family_key" text NOT NULL,
	"listing_id" integer,
	"on_list" boolean DEFAULT true NOT NULL,
	"skip_reason" text,
	"first_seen_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "onboarding_product" ADD CONSTRAINT "onboarding_product_listing_id_onboarding_listing_id_fk" FOREIGN KEY ("listing_id") REFERENCES "public"."onboarding_listing"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "onboarding_listing_state_idx" ON "onboarding_listing" USING btree ("state");--> statement-breakpoint
CREATE INDEX "onboarding_product_listing_idx" ON "onboarding_product" USING btree ("listing_id");--> statement-breakpoint
CREATE INDEX "onboarding_product_family_idx" ON "onboarding_product" USING btree ("family_key");