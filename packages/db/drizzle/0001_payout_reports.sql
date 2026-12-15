CREATE TABLE "app_setting" (
	"key" text PRIMARY KEY NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payout_report_sent" (
	"payout_id" text PRIMARY KEY NOT NULL,
	"payout_date" timestamp with time zone NOT NULL,
	"amount" text NOT NULL,
	"currency" text NOT NULL,
	"file_name" text NOT NULL,
	"row_count" integer NOT NULL,
	"recipients" text[] NOT NULL,
	"trigger" text NOT NULL,
	"sent_at" timestamp with time zone DEFAULT now() NOT NULL
);
