CREATE TABLE "payout_report_file" (
	"payout_id" text PRIMARY KEY NOT NULL,
	"payout_date" timestamp with time zone NOT NULL,
	"amount" text NOT NULL,
	"currency" text NOT NULL,
	"file_name" text NOT NULL,
	"row_count" integer NOT NULL,
	"transaction_count" integer NOT NULL,
	"csv" text NOT NULL,
	"generated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE INDEX "payout_report_file_date_idx" ON "payout_report_file" USING btree ("payout_date");