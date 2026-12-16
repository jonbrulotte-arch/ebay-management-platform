CREATE TABLE "ebay_category" (
	"category_id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"path" text NOT NULL,
	"parent_id" text,
	"leaf" boolean NOT NULL,
	"level" integer NOT NULL,
	"tree_version" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "ebay_category_leaf_idx" ON "ebay_category" USING btree ("leaf");