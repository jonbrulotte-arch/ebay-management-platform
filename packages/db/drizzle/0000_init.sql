CREATE TABLE "account_deletion_notice" (
	"notification_id" text PRIMARY KEY NOT NULL,
	"ebay_user_id" text NOT NULL,
	"username" text,
	"event_date" timestamp with time zone,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "audit_event" (
	"id" serial PRIMARY KEY NOT NULL,
	"at" timestamp with time zone DEFAULT now() NOT NULL,
	"actor" text NOT NULL,
	"action" text NOT NULL,
	"target" text,
	"details" jsonb
);
--> statement-breakpoint
CREATE TABLE "ebay_connection" (
	"id" integer PRIMARY KEY DEFAULT 1 NOT NULL,
	"ebay_user_id" text,
	"ebay_username" text,
	"access_token_enc" text NOT NULL,
	"access_token_expires_at" timestamp with time zone NOT NULL,
	"refresh_token_enc" text NOT NULL,
	"refresh_token_expires_at" timestamp with time zone NOT NULL,
	"scopes" text[] NOT NULL,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ebay_listing" (
	"item_id" text PRIMARY KEY NOT NULL,
	"sku" text,
	"variation_skus" text[] DEFAULT '{}' NOT NULL,
	"title" text NOT NULL,
	"price" numeric(12, 2),
	"currency" text,
	"quantity_available" integer,
	"category_id" text,
	"active" boolean DEFAULT true NOT NULL,
	"last_seen_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "oauth_state" (
	"state" text PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "reconciliation_issue" (
	"id" serial PRIMARY KEY NOT NULL,
	"run_id" integer NOT NULL,
	"type" text NOT NULL,
	"severity" text NOT NULL,
	"salsify_id" text,
	"ebay_item_id" text,
	"detail" text NOT NULL,
	"suggested_fix" jsonb
);
--> statement-breakpoint
CREATE TABLE "reconciliation_run" (
	"id" serial PRIMARY KEY NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	"status" text DEFAULT 'running' NOT NULL,
	"summary" jsonb,
	"error" text
);
--> statement-breakpoint
CREATE TABLE "salsify_product" (
	"salsify_id" text PRIMARY KEY NOT NULL,
	"version" integer,
	"salsify_updated_at" timestamp with time zone,
	"raw" jsonb NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "reconciliation_issue" ADD CONSTRAINT "reconciliation_issue_run_id_reconciliation_run_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."reconciliation_run"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "audit_event_at_idx" ON "audit_event" USING btree ("at");--> statement-breakpoint
CREATE INDEX "ebay_listing_sku_idx" ON "ebay_listing" USING btree ("sku");--> statement-breakpoint
CREATE INDEX "reconciliation_issue_run_idx" ON "reconciliation_issue" USING btree ("run_id","type");--> statement-breakpoint
CREATE INDEX "salsify_product_updated_idx" ON "salsify_product" USING btree ("salsify_updated_at");