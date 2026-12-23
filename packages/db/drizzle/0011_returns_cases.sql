CREATE TABLE "ebay_case" (
	"case_id" text PRIMARY KEY NOT NULL,
	"case_type" text,
	"status" text,
	"item_id" text,
	"claim_amount" numeric(12, 2),
	"currency" text,
	"created_at" timestamp with time zone,
	"respond_by" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ebay_return" (
	"return_id" text PRIMARY KEY NOT NULL,
	"order_id" text,
	"item_id" text,
	"quantity" integer,
	"reason" text,
	"reason_type" text,
	"type" text,
	"state" text,
	"status" text,
	"created_at" timestamp with time zone,
	"seller_action" text,
	"respond_by" timestamp with time zone,
	"refund" numeric(12, 2),
	"currency" text,
	"case_id" text,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "ebay_return_created_idx" ON "ebay_return" USING btree ("created_at");--> statement-breakpoint
CREATE INDEX "ebay_return_item_idx" ON "ebay_return" USING btree ("item_id");